import assert from 'node:assert/strict';
import test from 'node:test';
import { createOpenAITransport } from '../src/main/js/openai-http-transport.mjs';
import { decisionFromPrompt } from '../src/main/js/decision-contract.mjs';
import { MatchDecisionBudget } from '../src/main/js/match-decision-budget.mjs';
import { OpenAIDecisionClient } from '../src/main/js/openai-decision-client.mjs';

test('decisão sintética usa transporte injetado uma vez e contabiliza o uso', async () => {
  const gameView = { gameId: 't30-sintetico', myPlayerId: 'seat', revision: 1 };
  const decision = decisionFromPrompt({ type: 'event', method: 'GAME_ASK', objectId: gameView.gameId,
    myPlayerId: gameView.myPlayerId, revision: 1, messageId: 1,
    data: { message: 'Manter esta mão inicial fictícia?', gameView } });
  let calls = 0;
  const transport = createOpenAITransport({ getKey: async () => 'chave-ficticia', fetchImpl: async (url, options) => {
    calls++;
    assert.equal(url, 'https://api.openai.com/v1/responses');
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers.Authorization, 'Bearer chave-ficticia');
    const body = JSON.parse(options.body);
    assert.equal(body.model, 'gpt-6-luna');
    assert.equal(body.store, false);
    return { status: 200, json: async () => ({ status: 'completed', usage: {
      input_tokens: 100, output_tokens: 20, total_tokens: 120,
    }, output: [{ type: 'message', role: 'assistant', content: [
      { type: 'output_text', text: '{"alternativeId":"yes"}' },
    ] }] }) };
  } });
  const budget = new MatchDecisionBudget({ gameId: gameView.gameId, limitUsd: '0.01' });
  const client = new OpenAIDecisionClient({ transport, budget, model: 'gpt-6-luna', maxOutputTokens: 256 });
  const result = await client.decide({ decision, context: { descricao: 'Situação fictícia para teste.' } });
  assert.equal(result.answer.alternativeId, 'yes');
  assert.equal(result.usage.totalTokens, 120);
  assert.equal(calls, 1);
  assert.equal(budget.snapshot().attempts, 1);
  assert.equal(budget.snapshot().reservedUsd, '0');
});

test('credencial ausente impede envio', async () => {
  let calls = 0;
  const transport = createOpenAITransport({ getKey: async () => '', fetchImpl: async () => { calls++; } });
  await assert.rejects(transport({}), /Credencial indisponível/);
  assert.equal(calls, 0);
});
