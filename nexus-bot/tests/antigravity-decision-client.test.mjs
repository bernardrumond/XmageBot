import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { createInterface } from 'node:readline';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { AntigravityDecisionClient, AntigravityMatchSession, parseAntigravityOutput } from '../src/main/js/antigravity-decision-client.mjs';

function fakeCli(model) {
  const child = new EventEmitter();
  Object.assign(child, { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() });
  const pipe = createInterface({ input: child.stdin });
  const finish = () => {
    pipe.close();
    child.stdout.end();
    child.stderr.end();
    setImmediate(() => child.emit('close', 0));
  };
  child.kill = finish;
  child.stdin.once('end', finish);
  const publish = event => child.stdout.write(JSON.stringify(event) + '\n');
  pipe.on('line', line => child.emit('prompt', JSON.parse(line).message.content));
  child.reply = response => publish({ event: 'result', result: { status: 'SUCCESS', response: JSON.stringify(response) } });
  setImmediate(() => publish({ event: 'init', init: { agent: 'nexus-commander-pilot', model } }));
  return child;
}

test('reutiliza a CLI para decisões com formatos diferentes e descarta uma resposta atrasada', async t => {
  const model = 'gemini-helium-low';
  const child = fakeCli(model);
  let starts = 0;
  const session = new AntigravityMatchSession(model, { launch() { starts++; return child; } });
  t.after(() => session.close());
  const firstPrompt = once(child, 'prompt');
  const first = session.request({ content: 'first', schema: { required: ['value'] } });
  assert.match((await firstPrompt)[0], /first/);
  child.reply({ value: 1 });
  assert.deepEqual(await first, { value: 1 });

  const stop = new AbortController();
  const secondPrompt = once(child, 'prompt');
  const second = session.request({ content: 'second', schema: { required: ['alternativeId'] }, signal: stop.signal });
  assert.match((await secondPrompt)[0], /alternativeId/);
  stop.abort();
  await assert.rejects(second, { code: 'cancelled' });
  await assert.rejects(session.request({ content: 'too soon', schema: {} }), { code: 'unavailable' });
  child.reply({ alternativeId: 'stale' });

  const thirdPrompt = once(child, 'prompt');
  const third = session.request({ content: 'third', schema: { required: ['alternativeId'] } });
  assert.match((await thirdPrompt)[0], /third/);
  child.reply({ alternativeId: 'keep' });
  assert.deepEqual(await third, { alternativeId: 'keep' });
  assert.equal(starts, 1);
});

test('aceita cópias idênticas da CLI e recusa escolhas contraditórias', () => {
  const keep = '{"alternativeId":"keep"}';
  assert.deepEqual(parseAntigravityOutput({ response: `${keep}\n${keep}\n` }), { alternativeId: 'keep' });
  assert.throws(() => parseAntigravityOutput({ response: `${keep}\n{"alternativeId":"mulligan"}` }),
    { code: 'invalid_response' });
});

test('monta um pedido por assento e vincula a resposta à pergunta original', async () => {
  const model = 'gemini-helium-low';
  const seats = ['primeiro', 'segundo'];
  const requests = new Map();
  const answers = await Promise.all(seats.map(seatId => {
    const key = { gameId: 'mesa', seatId, revision: 1, questionId: 1 };
    const client = new AntigravityDecisionClient({ model, gameId: key.gameId, request: async options => {
      requests.set(seatId, options);
      return { alternativeId: 'keep' };
    } });
    return client.decide({ decision: { key, answer: 'alternative' }, context: { myHand: [seatId] } });
  }));
  for (const [i, seatId] of seats.entries()) {
    const request = requests.get(seatId);
    assert.equal(request.model, model);
    assert.deepEqual(JSON.parse(request.content).context.myHand, [seatId]);
    assert.deepEqual(request.schema.required, ['alternativeId']);
    assert.equal(answers[i].answer.key.seatId, seatId);
    assert.equal(answers[i].answer.alternativeId, 'keep');
  }
});

test('rejeita uma pergunta de outra partida e uma resposta fora do esquema', async () => {
  const client = new AntigravityDecisionClient({ model: 'gemini-helium-low', gameId: 'mesa',
    request: async () => ({ value: '2' }) });
  const key = { gameId: 'mesa', seatId: 'piloto', revision: 1, questionId: 1 };
  await assert.rejects(client.decide({ decision: { key: { ...key, gameId: 'outra' }, answer: 'integer' } }),
    { code: 'invalid_request' });
  await assert.rejects(client.decide({ decision: { key, answer: 'integer' } }), { code: 'invalid_response' });
});
