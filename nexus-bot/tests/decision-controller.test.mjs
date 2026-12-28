import assert from 'node:assert/strict';
import test from 'node:test';
import { createInterface } from 'node:readline/promises';
import { PassThrough } from 'node:stream';
import { DecisionController, askManual } from '../src/main/js/decision-controller.mjs';
import { initial, playing } from './local-session.mjs';

const input = text => ({ question: async () => text });
const actions = socket => socket.sent.map(request => request.action);

test('pausa antes da estratégia e permite só opções normais de uma pergunta especial', async t => {
  const { session, socket } = await playing(t);
  const warnings = [];
  const bot = new DecisionController(session, assert.fail, warning => warnings.push(warning));
  socket.event('GAME_CHOOSE_CHOICE', 3, {
    gameView: initial, choice: { message: 'Choose', specialEnabled: true, specialText: 'Special',
      keyChoices: { a: 'Exile', b: 'Keep' } },
  });
  const pause = await bot.step();
  assert.equal(pause.paused, true);
  assert.deepEqual(await bot.step(), pause);
  assert.deepEqual(warnings, [pause.warning]);
  assert.match(pause.warning, /relógio do servidor/);
  const { key } = pause.decision;
  await assert.rejects(session.answerDecision({ key, alternativeId: 'choice:1' }), /sem resposta/);
  await assert.rejects(bot.answerManual({ key, alternativeId: 'Special' }), /oferecida/);
  for (const value of ['', '0', '1 2', 'quitMatch']) await assert.rejects(askManual(bot, input(value)));
  assert.equal(socket.answers.length, 0);
  assert.ok(!actions(socket).includes('quitMatch'));
  assert.deepEqual(await askManual(bot, { question: async text => {
    assert.match(text, /1\) Exile\n2\) Keep/);
    return '2';
  } }), { accepted: true });
  assert.equal(bot.intervention, null);
  assert.deepEqual(socket.answers.map(request => request.args.value), ['b']);
});

test('não inventa limites nem desiste e atualiza a pausa quando a pergunta muda', async t => {
  const { session, socket } = await playing(t);
  const bot = new DecisionController(session, assert.fail, () => {});
  socket.event('GAME_PLAY_XMANA', 3, { gameView: initial, min: 0, max: 0 });
  const { decision } = await bot.step();
  assert.equal(decision.answer, null);
  await assert.rejects(bot.answerManual({ key: decision.key, value: 0 }), /sem resposta/);
  await askManual(bot, { output: { write: text => assert.match(text, /Sem resposta/) }, question: assert.fail });
  socket.event('GAME_ASK', 4, { gameView: initial, message: 'Exile?' });
  await assert.rejects(askManual(bot, { question: async () => {
    socket.event('GAME_ASK', 5, { gameView: initial, message: 'Sacrifice?' });
    return '1';
  } }), /pergunta atual/);
  assert.equal((await bot.step()).question.message, 'Sacrifice?');
  socket.event('GAME_OVER', 6);
  assert.equal(bot.intervention.decision, null);
  assert.equal(socket.answers.length, 0);
  assert.ok(!actions(socket).includes('quitMatch'));
});

test('estratégia sem jogada segura devolve o controle até a confirmação da ponte', async t => {
  const { session, socket } = await playing(t);
  const bot = new DecisionController(session, (prompt, { key }) =>
    prompt.data.message === 'Mulligan?' ? { key, alternativeId: 'no' } : null, () => {});
  const ask = socket.event('GAME_ASK', 3, { gameView: initial, message: 'Sacrifice?' });
  await bot.step();
  assert.equal(socket.answers.length, 0);
  socket.answerResult = request => socket.result(request, false);
  socket.replay = () => socket.receive({ ...ask, seq: undefined });
  assert.equal((await askManual(bot, input('1'))).accepted, false);
  await assert.rejects(askManual(bot, input('1')), /já foi enviada/);
  socket.answerResult = undefined;
  const answer = bot.answerManual({ key: bot.intervention.decision.key, alternativeId: 'no' });
  await assert.rejects(bot.step(), /andamento/);
  assert.equal((await answer).accepted, true);
  socket.event('GAME_ASK', 4, { gameView: initial, message: 'Mulligan?' });
  assert.equal((await bot.step()).accepted, true);
  assert.deepEqual(socket.answers.map(request => request.args.value), [true, false, false]);
});

test('confere limites de inteiros e parcelas manuais antes de transmitir', async t => {
  const { session, socket } = await playing(t);
  const bot = new DecisionController(session, () => null, () => {});
  socket.event('GAME_GET_AMOUNT', 3, { gameView: initial, min: 1, max: 2 });
  await bot.step();
  await assert.rejects(askManual(bot, input('3')), /limites/);
  const stream = new PassThrough();
  const terminal = createInterface({ input: stream, output: new PassThrough() });
  t.after(() => terminal.close());
  const pending = askManual(bot, terminal);
  stream.write('2\n');
  await pending;
  socket.event('GAME_GET_MULTI_AMOUNT', 4, { gameView: initial, min: 3, max: 3,
    messages: [{ min: 1, max: 2 }, { min: 1, max: 2 }] });
  await bot.step();
  await assert.rejects(askManual(bot, input('2 2')), /limites/);
  await askManual(bot, input('1 2'));
  assert.deepEqual(socket.answers.map(request => request.args.value), [2, '1 2']);
});
