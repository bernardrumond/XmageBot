import { addAbortListener } from 'node:events';
import { GroqFreeQuota, sharedGroqFreeQuota } from './groq-free-quota.mjs';
import { LUNA_STRATEGY_INSTRUCTIONS } from './luna-strategy.mjs';
import { modelAnswerSchema, modelDecisionKey, parseModelAnswer } from './model-decision-format.mjs';

export const GROQ_DECISION_MODEL = 'openai/gpt-oss-20b';
const reference = /^(?:(object|target|ability):)?([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i;
const messages = {
  cancelled: 'A consulta ao Groq foi cancelada.',
  invalid_key: 'A credencial do Groq está indisponível ou foi recusada.',
  access_denied: 'O Groq recusou acesso ao modelo ou ao serviço.',
  rate_limited: 'O Groq atingiu o limite de requisições ou tokens.',
  quota_exhausted: 'A cota do Groq Free bloqueou a consulta.',
  unavailable: 'O serviço do Groq está indisponível.',
  request_rejected: 'O Groq rejeitou a requisição.',
  invalid_request: 'A decisão ou configuração do Groq Free é inválida.',
  invalid_response: 'A resposta do Groq não segue o formato esperado.',
  incomplete: 'O Groq retornou uma resposta incompleta.',
  refusal: 'O modelo recusou a decisão solicitada.',
};

export class GroqDecisionError extends Error {
  constructor(code, { status = null, usage = null } = {}) {
    super(messages[code]);
    this.name = 'GroqDecisionError';
    this.code = code;
    this.status = status;
    this.usage = usage;
  }
}

export function createGroqTransport({ getKey, fetchImpl = globalThis.fetch } = {}) {
  if (typeof getKey !== 'function' || typeof fetchImpl !== 'function') throw new GroqDecisionError('invalid_request');
  return async (body, { signal } = {}) => {
    let key;
    try {
      key = await getKey();
    } catch {
      throw new GroqDecisionError('invalid_key');
    }
    if (signal?.aborted) throw new GroqDecisionError('cancelled');
    if (typeof key !== 'string' || key !== key.trim() || !/^gsk_[A-Za-z0-9_-]{1,256}$/.test(key)) {
      throw new GroqDecisionError('invalid_key');
    }
    return fetchImpl('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST', redirect: 'error', signal,
      headers: {
        Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', 'User-Agent': 'NexusBot/1.0',
      },
      body: JSON.stringify(body),
    });
  };
}

function readUsage(usage) {
  const inputTokens = usage?.prompt_tokens;
  const outputTokens = usage?.completion_tokens;
  const totalTokens = inputTokens + outputTokens;
  if (!Number.isSafeInteger(inputTokens) || inputTokens < 0 || !Number.isSafeInteger(outputTokens) ||
      outputTokens < 0 || !Number.isSafeInteger(totalTokens) ||
      (usage.total_tokens != null && usage.total_tokens !== totalTokens)) return null;
  return { inputTokens, outputTokens, totalTokens };
}

function retryAfterMs(response) {
  const header = response.headers?.get?.('retry-after')?.trim();
  if (/^\d+$/.test(header)) {
    const milliseconds = Number(header) * 1_000;
    return Number.isSafeInteger(milliseconds) ? milliseconds : null;
  }
  const date = /^[A-Za-z]{3}, /.test(header) ? Date.parse(header) : NaN;
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : null;
}

function httpError(status) {
  if (status === 401) return 'invalid_key';
  if (status === 402) return 'quota_exhausted';
  if (status === 403 || status === 404) return 'access_denied';
  if (status === 429) return 'rate_limited';
  if (status === 408 || status >= 500) return 'unavailable';
  return 'request_rejected';
}

function readAnswer(data, status, kind, key) {
  const usage = readUsage(data?.usage);
  const fail = code => new GroqDecisionError(code, { status, usage });
  if (data?.model !== GROQ_DECISION_MODEL || !Array.isArray(data.choices) || data.choices.length !== 1) {
    throw fail('invalid_response');
  }
  const choice = data.choices[0];
  if (choice?.message?.refusal || choice?.finish_reason === 'content_filter') throw fail('refusal');
  if (choice?.finish_reason === 'length') throw fail('incomplete');
  if (choice?.finish_reason !== 'stop' || choice?.message?.role !== 'assistant' ||
      choice.message.tool_calls?.length || choice.message.function_call) throw fail('invalid_response');
  const answer = parseModelAnswer(choice.message.content, kind, key);
  if (!answer) throw fail('invalid_response');
  return { answer, usage };
}

function serializeDecision(decision, context) {
  const aliases = new Map();
  function shorten(value) {
    const match = reference.exec(value);
    if (!match) return value;
    const [, kind, id] = match;
    if (!aliases.has(id)) aliases.set(id, `@${aliases.size.toString(36)}`);
    return kind ? `${kind}:${aliases.get(id)}` : aliases.get(id);
  }

  // Reuse aliases across legal options, visible state, and history for this request only.
  const originalIds = new Map(decision.alternatives?.map(({ id }) => [shorten(id), id]));
  const content = JSON.stringify({ decision, context }, (_, value) => {
    if (typeof value === 'string') return shorten(value);
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [shorten(key), item]));
    }
    return value;
  });
  return { content, originalIds };
}

export class GroqDecisionClient {
  #transport;
  #configuration;
  #quota;
  #gameId;

  constructor({ transport, gameId, freePlanConfirmed, quota = sharedGroqFreeQuota,
    reasoningEffort = 'low', maxOutputTokens = 512 } = {}) {
    if (freePlanConfirmed !== true || typeof transport !== 'function' || !(quota instanceof GroqFreeQuota) ||
        typeof gameId !== 'string' || !gameId.trim() || !['low', 'medium'].includes(reasoningEffort) ||
        !Number.isSafeInteger(maxOutputTokens) || maxOutputTokens < 16 || maxOutputTokens > 1_024) {
      throw new GroqDecisionError('invalid_request');
    }
    this.#transport = transport;
    this.#quota = quota;
    this.#gameId = gameId;
    this.#configuration = {
      model: GROQ_DECISION_MODEL, reasoning_effort: reasoningEffort,
      max_completion_tokens: maxOutputTokens, include_reasoning: false,
    };
  }

  async decide({ decision, context, signal } = {}) {
    if (signal !== undefined && !(signal instanceof AbortSignal)) throw new GroqDecisionError('invalid_request');
    if (signal?.aborted) throw new GroqDecisionError('cancelled');
    const key = modelDecisionKey(decision);
    const schema = modelAnswerSchema(decision?.answer);
    if (key?.gameId !== this.#gameId || !schema) throw new GroqDecisionError('invalid_request');
    let payload;
    try {
      payload = serializeDecision(decision, context);
    } catch {
      throw new GroqDecisionError('invalid_request');
    }
    const body = {
      ...this.#configuration,
      messages: [{ role: 'system', content: LUNA_STRATEGY_INSTRUCTIONS }, { role: 'user', content: payload.content }],
      response_format: { type: 'json_schema', json_schema: schema },
    };
    if (signal?.aborted) throw new GroqDecisionError('cancelled');
    const settle = this.#quota.reserve(body);
    if (!settle) throw new GroqDecisionError('quota_exhausted');

    let usage;
    let listener;
    try {
      const request = () => this.#request(body, signal, decision.answer, key);
      const cancelled = signal && new Promise((_, reject) => {
        listener = addAbortListener(signal, () => reject(new GroqDecisionError('cancelled')));
      });
      const result = await (cancelled ? Promise.race([cancelled, request()]) : request());
      if (signal?.aborted) throw new GroqDecisionError('cancelled');
      usage = result.usage;
      const originalId = payload.originalIds.get(result.answer.alternativeId);
      if (originalId !== undefined) result.answer.alternativeId = originalId;
      return result;
    } catch (error) {
      usage = error?.usage;
      throw error;
    } finally {
      listener?.[Symbol.dispose]();
      settle(usage);
    }
  }

  async #request(body, signal, kind, key) {
    let response;
    try {
      response = await this.#transport(body, { signal });
    } catch (error) {
      if (signal?.aborted) throw new GroqDecisionError('cancelled');
      if (error instanceof GroqDecisionError) throw error;
      throw new GroqDecisionError('unavailable');
    }
    const { status } = response ?? {};
    if (status === 429) this.#quota.pauseAfterRateLimit(retryAfterMs(response));
    if (signal?.aborted) throw new GroqDecisionError('cancelled');
    if (!Number.isInteger(status) || status < 100 || status > 599) throw new GroqDecisionError('invalid_response');
    if (status < 200 || status >= 300) {
      // Discard upstream error bodies. They can echo input or other private information.
      const disposal = response.body?.cancel?.();
      disposal?.catch(() => {});
      throw new GroqDecisionError(httpError(status), { status });
    }
    let data;
    try {
      data = await response.json();
    } catch (error) {
      if (signal?.aborted) throw new GroqDecisionError('cancelled');
      throw new GroqDecisionError(error instanceof SyntaxError ? 'invalid_response' : 'unavailable', { status });
    }
    if (signal?.aborted) throw new GroqDecisionError('cancelled');
    return readAnswer(data, status, kind, key);
  }
}
