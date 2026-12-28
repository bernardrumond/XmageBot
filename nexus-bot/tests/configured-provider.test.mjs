import assert from 'node:assert/strict';
import test from 'node:test';
import { createConfiguredProvider } from '../src/main/js/configured-provider.mjs';

const apiKey = 'test-key';
const model = 'model-id';
const envelope = content => Response.json({ choices: [{ message: { content } }] });

test('Kimi usa Chat Completions e conserva a identidade da decisão original', async () => {
  const calls = [];
  const client = createConfiguredProvider({ provider: 'kimi', apiKey, model }, async (url, request) => {
    calls.push(JSON.parse(request.body));
    assert.equal(url, 'https://api.moonshot.ai/v1/chat/completions');
    assert.equal(request.headers.Authorization, 'Bearer ' + apiKey);
    assert.equal(request.redirect, 'error');
    assert.equal(calls.at(-1).model, model);
    return envelope(calls.length === 1 ? '{"ok":true}' : '{"alternativeId":"keep"}');
  });
  await client.check();
  const pilot = client.pilot('mesa');
  const key = { gameId: 'mesa', seatId: 'primeiro', revision: 1, questionId: 1 };
  const answer = await pilot.decide({ decision: { key, answer: 'alternative' }, context: { myHand: ['Forest'] } });
  assert.deepEqual(answer.answer, { key, alternativeId: 'keep' });
  assert.deepEqual(JSON.parse(calls[1].messages[1].content).context.myHand, ['Forest']);
  await assert.rejects(pilot.decide({ decision: { key: { ...key, seatId: 'segundo' }, answer: 'alternative' } }),
    { code: 'invalid_request' });
  assert.equal(calls.length, 2);
});

test('Claude envia estudo pela API Messages e lê apenas blocos de texto', async () => {
  const client = createConfiguredProvider({ provider: 'claude', apiKey, model }, async (url, request) => {
    const body = JSON.parse(request.body);
    assert.equal(url, 'https://api.anthropic.com/v1/messages');
    assert.equal(request.headers['x-api-key'], apiKey);
    assert.ok(request.headers['anthropic-version']);
    assert.match(body.system, /Estude este deck/);
    assert.deepEqual(body.messages, [{ role: 'user', content: '{"cartas":["Forest"]}' }]);
    return Response.json({ content: [{ type: 'thinking', thinking: 'unused' }, { type: 'text', text: '{"plano":"Verde"}' }] });
  });
  assert.deepEqual(await client.study({ instructions: 'Estude este deck', data: { cartas: ['Forest'] }, schema: {} }),
    { plano: 'Verde' });
});

test('API local aceita conexão sem chave e erros do servidor não expõem segredos', async () => {
  const client = createConfiguredProvider({ provider: 'compatible', baseUrl: 'http://localhost:11434/v1/', apiKey: '', model },
    async (url, request) => {
      assert.equal(url, 'http://localhost:11434/v1/chat/completions');
      assert.equal(request.headers.Authorization, undefined);
      return new Response('body-with-private-data', { status: 401 });
    });
  await assert.rejects(client.check(), error => error.code === 'invalid_key' && !error.message.includes('private-data'));
  for (const baseUrl of ['http://remote.example/v1', 'https://user:password@api.example/v1', 'https://api.example/v1?key=x']) {
    assert.throws(() => createConfiguredProvider({ provider: 'compatible', baseUrl, apiKey, model }),
      { code: 'invalid_request' });
  }
  assert.throws(() => createConfiguredProvider({ provider: 'kimi', baseUrl: 'https://remote.example/v1', apiKey, model }),
    { code: 'invalid_request' });
});
