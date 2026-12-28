import assert from 'node:assert/strict';
import test from 'node:test';
import { decisionFromPrompt } from '../src/main/js/decision-contract.mjs';
import { MatchDecisionBudget } from '../src/main/js/match-decision-budget.mjs';
import { OpenAIDecisionClient, OpenAIDecisionError } from '../src/main/js/openai-decision-client.mjs';

function request(gameId = 'game') {
  const gameView = { gameId, myPlayerId: 'seat', revision: 1 };
  return {
    decision: decisionFromPrompt({
      type: 'event', method: 'GAME_ASK', objectId: gameId, myPlayerId: 'seat', revision: 1,
      messageId: 1, data: { gameView },
    }),
  };
}

function reply(status, data) {
  return { status, json: async () => data };
}

const usage = {
  input_tokens: 100, input_tokens_details: { cached_tokens: 30, cache_write_tokens: 20 },
  output_tokens: 25, output_tokens_details: { reasoning_tokens: 8 }, total_tokens: 125,
};

function completed(reportedUsage = usage) {
  return reply(200, {
    status: 'completed', usage: reportedUsage,
    output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '{"alternativeId":"yes"}' }] }],
  });
}

function clientWith(budget, transport, options = {}) {
  return new OpenAIDecisionClient({ budget, transport, model: 'gpt-6-luna', maxOutputTokens: 256, ...options });
}

const newBudget = (limitUsd = '0.0005') => new MatchDecisionBudget({ gameId: 'game', limitUsd });
const hasCode = code => error => error instanceof OpenAIDecisionError && error.code === code;

test('exige teto positivo, partida, modelo tarifado e limite de saída antes do transporte', async () => {
  const budget = newBudget();
  const transport = () => assert.fail('transporte acionado');
  for (const limit of ['0', '-1', '0.1\n', '1e-4', '0.0000000001', 1, null]) {
    assert.throws(() => newBudget(limit));
  }
  assert.throws(() => new MatchDecisionBudget({ gameId: '', limitUsd: '1' }), TypeError);
  for (const options of [
    { budget: undefined }, { model: 'modelo-sem-tarifa' }, { maxOutputTokens: undefined },
    { maxOutputTokens: 15 }, { maxOutputTokens: 128_001 },
  ]) {
    assert.throws(() => clientWith(budget, transport, options), hasCode('invalid_request'));
  }
  const client = clientWith(budget, transport);
  await assert.rejects(client.decide(request('outra-partida')), hasCode('invalid_request'));
  await assert.rejects(client.decide({ ...request(), signal: AbortSignal.abort() }), hasCode('cancelled'));
  assert.equal(budget.snapshot().attempts, 0);
  assert.equal(budget.snapshot().spentUsd, '0');
  assert.equal(budget.snapshot().reservedUsd, '0');
});

test('reserva antes do transporte, bloqueia consulta concorrente e libera saldo após uso informado', async () => {
  const budget = newBudget();
  const pending = Promise.withResolvers();
  let calls = 0;
  const first = clientWith(budget, body => {
    calls++;
    assert.equal(body.max_output_tokens, 256);
    assert.equal(body.service_tier, 'default');
    assert.deepEqual(body.prompt_cache_options, { ttl: '30m' });
    assert.equal(budget.snapshot().attempts, 1);
    assert.notEqual(budget.snapshot().reservedUsd, '0');
    return pending.promise;
  });
  const retry = clientWith(budget, () => { calls++; return completed(); });
  const decision = first.decide(request());
  await assert.rejects(retry.decide(request()), hasCode('budget_exhausted'));
  assert.equal(calls, 1);
  pending.resolve(completed());
  assert.equal((await decision).usage.cacheWriteInputTokens, 20);
  assert.deepEqual(budget.snapshot(), {
    gameId: 'game', pricingCheckedOn: '2026-12-25', limitUsd: '0.0005', spentUsd: '0.0000203',
    uncertainUsd: '0', reservedUsd: '0', remainingUsd: '0.0004797', attempts: 1, uncertainAttempts: 0,
    estimateExceeded: false,
  });
  await retry.decide(request());
  assert.equal(calls, 2);
  assert.equal(budget.snapshot().spentUsd, '0.0000406');
});

test('mantém a reserva no consumo incerto e reavalia o saldo para toda nova tentativa', async () => {
  const budget = newBudget();
  let calls = 0;
  let reserved;
  const client = clientWith(budget, () => {
    calls++;
    reserved = budget.snapshot().reservedUsd;
    throw new TypeError('conexão de teste interrompida');
  });
  await assert.rejects(client.decide(request()), hasCode('unavailable'));
  const state = budget.snapshot();
  assert.equal(state.spentUsd, reserved);
  assert.equal(state.uncertainUsd, reserved);
  assert.equal(state.uncertainAttempts, 1);
  assert.equal(state.reservedUsd, '0');
  await assert.rejects(client.decide(request()), hasCode('budget_exhausted'));
  assert.equal(calls, 1);
  assert.deepEqual(budget.snapshot(), state);
});

test('admite reserva exatamente no teto e bloqueia desde a primeira chamada sem saldo suficiente', async () => {
  const probe = newBudget('1');
  let amount;
  await clientWith(probe, () => {
    amount = probe.snapshot().reservedUsd;
    return completed();
  }).decide(request());

  const tiny = newBudget('0.000000001');
  const blocked = clientWith(tiny, () => assert.fail('transporte acionado'));
  await assert.rejects(blocked.decide(request()), hasCode('budget_exhausted'));
  assert.equal(tiny.snapshot().attempts, 0);

  const budget = newBudget(amount);
  const client = clientWith(budget, () => completed(null));
  await client.decide(request());
  assert.equal(budget.snapshot().spentUsd, amount);
  assert.equal(budget.snapshot().remainingUsd, '0');
  await assert.rejects(client.decide(request()), hasCode('budget_exhausted'));
  assert.equal(budget.snapshot().attempts, 1);
});

test('debita uso recebido em erro e cobra a maior tarifa possível quando falta detalhe de cache', async () => {
  const budget = newBudget('1');
  const chargedFailure = clientWith(budget, () => reply(429, { usage, error: { code: 'rate_limit_exceeded' } }));
  await assert.rejects(chargedFailure.decide(request()), hasCode('rate_limited'));
  assert.equal(budget.snapshot().spentUsd, '0.0000203');

  const incompleteCache = clientWith(budget, () => completed({
    ...usage, input_tokens_details: { cached_tokens: 30 },
  }));
  await incompleteCache.decide(request());
  assert.equal(budget.snapshot().uncertainUsd, '0.00002155');
  assert.equal(budget.snapshot().spentUsd, '0.00004185');
  assert.equal(budget.snapshot().attempts, 2);
});

test('aplica tarifas por faixa do total de entrada e conta raciocínio uma vez', async () => {
  for (const [input, expected] of [[272_000, '0.0272015'], [272_001, '0.0543992']]) {
    const budget = newBudget('1');
    const client = clientWith(budget, () => completed({
      input_tokens: input, input_tokens_details: { cached_tokens: 100, cache_write_tokens: 100 },
      output_tokens: 16, output_tokens_details: { reasoning_tokens: 10 }, total_tokens: input + 16,
    }), { maxOutputTokens: 16 });
    await client.decide({ ...request(), context: 'a'.repeat(272_001) });
    assert.equal(budget.snapshot().spentUsd, expected);
    assert.equal(budget.snapshot().uncertainAttempts, 0);
  }
});

test('cancela após despachar, debita a reserva e ignora um resultado tardio', async () => {
  const budget = newBudget();
  const response = Promise.withResolvers();
  const controller = new AbortController();
  const client = clientWith(budget, () => response.promise);
  const current = client.decide({ ...request(), signal: controller.signal });
  const reserved = budget.snapshot().reservedUsd;
  controller.abort();
  await assert.rejects(current, hasCode('cancelled'));
  const settled = budget.snapshot();
  assert.equal(settled.spentUsd, reserved);
  assert.equal(settled.uncertainAttempts, 1);
  assert.equal(settled.reservedUsd, '0');
  response.resolve(completed());
  await response.promise;
  assert.deepEqual(budget.snapshot(), settled);
});

test('bloqueia outras chamadas quando o uso excede a estimativa, mesmo com saldo', async () => {
  const budget = newBudget('1');
  let calls = 0;
  const client = clientWith(budget, () => {
    calls++;
    return completed({ ...usage, input_tokens: 100_000, total_tokens: 100_025 });
  });
  await client.decide(request());
  assert.equal(budget.snapshot().estimateExceeded, true);
  assert.notEqual(budget.snapshot().remainingUsd, '0');
  await assert.rejects(client.decide(request()), hasCode('budget_exhausted'));
  assert.equal(calls, 1);
});
