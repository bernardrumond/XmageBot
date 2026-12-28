import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { createLunaController } from '../src/main/js/luna-controller.mjs';
import { MatchDecisionBudget } from '../src/main/js/match-decision-budget.mjs';
import { playing } from './local-session.mjs';

const aliceId = '00000000-0000-4000-8000-0000000000a1';
const bobId = '00000000-0000-4000-8000-0000000000b1';
const initial = { myPlayerId: aliceId, players: [
  { playerId: aliceId, name: 'Alice' }, { playerId: bobId, name: 'Bob' },
] };
const forestId = '00000000-0000-4000-8000-000000000001';
const secondForestId = '00000000-0000-4000-8000-000000000002';
const commanderId = '00000000-0000-4000-8000-000000000010';
const rivalSpellId = '00000000-0000-4000-8000-000000000020';
const instantId = '00000000-0000-4000-8000-000000000030';
const forest = { id: forestId, name: 'Forest', cardTypes: ['LAND'] };
const secondForest = { ...forest, id: secondForestId };
const commander = { id: commanderId, name: 'Terrian, World Tyrant', cardTypes: ['CREATURE'] };

function priorityView(playableIds, state = {}) {
  return {
    ...initial, turn: 9, phase: 'PRECOMBAT_MAIN', step: 'PRECOMBAT_MAIN',
    activePlayerId: initial.myPlayerId, priorityPlayerName: 'Alice', special: false,
    canPlayObjects: { objects: Object.fromEntries(playableIds.map(id => [id, {}])) },
    ...state,
  };
}

function completed(alternativeId) {
  return {
    status: 200,
    json: async () => ({ status: 'completed', output: [{
      type: 'message', role: 'assistant',
      content: [{ type: 'output_text', text: JSON.stringify({ alternativeId }) }],
    }] }),
  };
}

function unavailable() {
  return {
    status: 503, headers: new Headers({ 'Retry-After': '0' }),
    json: async () => ({ error: { code: 'unavailable' } }),
  };
}

function replay(socket, packet) {
  socket.receive(packet);
  socket.receive({ ...packet, seq: undefined });
  socket.receive({ ...packet, seq: packet.seq + 100 });
}

async function setup(t, responses, options = {}) {
  const { socket, session } = await playing(t, initial);
  const budget = new MatchDecisionBudget({ gameId: session.gameId, limitUsd: '1' });
  const requests = [];
  const warnings = [];
  const bot = createLunaController(session, {
    ...options, budget, maxOutputTokens: 256, notify: message => warnings.push(message),
    transport(body, { signal }) {
      const request = JSON.parse(body.input[0].content[0].text);
      const questionId = request.decision.key.questionId;
      const attempt = requests.filter(({ decision }) => decision.key.questionId === questionId).length;
      requests.push(request);
      const respond = responses.get(questionId)?.[attempt];
      assert.ok(respond, `Consulta inesperada para a pergunta ${questionId}, tentativa ${attempt + 1}.`);
      return respond(signal);
    },
  });
  return { socket, session, budget, bot, requests, warnings };
}

test('reproduz o roteiro de Commander até o resultado com duplicatas e transporte exclusivamente em memória', { timeout: 5_000 }, async t => {
  const late = Promise.withResolvers();
  const started = Promise.withResolvers();
  const responses = new Map([
    [3, [() => completed(`target:${aliceId}`)]],
    [4, [() => completed('unoffered-choice')]],
    [6, [unavailable, () => completed(`object:${instantId}`)]],
    [7, [() => completed(`object:${commanderId}`)]],
    [8, [() => completed(`object:${forestId}`)]],
    [9, [signal => { started.resolve(signal); return late.promise; }]],
    [10, [unavailable, unavailable]],
  ]);
  const { socket, session, budget, bot, requests, warnings } = await setup(t, responses, {
    failurePolicy: 'local', timeoutMs: 250,
  });
  const actions = () => socket.answers.map(({ action, args }) => [action, args.value]);
  const attempts = () => requests.map(({ decision }) => decision.key.questionId);
  const accepted = { accepted: true };

  function prompt(method, questionId, data) {
    const packet = socket.event(method, questionId, { gameView: initial, ...data });
    replay(socket, packet);
    assert.equal(session.pendingPrompt.messageId, questionId);
    return packet;
  }

  async function acceptPrompt(packet, expectedAction) {
    const previous = socket.answers.length;
    socket.answerResult = request => {
      replay(socket, packet);
      socket.result(request, true);
      socket.result(request, true);
    };
    try {
      assert.deepEqual(await bot.step(), accepted);
    } finally {
      socket.answerResult = undefined;
    }
    replay(socket, packet);
    assert.equal(session.pendingPrompt, undefined);
    assert.equal(socket.answers.length, previous + 1);
    assert.deepEqual(actions().at(-1), expectedAction);
  }

  async function recoverManually(packet, code, alternativeId, expectedAction) {
    const previous = socket.answers.length;
    const paused = await bot.step();
    assert.equal(paused.code, code);
    assert.equal(paused.decision.key.questionId, packet.messageId);
    assert.equal(socket.answers.length, previous);
    const attemptsBeforeReplay = requests.length;
    replay(socket, packet);
    for (let repeat = 0; repeat < 3; repeat++) assert.deepEqual(await bot.step(), paused);
    assert.equal(requests.length, attemptsBeforeReplay);
    assert.equal(socket.answers.length, previous);
    assert.deepEqual(await bot.answerManual({ key: paused.decision.key, alternativeId }), accepted);
    replay(socket, packet);
    assert.equal(session.pendingPrompt, undefined);
    assert.equal(socket.answers.length, previous + 1);
    assert.deepEqual(actions().at(-1), expectedAction);
  }

  const startingPlayer = prompt('GAME_TARGET', 3, {
    message: 'Select a starting player', targets: [aliceId, bobId], flag: true,
    gameView: { ...initial, turn: 0 },
  });
  await acceptPrompt(startingPlayer, ['sendPlayerUUID', aliceId]);
  const mulligan = prompt('GAME_ASK', 4, {
    message: 'Mulligan <font color=#ffff00>down to 6 cards</font>?',
  });
  replay(socket, startingPlayer);
  await recoverManually(mulligan, 'invalid_choice', 'no', ['sendPlayerBoolean', false]);

  const rivalSpell = { id: rivalSpellId, name: 'Rival spell' };
  const instant = { id: instantId, name: 'Counterspell' };
  const stackState = { stack: { [rivalSpellId]: rivalSpell }, myHand: { [instantId]: instant } };
  await acceptPrompt(prompt('GAME_SELECT', 5, {
    message: 'Play instants and activated abilities', gameView: priorityView([], stackState),
  }), ['sendPlayerBoolean', false]);
  assert.deepEqual(attempts(), [3, 4]);
  await acceptPrompt(prompt('GAME_SELECT', 6, {
    message: 'Play instants and activated abilities', gameView: priorityView([instantId], stackState),
  }), ['sendPlayerUUID', instantId]);
  assert.deepEqual(requests[2].decision.alternatives.map(({ id }) => id), [`object:${instantId}`, 'pass']);
  assert.equal(requests[2].context.state.stack[0].id, rivalSpellId);
  assert.deepEqual(requests[2], requests[3]);
  assert.deepEqual(requests[2].context.history.map(({ questionId, answer }) => [questionId, answer.ref ?? answer.value]),
    [[3, aliceId], [4, false], [5, false]]);

  await acceptPrompt(prompt('GAME_SELECT', 7, {
    message: 'Play spells and abilities',
    gameView: priorityView([commanderId], { players: [
      { ...initial.players[0], commandList: [commander] }, initial.players[1],
    ] }),
  }), ['sendPlayerUUID', commanderId]);
  const payMana = prompt('GAME_PLAY_MANA', 8, {
    message: `Pay {2}{G}{G}{G}<div style='font-size:11pt'><font color='#90EE90' object_id='${commanderId}'>Terrian, World Tyrant</font> [000]</div>`,
    gameView: priorityView([forestId, secondForestId], { players: [
      { ...initial.players[0], battlefield: { [forestId]: forest, [secondForestId]: secondForest } },
      initial.players[1],
    ] }),
  });
  await acceptPrompt(payMana, ['sendPlayerUUID', forestId]);

  const timedPriority = prompt('GAME_SELECT', 9, {
    message: 'Play spells and abilities',
    gameView: priorityView([forestId], { myHand: { [forestId]: forest } }),
  });
  const pending = bot.step();
  const signal = await started.promise;
  replay(socket, payMana);
  replay(socket, timedPriority);
  await assert.rejects(bot.step(), /Decisão em andamento/);
  assert.equal(socket.answers.length, 6);
  assert.deepEqual(await pending, accepted);
  assert.equal(signal.aborted, true);
  assert.deepEqual(actions().at(-1), ['sendPlayerBoolean', false]);
  assert.equal(socket.answers.length, 7);
  replay(socket, timedPriority);
  assert.equal(session.pendingPrompt, undefined);

  const attackers = prompt('GAME_SELECT', 10, {
    message: 'Select attackers', options: { possibleAttackers: [commanderId] },
    gameView: { ...initial, turn: 10, phase: 'COMBAT', step: 'DECLARE_ATTACKERS', players: [
      { ...initial.players[0], battlefield: { [commanderId]: commander } }, initial.players[1],
    ] },
  });
  late.resolve(completed(`object:${forestId}`));
  await nextTurn();
  assert.equal(session.pendingPrompt.messageId, 10);
  assert.equal(socket.answers.length, 7);
  await recoverManually(attackers, 'unavailable', 'done', ['sendPlayerBoolean', false]);

  await acceptPrompt(prompt('GAME_TARGET', 11, {
    message: 'Select a card to discard', flag: true, targets: [secondForestId],
    gameView: { ...initial, turn: 10, phase: 'END', step: 'CLEANUP', myHand: { [secondForestId]: secondForest } },
  }), ['sendPlayerUUID', secondForestId]);
  const end = socket.event('END_GAME_INFO', 12, { won: true, wins: 1, loses: 0 });
  replay(socket, end);
  replay(socket, attackers);
  assert.deepEqual(await session.waitForResult(), { won: true, wins: 1, losses: 0 });
  assert.equal(session.seatView, undefined);
  assert.equal(session.pendingPrompt, undefined);
  await assert.rejects(bot.step(), /partida terminou/);
  assert.equal(socket.answers.length, 9);
  assert.equal(socket.sent.some(({ action }) => action === 'quitMatch'), false);
  assert.deepEqual(attempts(), [3, 4, 6, 6, 7, 9, 10, 10]);
  assert.equal(budget.snapshot().attempts, 8);
  assert.equal(budget.snapshot().reservedUsd, '0');
  assert.equal(warnings.length, 3);
});

test('descarta uma decisão antiga que chega depois do resultado da partida', async t => {
  const late = Promise.withResolvers();
  const started = Promise.withResolvers();
  const { socket, session, bot, requests, budget } = await setup(t, new Map([
    [3, [() => { started.resolve(); return late.promise; }]],
  ]));
  const mulligan = socket.event('GAME_ASK', 3, { gameView: initial, message: 'Mulligan?' });
  const pending = bot.step();
  await started.promise;
  replay(socket, mulligan);
  socket.event('END_GAME_INFO', 4, { won: false, wins: 0, loses: 1 });
  late.resolve(completed('no'));
  assert.equal((await pending).code, 'stale');
  assert.deepEqual(await session.waitForResult(), { won: false, wins: 0, losses: 1 });
  assert.equal(session.pendingPrompt, undefined);
  assert.equal(socket.answers.length, 0);
  assert.equal(requests.length, 1);
  assert.equal(budget.snapshot().attempts, 1);
  assert.equal(budget.snapshot().reservedUsd, '0');
});
