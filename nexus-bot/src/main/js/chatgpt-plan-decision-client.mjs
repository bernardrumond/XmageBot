import { ChatGPTMatchSocket } from './chatgpt-match-socket.mjs';
import { addAbortListener } from 'node:events';
import { resource } from './chatgpt-plan-auth.mjs';
import { ChatGPTPlanError } from './chatgpt-plan-errors.mjs';
import { LUNA_STRATEGY_INSTRUCTIONS, PILOT_INSTRUCTIONS } from './luna-strategy.mjs';
import { pilotInput } from './pilot-encoder.mjs';
import { pilotFormat, modelDecisionKey, parsePilotResult } from './model-decision-format.mjs';

const maxResponseBytes = 1024 * 1024;
// Each token can arrive in its own SSE envelope, followed by the full guide.
const maxStudyStreamBytes = 16 * maxResponseBytes;
const readableSlug = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const safeMetadata = value => typeof value === 'string' && /^[A-Za-z0-9_.:[\]-]{1,150}$/.test(value)
  ? value : null;
const knownErrors = new Map([
  ['subscription_sharing_user_not_eligible', 'access_denied'],
  ['subscription_sharing_usage_limit_exceeded', 'quota_exhausted'],
  ['subscription_sharing_usage_unavailable', 'unavailable'],
  ['subscription_sharing_user_unavailable', 'unavailable'],
  ['subscription_sharing_unsupported_capability', 'unsupported_capability'],
  ['subscription_sharing_route_not_supported', 'request_rejected'],
  ['subscription_sharing_invalid_user', 'invalid_key'],
  ['chatpass_v2_scope_not_authorized', 'plan_disabled'],
  ['chatpass_v2_invalid_authorization_context', 'access_denied'],
  ['rate_limit_exceeded', 'rate_limited'],
  ['server_error', 'unavailable'],
]);

function retryDelay(headers) {
  const value = headers.get('retry-after')?.trim();
  if (/^\d+$/.test(value ?? '')) {
    const milliseconds = Number(value) * 1_000;
    return Number.isSafeInteger(milliseconds) ? Math.max(1_000, milliseconds) : undefined;
  }
  const date = value && /^[A-Za-z]{3}, /.test(value) ? Date.parse(value) : NaN;
  return Number.isFinite(date) ? Math.max(1_000, date - Date.now()) : undefined;
}

function errorFor(access, response, payload, bodyShape) {
  const { status, headers } = response;
  const apiCode = safeMetadata(payload?.code);
  let code = knownErrors.get(apiCode);
  if (!code) {
    if (status === 401) code = 'invalid_key';
    else if (status === 402) code = 'quota_exhausted';
    else if (status === 403 || status === 404) code = 'access_denied';
    else if (status === 429) code = 'rate_limited';
    else if (status === 408 || status >= 500) code = 'unavailable';
    else code = 'request_rejected';
  }
  if (code === 'quota_exhausted') access.blockUsage(code);
  if (code === 'rate_limited') access.blockUsage(code, retryDelay(headers));
  if (code === 'unavailable') access.blockUsage(code, retryDelay(headers) ?? 15_000);
  return new ChatGPTPlanError(code, {
    status, apiCode, param: safeMetadata(payload?.param), bodyShape,
    requestId: safeMetadata(headers.get('x-request-id')),
  });
}

async function* textChunks(response, signal, limit = maxResponseBytes) {
  if (!response.body) throw new ChatGPTPlanError('invalid_response');
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0;
  try {
    while (true) {
      if (signal?.aborted) throw new ChatGPTPlanError('cancelled');
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > limit) throw new ChatGPTPlanError(limit === maxStudyStreamBytes ? 'study_too_large' : 'invalid_response');
      yield decoder.decode(value, { stream: true });
    }
    yield decoder.decode();
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

async function readJSON(response, signal) {
  let body = '';
  for await (const chunk of textChunks(response, signal)) body += chunk;
  return JSON.parse(body);
}

async function request(access, path, { body, signal } = {}) {
  if (signal?.aborted) throw new ChatGPTPlanError('cancelled');
  access.checkUsage();
  const token = await access.getToken(signal);
  if (signal?.aborted) throw new ChatGPTPlanError('cancelled');
  access.checkUsage();
  let response;
  try {
    response = await access.fetch(`${resource}/${path}`, {
      redirect: 'error', signal, method: body === undefined ? 'GET' : 'POST',
      headers: { Authorization: `Bearer ${token}`, Accept: body === undefined ? 'application/json' : 'text/event-stream',
        ...(body !== undefined && { 'Content-Type': 'application/json' }) },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
  } catch {
    throw new ChatGPTPlanError(signal?.aborted ? 'cancelled' : 'unavailable');
  }
  if (!response.ok) {
    const data = await readJSON(response, signal).catch(() => null);
    if (signal?.aborted) throw new ChatGPTPlanError('cancelled');
    const bodyShape = data?.error ? 'error' : typeof data?.detail === 'string' ? 'detail' : 'unknown';
    throw errorFor(access, response, data?.error, bodyShape);
  }
  return response;
}

export const isPlanEffort = value => typeof value === 'string' && /^[a-z][a-z0-9_-]{0,31}$/.test(value);

export function checkPlanModel(models, model, effort) {
  const entry = models.find(m => m.slug === model);
  if (!entry) throw new ChatGPTPlanError('model_unavailable');
  if (effort !== undefined && !entry.efforts?.includes(effort)) throw new ChatGPTPlanError('effort_unavailable');
}

export async function listChatGPTPlanModels(access, { signal } = {}) {
  const timeout = AbortSignal.timeout(15_000);
  const stop = signal ? AbortSignal.any([signal, timeout]) : timeout;
  try {
    const response = await request(access, 'models', { signal: stop });
    const { models } = await readJSON(response, stop);
    if (!Array.isArray(models)) throw new ChatGPTPlanError('invalid_response');
    const visible = new Map();
    for (const item of models) {
      if (item?.visibility !== 'list' || typeof item.slug !== 'string' || !readableSlug.test(item.slug)) continue;
      const name = typeof item.display_name === 'string'
        ? item.display_name.replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, 100) : '';
      const levels = item.supported_reasoning_levels;
      const efforts = Array.isArray(levels) ? [...new Set(levels.map(level => level?.effort ?? level)
        .filter(isPlanEffort))] : [];
      if (!visible.has(item.slug)) visible.set(item.slug, { slug: item.slug, name: name || item.slug,
        ...(efforts.length && { efforts }) });
    }
    return [...visible.values()];
  } catch (error) {
    if (signal?.aborted) throw new ChatGPTPlanError('cancelled');
    if (timeout.aborted) throw new ChatGPTPlanError('unavailable');
    if (error instanceof ChatGPTPlanError) throw error;
    throw new ChatGPTPlanError('invalid_response');
  }
}

async function readCompleted(access, response, signal, limit = maxResponseBytes) {
  const contentType = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
  // Some valid streaming responses omit Content-Type. The event parser below still
  // requires a well-formed, completed SSE response; reject explicit other types.
  if (contentType && contentType !== 'text/event-stream') {
    void response.body?.cancel().catch(() => {});
    throw new ChatGPTPlanError('invalid_response');
  }
  let buffer = '';
  let data = [];
  for await (const chunk of textChunks(response, signal, limit)) {
    buffer += chunk;
    // A CR at the chunk boundary may be the first half of CRLF.
    const lines = buffer.split(/\r\n|\n|\r(?!$)/);
    buffer = lines.pop();
    for (const line of lines) {
      if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
      if (line || !data.length) continue;
      const payload = data.join('\n');
      data = [];
      if (payload === '[DONE]') throw new ChatGPTPlanError('incomplete');
      let event;
      try {
        event = JSON.parse(payload);
      } catch {
        throw new ChatGPTPlanError('invalid_response');
      }
      if (event?.type === 'response.completed') return event.response;
      if (event?.type === 'response.incomplete' || event?.type === 'response.cancelled') {
        throw new ChatGPTPlanError('incomplete');
      }
      if (event?.type === 'response.failed' || event?.type === 'error') {
        throw errorFor(access, response, event.response?.error ?? event.error ?? event, 'stream');
      }
    }
  }
  throw new ChatGPTPlanError('incomplete');
}

function assistantText(completed, study = false) {
  if (completed?.status !== 'completed' || !Array.isArray(completed.output)) {
    throw new ChatGPTPlanError('invalid_response');
  }
  const messages = completed.output.filter(item => item?.type === 'message' && item.role === 'assistant');
  if (messages.some(item => item.status && item.status !== 'completed' || !Array.isArray(item.content))) {
    throw new ChatGPTPlanError('invalid_response');
  }
  const content = messages.flatMap(item => item.content);
  if (content.some(part => part?.type === 'refusal')) throw new ChatGPTPlanError('refusal');
  const texts = content.filter(part => part?.type === 'output_text');
  if (study && messages.length === 1 && texts.length && texts.every(part => typeof part.text === 'string')) {
    return texts.map(part => part.text).join('');
  }
  if (texts.length !== 1 || typeof texts[0].text !== 'string') throw new ChatGPTPlanError('invalid_response');
  return texts[0].text;
}

export async function studyWithPlan(access, { model, instructions, data, schema, reasoningEffort }) {
  const signal = AbortSignal.timeout(480_000);
  checkPlanModel(await listChatGPTPlanModels(access, { signal }), model, reasoningEffort);
  const body = {
    model, store: false, stream: true, reasoning: { effort: reasoningEffort ?? 'medium' }, instructions,
    input: [{ role: 'user', content: [{ type: 'input_text', text: JSON.stringify(data) }] }],
    text: { format: { type: 'json_schema', name: 'deck_guide', strict: true, schema } },
  };
  const response = await request(access, 'responses', { body, signal });
  let text;
  try {
    text = assistantText(await readCompleted(access, response, signal, maxStudyStreamBytes), true);
  } catch (error) {
    if (error.code === 'invalid_response') throw new ChatGPTPlanError('study_stream_invalid');
    throw error;
  }
  if (Buffer.byteLength(text) > maxResponseBytes) throw new ChatGPTPlanError('study_too_large');
  try { return JSON.parse(text); }
  catch { throw new ChatGPTPlanError('study_json_invalid'); }
}

function readAnswer(completed, kind, key, schema) {
  const result = parsePilotResult(assistantText(completed), kind, key, schema);
  if (!result) throw new ChatGPTPlanError('invalid_response');
  const usage = completed.usage;
  return { ...result, usage: usage ? {
    inputTokens: safeCount(usage.input_tokens), outputTokens: safeCount(usage.output_tokens),
    totalTokens: safeCount(usage.total_tokens),
  } : null };
}

const safeCount = value => Number.isSafeInteger(value) && value >= 0 ? value : null;

export class ChatGPTPlanDecisionClient {
  #access;
  #config;
  #gameId;
  #seatId;
  #socket;

  constructor({ access, model, gameId, reasoningEffort = 'low', websocket = false } = {}) {
    if (typeof access?.getToken !== 'function' || typeof access.fetch !== 'function' ||
        typeof access.checkUsage !== 'function' || typeof access.blockUsage !== 'function' ||
        typeof model !== 'string' || !readableSlug.test(model) || typeof gameId !== 'string' || !gameId.trim() ||
        !isPlanEffort(reasoningEffort)) throw new ChatGPTPlanError('invalid_request');
    this.#access = access;
    if (websocket) this.#socket = new ChatGPTMatchSocket(access);
    this.#gameId = gameId;
    this.#config = { model, reasoning: { effort: reasoningEffort } };
  }

  commit() { this.#socket?.commit(); }
  close() { this.#socket?.close(); }

  async decide({ decision, context, signal, onUsage } = {}) {
    if (signal !== undefined && !(signal instanceof AbortSignal)) throw new ChatGPTPlanError('invalid_request');
    if (signal?.aborted) throw new ChatGPTPlanError('cancelled');
    const key = modelDecisionKey(decision);
    const schema = pilotFormat(decision?.answer, context?.match);
    if (decision?.answer === 'alternative' && decision.alternatives?.length) {
      const ids = decision.alternatives.map(a => a.id);
      if (ids.length <= 200 && ids.every(id => typeof id === 'string' && id.length <= 64))
        schema.schema.properties.alternativeId.enum = ids;
    }
    if (key?.gameId !== this.#gameId || !schema || this.#seatId && this.#seatId !== key.seatId) {
      throw new ChatGPTPlanError('invalid_request');
    }
    this.#seatId ??= key.seatId;
    let input;
    try {
      input = pilotInput(decision, context);
    } catch {
      throw new ChatGPTPlanError('invalid_request');
    }

    const config = {
      ...this.#config, store: false, stream: true, instructions: context?.match ? PILOT_INSTRUCTIONS : LUNA_STRATEGY_INSTRUCTIONS,
      input: [{ role: 'user', content: [{ type: 'input_text', text: input }] }],
      text: { format: { type: 'json_schema', ...schema } },
    };
    let listener;
    try {
      const cancelled = signal && new Promise((_, reject) => {
        listener = addAbortListener(signal, () => reject(new ChatGPTPlanError('cancelled')));
      });
      const response = this.#socket ? this.#socket.request(config, signal) :
        request(this.#access, 'responses', { body: config, signal })
          .then(result => readCompleted(this.#access, result, signal));
      const completed = await (cancelled ? Promise.race([cancelled, response]) : response);
      if (signal?.aborted) throw new ChatGPTPlanError('cancelled');
      const u = completed.usage;
      onUsage?.({ inputTokens: safeCount(u?.input_tokens), outputTokens: safeCount(u?.output_tokens),
        totalTokens: safeCount(u?.total_tokens), cachedTokens: safeCount(u?.input_tokens_details?.cached_tokens),
        ...(Number.isSafeInteger(u?.output_tokens_details?.reasoning_tokens) &&
          { reasoningTokens: safeCount(u.output_tokens_details.reasoning_tokens) }) });
      return readAnswer(completed, decision.answer, key, schema);
    } catch (error) {
      if (signal?.aborted) throw new ChatGPTPlanError('cancelled');
      if (error instanceof ChatGPTPlanError) throw error;
      throw new ChatGPTPlanError('unavailable');
    } finally {
      listener?.[Symbol.dispose]();
    }
  }
}
