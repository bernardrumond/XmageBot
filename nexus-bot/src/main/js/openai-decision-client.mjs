import { addAbortListener } from 'node:events';
import { hasDecisionPricing, LUNA_DECISION_PRICING, MatchDecisionBudget } from './match-decision-budget.mjs';
import { modelAnswerSchema, modelDecisionKey, parseModelAnswer } from './model-decision-format.mjs';

const MESSAGE = {
  cancelled: 'A consulta à OpenAI foi cancelada.',
  invalid_key: 'A OpenAI recusou a autenticação da chave de API.',
  access_denied: 'A chave ou o projeto não tem acesso ao recurso solicitado.',
  rate_limited: 'A OpenAI atingiu o limite temporário de requisições.',
  quota_exhausted: 'A cota ou o saldo da API foi esgotado.',
  budget_exhausted: 'O controle de orçamento da partida bloqueou a consulta.',
  unavailable: 'O serviço da OpenAI está indisponível.',
  request_rejected: 'A OpenAI rejeitou a requisição.',
  invalid_request: 'A decisão ou a configuração da consulta é inválida.',
  invalid_response: 'A resposta da OpenAI não segue o formato esperado.',
  incomplete: 'A OpenAI retornou uma resposta incompleta.',
  refusal: 'O modelo recusou a decisão solicitada.',
};

export class OpenAIDecisionError extends Error {
  constructor(code, { status = null, usage = null, retryAfterMs = null } = {}) {
    super(MESSAGE[code]);
    this.name = 'OpenAIDecisionError';
    this.code = code;
    this.status = status;
    this.usage = usage;
    this.retryAfterMs = retryAfterMs;
  }
}

const quotaCodes = new Set([
  'insufficient_quota', 'credit_balance_exhausted', 'organization_usage_limit_exceeded',
  'organization_spend_limit_exceeded', 'project_spend_limit_exceeded', 'api_key_spend_limit_exceeded',
]);
const accessCodes = new Set([
  'model_not_found', 'organization_not_found', 'project_not_found', 'insufficient_permissions',
]);
const isText = value => typeof value === 'string' && value.trim().length > 0;
const isCount = value => Number.isSafeInteger(value) && value >= 0;
const count = value => isCount(value) ? value : null;
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function readUsage(usage) {
  if (!isRecord(usage)) return null;
  return {
    inputTokens: count(usage.input_tokens),
    cachedInputTokens: count(usage.input_tokens_details?.cached_tokens),
    cacheWriteInputTokens: count(usage.input_tokens_details?.cache_write_tokens),
    outputTokens: count(usage.output_tokens),
    reasoningOutputTokens: count(usage.output_tokens_details?.reasoning_tokens),
    totalTokens: count(usage.total_tokens),
  };
}

function httpError(status, apiCode) {
  if (status === 401 && apiCode === 'invalid_api_key') return 'invalid_key';
  if (status === 403 || accessCodes.has(apiCode)) return 'access_denied';
  if (status === 401) return 'invalid_key';
  if (status === 429) return quotaCodes.has(apiCode) ? 'quota_exhausted' : 'rate_limited';
  if (status === 408 || status >= 500) return 'unavailable';
  return 'request_rejected';
}

function retryAfter(response) {
  const header = response.headers?.get?.('retry-after');
  if (typeof header !== 'string') return null;
  const value = header.trim();
  if (!value) return null;
  if (/^\d+$/.test(value)) return Number(value) * 1_000;
  if (!/^[A-Za-z]{3}/.test(value)) return null;
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : null;
}

function readAnswer(data, status, kind, key) {
  const usage = readUsage(data?.usage);
  const fail = code => new OpenAIDecisionError(code, { status, usage });
  if (data?.status === 'incomplete') throw fail('incomplete');
  if (data?.status === 'cancelled') throw fail('cancelled');
  if (data?.status === 'failed') throw fail('unavailable');
  if (data?.status !== 'completed' || !Array.isArray(data.output)) throw fail('invalid_response');

  // Raw Responses JSON puts model messages alongside optional reasoning items.
  const messages = data.output.filter(item => item?.type === 'message' && item.role === 'assistant');
  if (messages.some(item => item.status === 'incomplete' || item.status === 'in_progress')) throw fail('incomplete');
  if (messages.some(item => item.status !== undefined && item.status !== 'completed' ||
      !Array.isArray(item.content))) throw fail('invalid_response');
  const content = messages.flatMap(item => item.content);
  if (content.some(part => part?.type === 'refusal')) throw fail('refusal');
  const texts = content.filter(part => part?.type === 'output_text');
  if (texts.length !== 1) throw fail('invalid_response');
  const answer = parseModelAnswer(texts[0].text, kind, key);
  if (!answer) throw fail('invalid_response');
  return { answer, usage };
}

export class OpenAIDecisionClient {
  #transport;
  #configuration;
  #budget;

  // transport(body, { signal }) makes one POST /v1/responses attempt and returns { status, json(), headers? }.
  constructor({ transport, model, instructions, reasoningEffort, maxOutputTokens, budget } = {}) {
    if (typeof transport !== 'function' || !(budget instanceof MatchDecisionBudget) ||
        !hasDecisionPricing(model, maxOutputTokens) ||
        (instructions !== undefined && !isText(instructions)) ||
        (reasoningEffort !== undefined && !isText(reasoningEffort))) {
      throw new OpenAIDecisionError('invalid_request');
    }
    this.#transport = transport;
    this.#budget = budget;
    this.#configuration = {
      model, store: false,
      max_output_tokens: maxOutputTokens,
      service_tier: LUNA_DECISION_PRICING.serviceTier,
      prompt_cache_options: { ttl: LUNA_DECISION_PRICING.cacheTtl },
    };
    if (instructions !== undefined) this.#configuration.instructions = instructions;
    if (reasoningEffort !== undefined) this.#configuration.reasoning = { effort: reasoningEffort };
  }

  async decide({ decision, context, signal } = {}) {
    if (signal !== undefined && !(signal instanceof AbortSignal)) {
      throw new OpenAIDecisionError('invalid_request');
    }
    if (signal?.aborted) throw new OpenAIDecisionError('cancelled');
    const key = modelDecisionKey(decision);
    if (key?.gameId !== this.#budget.gameId) throw new OpenAIDecisionError('invalid_request');
    const kind = decision.answer;
    const schema = modelAnswerSchema(kind);
    if (!schema) throw new OpenAIDecisionError('invalid_request');

    let input;
    try {
      input = JSON.stringify({ decision, context });
    } catch {
      throw new OpenAIDecisionError('invalid_request');
    }
    const body = {
      ...structuredClone(this.#configuration),
      input: [{ role: 'user', content: [{ type: 'input_text', text: input }] }],
      text: { format: { type: 'json_schema', ...schema } },
    };
    if (signal?.aborted) throw new OpenAIDecisionError('cancelled');
    const settle = this.#budget.reserve(body);
    if (!settle) throw new OpenAIDecisionError('budget_exhausted');
    let usage;
    try {
      const result = signal ? await this.#requestWithCancellation(body, signal, kind, key)
        : await this.#request(body, signal, kind, key);
      usage = result.usage;
      return result;
    } catch (error) {
      usage = error?.usage;
      throw error;
    } finally {
      settle(usage);
    }
  }

  async #requestWithCancellation(body, signal, kind, key) {
    let listener;
    const cancelled = new Promise((_, reject) => {
      listener = addAbortListener(signal, () => reject(new OpenAIDecisionError('cancelled')));
    });
    try {
      const result = await Promise.race([cancelled, this.#request(body, signal, kind, key)]);
      if (signal.aborted) throw new OpenAIDecisionError('cancelled');
      return result;
    } finally {
      listener[Symbol.dispose]();
    }
  }

  async #request(body, signal, kind, key) {
    let response;
    try {
      response = await this.#transport(body, { signal });
    } catch {
      throw new OpenAIDecisionError(signal?.aborted ? 'cancelled' : 'unavailable');
    }
    if (signal?.aborted) throw new OpenAIDecisionError('cancelled');
    const { status } = response ?? {};
    if (!Number.isInteger(status) || status < 100 || status > 599) {
      throw new OpenAIDecisionError('invalid_response');
    }

    let data;
    try {
      data = await response.json();
    } catch (error) {
      if (signal?.aborted) throw new OpenAIDecisionError('cancelled');
      if (status >= 200 && status < 300) {
        const code = error instanceof SyntaxError ? 'invalid_response' : 'unavailable';
        throw new OpenAIDecisionError(code, { status });
      }
    }
    if (signal?.aborted) throw new OpenAIDecisionError('cancelled');
    if (status < 200 || status >= 300) {
      const code = httpError(status, data?.error?.code);
      throw new OpenAIDecisionError(code, {
        status, usage: readUsage(data?.usage),
        retryAfterMs: code === 'rate_limited' || code === 'unavailable' ? retryAfter(response) : null,
      });
    }
    return readAnswer(data, status, kind, key);
  }
}
