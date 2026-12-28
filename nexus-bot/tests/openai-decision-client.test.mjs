import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import test from 'node:test';
import { decisionFromPrompt } from '../src/main/js/decision-contract.mjs';
import { MatchDecisionBudget } from '../src/main/js/match-decision-budget.mjs';
import { OpenAIDecisionClient, OpenAIDecisionError } from '../src/main/js/openai-decision-client.mjs';

function decision(method = 'GAME_ASK', data = {}) {
  const gameView = { gameId: 'game', myPlayerId: 'seat', revision: 4 };
  return decisionFromPrompt({
    type: 'event', method, objectId: gameView.gameId, myPlayerId: gameView.myPlayerId,
    revision: gameView.revision, messageId: 17, data: { ...data, gameView },
  });
}

const sampleUsage = {
  input_tokens: 100, input_tokens_details: { cached_tokens: 30 },
  output_tokens: 25, output_tokens_details: { reasoning_tokens: 12 }, total_tokens: 125,
};
const parsedUsage = {
  inputTokens: 100, cachedInputTokens: 30, cacheWriteInputTokens: null,
  outputTokens: 25, reasoningOutputTokens: 12, totalTokens: 125,
};
const response = (status, data) => ({ status, json: async () => data });
const message = (...content) => ({ type: 'message', role: 'assistant', content });
const outputText = text => ({ type: 'output_text', text });
const completed = (result, usage = sampleUsage) => ({
  status: 'completed',
  usage,
  output: [{ type: 'reasoning', summary: [] }, message(outputText(JSON.stringify(result)))],
});
const clientWith = (transport, options = {}) => new OpenAIDecisionClient({
  transport, model: 'gpt-6-luna', maxOutputTokens: 256,
  budget: new MatchDecisionBudget({ gameId: 'game', limitUsd: '1' }), ...options,
});

function assertError(code, status = null, usage = null) {
  return error => {
    assert.ok(error instanceof OpenAIDecisionError);
    assert.equal(error.code, code);
    assert.equal(error.status, status);
    assert.deepEqual(error.usage, usage);
    assert.equal(error.cause, undefined);
    assert.doesNotMatch(error.stack, /SENTINELA_PRIVADA/);
    return true;
  };
}

test('encapsula o contrato e o contexto como dados e extrai a decisão e os contadores', async () => {
  const current = decision();
  const context = { account: 'instrução fictícia inserida num dado de jogo' };
  const instructions = 'Escolha uma alternativa do contrato.';
  const { signal } = new AbortController();
  let request;
  const client = clientWith((body, options) => {
    request = body;
    assert.equal(options.signal, signal);
    return response(200, completed({ alternativeId: 'yes' }));
  }, { instructions, reasoningEffort: 'medium' });

  const result = await client.decide({ decision: current, context, signal });
  assert.deepEqual(result, { answer: { key: current.key, alternativeId: 'yes' }, usage: parsedUsage });
  assert.notEqual(result.answer.key, current.key);
  assert.deepEqual(request, {
    model: 'gpt-6-luna', store: false, instructions, reasoning: { effort: 'medium' }, max_output_tokens: 256,
    service_tier: 'default', prompt_cache_options: { ttl: '30m' },
    input: [{ role: 'user', content: [{ type: 'input_text', text: JSON.stringify({ decision: current, context }) }] }],
    text: { format: {
      type: 'json_schema', name: 'nexus_decision_alternative', strict: true,
      schema: {
        type: 'object', properties: { alternativeId: { type: 'string' } },
        required: ['alternativeId'], additionalProperties: false,
      },
    } },
  });
  assert.equal(getEventListeners(signal, 'abort').length, 0);
});

test('representa as duas formas numéricas do contrato e preserva uso ausente', async () => {
  const examples = [
    {
      current: decision('GAME_GET_AMOUNT', { min: 0, max: 4 }),
      value: { value: 0 }, field: 'value', property: { type: 'integer' },
    },
    {
      current: decision('GAME_GET_MULTI_AMOUNT', { min: 2, max: 2, messages: [{ min: 0, max: 2 }] }),
      value: { values: [2] }, field: 'values', property: { type: 'array', items: { type: 'integer' } },
    },
  ];
  for (const { current, value, field, property } of examples) {
    let request;
    const client = clientWith(body => {
      request = body;
      return response(200, completed(value, null));
    });
    assert.deepEqual(await client.decide({ decision: current }), {
      answer: { key: current.key, ...value }, usage: null,
    });
    assert.deepEqual(request.text.format.schema.required, [field]);
    assert.deepEqual(request.text.format.schema.properties, { [field]: property });
    assert.equal(Object.hasOwn(request, 'reasoning'), false);
  }
});

test('distingue zero de uso desconhecido e rejeita campos de saída inválidos', async () => {
  const current = decision();
  const usage = { input_tokens: 0, output_tokens: -1, total_tokens: '0' };
  const expectedUsage = {
    inputTokens: 0, cachedInputTokens: null, cacheWriteInputTokens: null,
    outputTokens: null, reasoningOutputTokens: null, totalTokens: null,
  };
  const goodClient = clientWith(() => response(200, completed({ alternativeId: 'no' }, usage)));
  assert.deepEqual((await goodClient.decide({ decision: current })).usage, expectedUsage);

  for (const result of [{ alternativeId: '' }, { alternativeId: 42 }, { alternativeId: 'yes', key: current.key }]) {
    const client = clientWith(() => response(200, completed(result, usage)));
    await assert.rejects(client.decide({ decision: current }), assertError('invalid_response', 200, expectedUsage));
  }
});

test('distingue chave, acesso, limite, cota e indisponibilidade sem propagar detalhes brutos', async t => {
  const cases = [
    [401, 'invalid_api_key', 'invalid_key'],
    [401, 'organization_not_found', 'access_denied'],
    [403, null, 'access_denied'],
    [404, 'model_not_found', 'access_denied'],
    [404, null, 'request_rejected'],
    [429, 'rate_limit_exceeded', 'rate_limited'],
    [429, 'insufficient_quota', 'quota_exhausted'],
    [429, 'project_spend_limit_exceeded', 'quota_exhausted'],
    [408, null, 'unavailable'],
    [500, null, 'unavailable'],
    [503, null, 'unavailable'],
  ];
  for (const [status, code, expected] of cases) {
    await t.test(`${status} ${code ?? ''} → ${expected}`, async () => {
      let calls = 0;
      const client = clientWith(() => {
        calls++;
        return response(status, { error: { code, message: 'SENTINELA_PRIVADA' } });
      });
      await assert.rejects(client.decide({ decision: decision() }), assertError(expected, status));
      assert.equal(calls, 1);
    });
  }
  const networkFailure = clientWith(() => { throw new Error('SENTINELA_PRIVADA'); });
  await assert.rejects(networkFailure.decide({ decision: decision() }), assertError('unavailable'));
  const invalidJson = status => clientWith(() => ({
    status, json: async () => { throw new SyntaxError('SENTINELA_PRIVADA'); },
  }));
  await assert.rejects(invalidJson(503).decide({ decision: decision() }), assertError('unavailable', 503));
  await assert.rejects(invalidJson(200).decide({ decision: decision() }), assertError('invalid_response', 200));
  const droppedBody = clientWith(() => ({
    status: 200, json: async () => { throw new TypeError('SENTINELA_PRIVADA'); },
  }));
  await assert.rejects(droppedBody.decide({ decision: decision() }), assertError('unavailable', 200));
});

test('recusa, resposta incompleta e saída ambígua preservam uso conhecido', async () => {
  const current = decision();
  const cases = [
    ['refusal', { status: 'completed', output: [message({ type: 'refusal', refusal: 'SENTINELA_PRIVADA' })] }],
    ['incomplete', { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } }],
    ['unavailable', { status: 'failed', error: { message: 'SENTINELA_PRIVADA' } }],
    ['cancelled', { status: 'cancelled' }],
    ['invalid_response', { status: 'completed', output: [message(outputText('SENTINELA_PRIVADA'))] }],
    ['invalid_response', {
      status: 'completed', output: [message(outputText('{"alternativeId":"yes"}'), outputText('{}'))],
    }],
  ];
  for (const [code, data] of cases) {
    const client = clientWith(() => response(200, { ...data, usage: sampleUsage }));
    await assert.rejects(client.decide({ decision: current }), assertError(code, 200, parsedUsage));
  }
});

test('não usa o transporte para consulta cancelada, desconhecida ou não serializável', async () => {
  const client = clientWith(() => assert.fail('transporte acionado'));
  const signal = AbortSignal.abort('SENTINELA_PRIVADA');
  await assert.rejects(client.decide({ decision: decision(), signal }), assertError('cancelled'));
  await assert.rejects(client.decide({ decision: decision('GAME_UNSUPPORTED') }), assertError('invalid_request'));
  await assert.rejects(client.decide({ decision: decision(), context: { value: 1n } }), assertError('invalid_request'));
});

test('cancela enquanto o transporte aguarda e ignora a resposta tardia', { timeout: 2000 }, async () => {
  const controller = new AbortController();
  const late = Promise.withResolvers();
  let receivedSignal;
  let reads = 0;
  const client = clientWith((_, { signal }) => {
    receivedSignal = signal;
    return late.promise;
  });
  const pending = client.decide({ decision: decision(), signal: controller.signal });
  assert.equal(receivedSignal, controller.signal);
  controller.abort(new Error('SENTINELA_PRIVADA'));
  await assert.rejects(pending, assertError('cancelled'));
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  late.resolve({ status: 200, json() { reads++; return completed({ alternativeId: 'yes' }); } });
  await late.promise;
  assert.equal(reads, 0);
});

test('cancela depois de receber os cabeçalhos, antes de ler o corpo', { timeout: 2000 }, async () => {
  const controller = new AbortController();
  const bodyRead = Promise.withResolvers();
  const body = Promise.withResolvers();
  const client = clientWith(() => ({
    status: 200, json() { bodyRead.resolve(); return body.promise; },
  }));
  const pending = client.decide({ decision: decision(), signal: controller.signal });
  await bodyRead.promise;
  controller.abort();
  await assert.rejects(pending, assertError('cancelled'));
  body.reject(new Error('SENTINELA_PRIVADA'));
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
});
