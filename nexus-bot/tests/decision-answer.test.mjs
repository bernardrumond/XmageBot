import assert from 'node:assert/strict';
import test from 'node:test';
import { decisionFromPrompt } from '../src/main/js/decision-contract.mjs';
import { playing, initial } from './local-session.mjs';

const target = '00000000-0000-4000-8000-000000000001';
async function read(session) {
  return decisionFromPrompt(await session.waitForPrompt());
}

test('valida opções e chaves e só emite um envio, mesmo com concorrência e repetição do quadro', async t => {
  const { socket, session } = await playing(t);
  const prompt = socket.event('GAME_TARGET', 3, { gameView: initial, targets: [target] });
  const delivered = await session.waitForPrompt();
  const { key } = decisionFromPrompt(delivered);
  const answer = { key, alternativeId: `target:${target}` };
  delivered.data.targets.push('invented');
  for (const [field, value] of Object.entries({ gameId: 'foreign', seatId: 'b', revision: 2, questionId: 4 })) {
    await assert.rejects(session.answerDecision({ ...answer, key: { ...key, [field]: value } }), /pergunta atual/);
  }
  await assert.rejects(session.answerDecision({ ...answer, alternativeId: 'target:invented' }), /não foi oferecida/);
  await assert.rejects(session.answerDecision({ ...answer, value: true }), /Formato/);
  assert.equal(socket.answers.length, 0);

  const sent = session.answerDecision(answer);
  await assert.rejects(session.answerDecision(answer), /andamento/);
  assert.deepEqual(await sent, { accepted: true });
  socket.receive({ ...prompt, seq: 4 });
  await assert.rejects(session.answerDecision(answer), /pergunta atual/);
  assert.deepEqual(socket.answers.map(({ action, args }) => ({ action, args })), [
    { action: 'sendPlayerUUID', args: { gameId: 'game', value: target } },
  ]);
});

test('invalida a pergunta com nova revisão, nova pergunta, prioridade alheia e fim de jogo', async t => {
  const { socket, session } = await playing(t);
  socket.event('GAME_ASK', 3, { gameView: initial });
  const first = await read(session);
  socket.event('GAME_ASK', 4, { gameView: initial });
  const second = await read(session);
  assert.equal(first.key.revision, second.key.revision);
  await assert.rejects(session.answerDecision({ key: first.key, alternativeId: 'no' }), /pergunta atual/);

  const nextFrame = { ...initial, turn: 3 };
  socket.event('GAME_UPDATE', 5, nextFrame);
  socket.event('GAME_ASK', 4, { gameView: initial }, 6);
  assert.equal(session.seatView.turn, 3);
  await assert.rejects(session.answerDecision({ key: second.key, alternativeId: 'no' }), /pergunta atual/);

  socket.event('GAME_SELECT', 7, { gameView: { ...nextFrame, priorityPlayerName: 'Bob' }, message: 'Priority' });
  const otherSeat = await read(session);
  await assert.rejects(session.answerDecision({ key: otherSeat.key, alternativeId: 'pass' }), /outro assento/);
  socket.event('GAME_OVER', 8);
  await assert.rejects(session.waitForPrompt(), /terminou/);
  await assert.rejects(session.answerDecision({ key: otherSeat.key, alternativeId: 'pass' }), /pergunta atual/);
  assert.equal(socket.answers.length, 0);
});

test('reconsulta o assento uma vez após recusa e só permite nova escolha explícita', async t => {
  const { socket, session } = await playing(t);
  const ask = socket.event('GAME_ASK', 3, { gameView: initial, message: 'Mulligan?' });
  const decision = await read(session);
  socket.answerResult = request => socket.result(request, false);
  socket.replay = () => {
    socket.receive({ ...ask, seq: undefined, data: { ...ask.data, gameView: { ...initial, turn: 0 } } });
    socket.receive({ ...ask, seq: undefined, data: { ...ask.data, message: 'Outra pergunta' } });
    socket.receive({ ...ask, seq: undefined });
  };
  const declined = { key: decision.key, alternativeId: 'yes' };
  const result = await session.answerDecision(declined);
  assert.deepEqual(result, { accepted: false, code: 'FAILED', decision });
  assert.deepEqual(socket.sent.slice(-2).map(({ action, args }) => ({ action, args })), [
    { action: 'sendPlayerBoolean', args: { gameId: 'game', value: true } },
    { action: 'joinGame', args: { gameId: 'game' } },
  ]);
  assert.equal(socket.answers.length, 1);
  await assert.rejects(session.answerDecision(declined), /já foi enviada/);
  socket.answerResult = undefined;
  assert.deepEqual(await session.answerDecision({ key: result.decision.key, alternativeId: 'no' }), { accepted: true });
  assert.deepEqual(socket.answers.map(({ args }) => args.value), [true, false]);
});

test('preserva uma nova pergunta recebida antes do resultado da tentativa recusada', async t => {
  const { socket, session } = await playing(t);
  socket.event('GAME_ASK', 3, { gameView: initial });
  const decision = await read(session);
  socket.answerResult = request => {
    socket.event('GAME_ASK', 4, { gameView: initial });
    socket.result(request, false);
  };
  const result = await session.answerDecision({ key: decision.key, alternativeId: 'yes' });
  assert.equal(result.accepted, false);
  assert.equal(result.decision.key.questionId, 4);
  assert.equal(socket.sent.filter(({ action }) => action === 'joinGame').length, 1);
  assert.equal(socket.answers.length, 1);
  await assert.rejects(session.answerDecision({ key: decision.key, alternativeId: 'no' }), /pergunta atual/);
});

test('mantém a pergunta antiga encerrada quando a confirmação é incerta ou a reconsulta não traz pergunta', async t => {
  const { socket, session } = await playing(t);
  const first = socket.event('GAME_ASK', 3, { gameView: initial });
  const decision = await read(session);
  socket.answerResult = () => {};
  await assert.rejects(session.answerDecision({ key: decision.key, alternativeId: 'yes' }), /Tempo limite/);
  socket.receive({ ...first, seq: 4 });
  await assert.rejects(session.answerDecision({ key: decision.key, alternativeId: 'no' }), /pergunta atual/);
  assert.equal(socket.sent.filter(({ action }) => action === 'joinGame').length, 1);

  socket.event('GAME_ASK', 5, { gameView: initial });
  const current = await read(session);
  socket.answerResult = request => socket.result(request, false);
  socket.replay = () => socket.receive({ ...first, seq: undefined });
  assert.deepEqual(await session.answerDecision({ key: current.key, alternativeId: 'yes' }), {
    accepted: false, code: 'FAILED', decision: null,
  });
  assert.equal(socket.answers.length, 2);
  assert.equal(socket.sent.filter(({ action }) => action === 'joinGame').length, 2);
});

test('envia quantidades, distribuições, escolhas, pilhas e conclusão no formato da ponte', async t => {
  const { socket, session } = await playing(t);
  const scenarios = [
    ['GAME_GET_AMOUNT', { min: 1, max: 3 }, { value: 3 }, 'sendPlayerInteger', 3, [{ value: 4 }, { value: '3' }]],
    ['GAME_GET_MULTI_AMOUNT', { min: 4, max: 4, messages: [{ min: 1, max: 2 }, { min: 0, max: 3 }] },
      { values: [1, 3] }, 'sendPlayerString', '1 3', [{ values: [1] }, { values: [1, 2] }, { values: [0, 4] }]],
    ['GAME_CHOOSE_CHOICE', { choice: { keyChoices: { green: 'Green' } } },
      { alternativeId: 'choice:0' }, 'sendPlayerString', 'green', []],
    ['GAME_CHOOSE_PILE', {}, { alternativeId: 'pile:1' }, 'sendPlayerBoolean', true, []],
    ['GAME_TARGET', { options: { 'UI.right.btn.text': 'Done' } },
      { alternativeId: 'done' }, 'sendPlayerBoolean', false, []],
    ['GAME_CHOOSE_ABILITY', { choices: { [target]: 'First ability' } },
      { alternativeId: `ability:${target}` }, 'sendPlayerUUID', target, []],
    ['GAME_SELECT', { message: 'Priority', gameView: { ...initial, priorityPlayerName: 'Alice' } },
      { alternativeId: 'pass' }, 'sendPlayerBoolean', false, []],
  ];
  for (const [index, [method, data, response, action, value, invalid]] of scenarios.entries()) {
    socket.event(method, index + 3, { gameView: initial, ...data });
    const { key } = await read(session);
    for (const answer of invalid) await assert.rejects(session.answerDecision({ key, ...answer }), /limites/);
    assert.equal(socket.answers.length, index);
    assert.deepEqual(await session.answerDecision({ key, ...response }), { accepted: true });
    assert.equal(socket.answers[index].action, action);
    assert.deepEqual(socket.answers[index].args, { gameId: 'game', value });
  }
});

test('usa a lista de combate do assento mesmo sem prioridade de magia', async t => {
  const { socket, session } = await playing(t);
  const events = [
    { step: 'DECLARE_ATTACKERS', name: 'attackers', key: 'possibleAttackers' },
    { step: 'DECLARE_BLOCKERS', name: 'blockers', key: 'possibleBlockers' },
  ];
  let messageId = 3;
  for (const { step, name, key } of events) {
    const gameView = {
      ...initial, step, priorityPlayerName: 'Bob', players: [
        { ...initial.players[0], battlefield: { [target]: { id: target, faceDown: true } } },
        initial.players[1],
      ],
    };
    const data = { gameView, message: `Select ${name}`, options: { [key]: [target] } };
    socket.event('GAME_SELECT', messageId++, { ...data, options: { [key]: ['PRIVATE'] } });
    assert.equal((await read(session)).mode, 'unknown');
    socket.event('GAME_SELECT', messageId++, data);
    const decision = await read(session);
    assert.equal(decision.combat, name);
    assert.deepEqual(decision.alternatives.map(option => option.id), [`object:${target}`, 'done']);
    await assert.rejects(session.answerDecision({ key: decision.key, alternativeId: 'pass' }), /não foi oferecida/);
    await session.answerDecision({ key: decision.key, alternativeId: `object:${target}` });
    socket.event('GAME_SELECT', messageId++, { ...data, options: { [key]: [] } });
    const done = await read(session);
    await session.answerDecision({ key: done.key, alternativeId: 'done' });
  }
  assert.deepEqual(socket.answers.map(({ action, args }) => [action, args.value]), [
    ['sendPlayerUUID', target], ['sendPlayerBoolean', false],
    ['sendPlayerUUID', target], ['sendPlayerBoolean', false],
  ]);
});
