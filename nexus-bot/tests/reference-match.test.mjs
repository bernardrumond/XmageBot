import assert from 'node:assert/strict';
import test from 'node:test';
import { DecisionController } from '../src/main/js/decision-controller.mjs';
import { NexusSession } from '../src/main/js/nexus-session.mjs';
import { createDeterministicStrategy, createStats } from './reference-bot.mjs';

const deck = { cards: [{ amount: 99, cardName: 'Forest' }], commanders: [{ amount: 1, cardName: 'Commander' }] };

class LocalSocket extends EventTarget {
  readyState = WebSocket.OPEN;
  sent = [];
  get answers() { return this.sent.filter(({ action }) => action.startsWith('sendPlayer')); }
  receive(packet) { this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(packet) })); }
  event(method, messageId, data, seq = messageId) {
    this.receive({ type: 'event', method, seq, messageId, objectId: 'game', data });
  }
  send(encoded) {
    const request = JSON.parse(encoded);
    this.sent.push(request);
    const data = {
      connect: { attached: false },
      validateDeck: { ready: true, missing: [], mismatches: [] },
      validateDeckFormat: { ready: true, supported: true, valid: true, errors: [] },
    };
    queueMicrotask(() => {
      this.receive({ type: 'result', action: request.action, requestId: request.requestId, ok: true, data: data[request.action] });
    });
  }
  close() {
    this.readyState = WebSocket.CLOSED;
    this.dispatchEvent(new Event('close'));
  }
}

const ids = {
  forest1: '00000000-0000-4000-8000-000000000001',
  forest2: '00000000-0000-4000-8000-000000000002',
  forest3: '00000000-0000-4000-8000-000000000003',
  forest4: '00000000-0000-4000-8000-000000000004',
  forest5: '00000000-0000-4000-8000-000000000005',
  terrian: '00000000-0000-4000-8000-000000000010',
  grizzly: '00000000-0000-4000-8000-000000000011',
  baloth: '00000000-0000-4000-8000-000000000012',
  rivalCreature: '00000000-0000-4000-8000-000000000020',
  rivalSmall: '00000000-0000-4000-8000-000000000021',
  playerA: '00000000-0000-4000-8000-0000000000a1',
  playerB: '00000000-0000-4000-8000-0000000000b1',
};

const card = (id, name, cardTypes, extra = {}) => ({
  id, name, cardTypes, faceDown: false, counters: [], rules: [], ...extra,
});
const land = (id, tapped = false) => card(id, 'Forest', ['LAND'], { tapped });
const creature = (id, name, manaValue, power, toughness, extra = {}) =>
  card(id, name, ['CREATURE'], { manaValue, power: String(power), toughness: String(toughness), tapped: false, ...extra });

function view({
  turn = 1,
  phase = 'PRECOMBAT_MAIN',
  step = 'PRECOMBAT_MAIN',
  activePlayerId = ids.playerA,
  priorityPlayerId = ids.playerA,
  myHand = [],
  battlefieldA = [],
  battlefieldB = [],
  commandA = [],
  lifeA = 40,
  lifeB = 40,
  combat = [],
  canPlayObjects,
} = {}) {
  const result = {
    myPlayerId: ids.playerA,
    turn,
    phase,
    step,
    activePlayerId,
    priorityPlayerName: priorityPlayerId === ids.playerA ? 'Alice' : 'Bob',
    myHand: Object.fromEntries(myHand.map(item => [item.id, item])),
    stack: {},
    exiles: [],
    revealed: [],
    combat,
    players: [
      {
        playerId: ids.playerA, name: 'Alice', life: lifeA, hasPriority: priorityPlayerId === ids.playerA,
        handCount: myHand.length, libraryCount: 80, counters: [], manaPool: {},
        battlefield: Object.fromEntries(battlefieldA.map(item => [item.id, item])),
        graveyard: {}, exile: {},
        commandList: commandA,
      },
      {
        playerId: ids.playerB, name: 'Bob', life: lifeB, hasPriority: priorityPlayerId === ids.playerB,
        handCount: 7, libraryCount: 80, counters: [], manaPool: {},
        battlefield: Object.fromEntries(battlefieldB.map(item => [item.id, item])),
        graveyard: {}, exile: {}, commandList: [],
      },
    ],
  };
  if (canPlayObjects) {
    result.canPlayObjects = { objects: Object.fromEntries(canPlayObjects.map(id => [id, {}])) };
  }
  return result;
}

async function setup(t, mode = 'standard') {
  const socket = new LocalSocket();
  const session = new NexusSession('Alice', { openSocket: () => socket, waitMs: 250 });
  t.after(() => session.close());
  await session.connect();
  await session.seat('table', 'synthetic-room', deck);
  socket.event('START_GAME', 1);
  await session.joinGame();
  socket.event('GAME_INIT', 2, {
    myPlayerId: ids.playerA,
    players: [
      { playerId: ids.playerA, name: 'Alice' },
      { playerId: ids.playerB, name: 'Bob' },
    ],
  });
  const warnings = [];
  const stats = createStats();
  const controller = new DecisionController(
    session,
    createDeterministicStrategy({ mode, stats }),
    text => warnings.push(text),
  );
  return { socket, session, controller, stats, warnings };
}

test('reproduz preparação, prioridade, conjuração, mana, descarte na limpeza e encerramento', async t => {
  const { socket, session, controller, stats, warnings } = await setup(t, 'standard');
  const terrian = creature(ids.terrian, 'Terrian, World Tyrant', 5, 9, 7, { mageObjectType: 'COMMANDER' });
  const lands = [land(ids.forest1), land(ids.forest2), land(ids.forest3), land(ids.forest4), land(ids.forest5)];
  const grizzly = creature(ids.grizzly, 'Grizzly Bears', 2, 2, 2);

  // 1. Starting player (real XMage prompt captured in T20).
  socket.event('GAME_TARGET', 3, {
    message: 'Select a starting player',
    targets: [ids.playerA, ids.playerB],
    flag: true,
    gameView: view({ turn: 0, phase: undefined, step: undefined }),
  });
  assert.deepEqual(await controller.step(), { accepted: true });
  assert.deepEqual(socket.answers.at(-1).args.value, ids.playerA);

  // 2. London mulligan prompt (real HTML-formatted XMage message).
  socket.event('GAME_ASK', 4, {
    message: 'Mulligan <font color=#ffff00>down to 6 cards</font>?',
    gameView: view({ turn: 0, phase: undefined, step: undefined, myHand: [grizzly] }),
  });
  assert.deepEqual(await controller.step(), { accepted: true });
  assert.equal(socket.answers.at(-1).args.value, false);

  // 3. Priority with land drop and affordable creature: plays land first.
  socket.event('GAME_SELECT', 5, {
    message: 'Play spells and abilities',
    gameView: view({
      turn: 1,
      myHand: [lands[0], grizzly],
      commandA: [terrian],
      canPlayObjects: [ids.forest1, ids.grizzly],
    }),
  });
  assert.deepEqual(await controller.step(), { accepted: true });
  assert.equal(socket.answers.at(-1).args.value, ids.forest1);

  // 4. Priority with 5 untapped lands: casts commander before smaller creature.
  socket.event('GAME_SELECT', 6, {
    message: 'Play spells and abilities',
    gameView: view({
      turn: 9,
      myHand: [grizzly],
      battlefieldA: lands,
      commandA: [terrian],
      canPlayObjects: [ids.terrian, ids.grizzly],
    }),
  });
  assert.deepEqual(await controller.step(), { accepted: true });
  assert.equal(socket.answers.at(-1).args.value, ids.terrian);

  // 5. Mana payment prompt with exact XMage HTML structure.
  socket.event('GAME_PLAY_MANA', 7, {
    message: `Pay {2}{G}{G}{G}<div style='font-size:11pt'><font color='#90EE90' object_id='${ids.terrian}'>Terrian, World Tyrant</font> [000]</div>`,
    gameView: view({
      turn: 9,
      battlefieldA: lands,
      canPlayObjects: lands.map(item => item.id),
    }),
  });
  assert.deepEqual(await controller.step(), { accepted: true });
  assert.equal(socket.answers.at(-1).args.value, ids.forest1);

  // 6. Cleanup discard prompt captured live in dano-comandante (END/CLEANUP).
  socket.event('GAME_TARGET', 8, {
    message: 'Select a card to discard',
    targets: [ids.grizzly, ids.forest2],
    flag: true,
    gameView: view({
      turn: 9,
      phase: 'END',
      step: 'CLEANUP',
      myHand: [grizzly, lands[1]],
    }),
  });
  assert.deepEqual(await controller.step(), { accepted: true });
  assert.equal(socket.answers.at(-1).args.value, ids.forest2);

  // 7. Natural end of game clears seatView and stores server result.
  socket.event('END_GAME_INFO', 9, { won: true, wins: 1, loses: 0 });
  assert.deepEqual(await session.waitForResult(), { won: true, wins: 1, losses: 0 });
  assert.equal(session.seatView, undefined);
  assert.equal(warnings.length, 0);
  assert.equal(stats.landsPlayed, 1);
  assert.equal(stats.spellsCast, 1);
  assert.equal(stats.manaActivations, 1);
  assert.equal(stats.discards, 1);
});

test('modo passive passa prioridade mesmo com terreno e criatura conjurável, mas descarta na limpeza', async t => {
  const { socket, controller, stats, warnings } = await setup(t, 'passive');
  const grizzly = creature(ids.grizzly, 'Grizzly Bears', 2, 2, 2);
  const forest = land(ids.forest1);

  socket.event('GAME_SELECT', 3, {
    message: 'Play spells and abilities',
    gameView: view({
      turn: 3,
      myHand: [forest, grizzly],
      battlefieldA: [land(ids.forest2), land(ids.forest3)],
      canPlayObjects: [ids.forest1, ids.grizzly],
    }),
  });
  assert.deepEqual(await controller.step(), { accepted: true });
  assert.equal(socket.answers.at(-1).action, 'sendPlayerBoolean');
  assert.equal(socket.answers.at(-1).args.value, false);

  socket.event('GAME_TARGET', 4, {
    message: 'Select a card to discard',
    targets: [ids.grizzly, ids.forest1],
    flag: true,
    gameView: view({ turn: 3, phase: 'END', step: 'CLEANUP', myHand: [grizzly, forest] }),
  });
  assert.deepEqual(await controller.step(), { accepted: true });
  assert.equal(socket.answers.at(-1).args.value, ids.forest1);
  assert.equal(stats.landsPlayed, 0);
  assert.equal(stats.spellsCast, 0);
  assert.equal(stats.discards, 1);
  assert.equal(warnings.length, 0);
});

test('modo commander-focus ataca apenas com o comandante e respeita substituição de zona de comando', async t => {
  const { socket, controller, warnings } = await setup(t, 'commander-focus');
  const terrian = creature(ids.terrian, 'Terrian, World Tyrant', 5, 9, 7, { mageObjectType: 'COMMANDER' });
  const baloth = creature(ids.baloth, 'Rumbling Baloth', 4, 4, 4);

  socket.event('GAME_SELECT', 3, {
    message: 'Select attackers',
    options: { possibleAttackers: [ids.baloth, ids.terrian] },
    gameView: view({ turn: 11, phase: 'COMBAT', step: 'DECLARE_ATTACKERS', battlefieldA: [baloth, terrian] }),
  });
  assert.deepEqual(await controller.step(), { accepted: true });
  assert.equal(socket.answers.at(-1).args.value, ids.terrian);

  socket.event('GAME_TARGET', 4, {
    message: 'Select a defending player or planeswalker',
    targets: [ids.playerB],
    flag: true,
    gameView: view({ turn: 11, phase: 'COMBAT', step: 'DECLARE_ATTACKERS', battlefieldA: [baloth, terrian] }),
  });
  assert.deepEqual(await controller.step(), { accepted: true });
  assert.equal(socket.answers.at(-1).args.value, ids.playerB);

  socket.event('GAME_ASK', 5, {
    message: 'Move Terrian, World Tyrant to the command zone?',
    gameView: view({ turn: 12, phase: 'PRECOMBAT_MAIN', step: 'PRECOMBAT_MAIN' }),
  });
  assert.deepEqual(await controller.step(), { accepted: true });
  assert.equal(socket.answers.at(-1).args.value, true);
  assert.equal(warnings.length, 0);
});

test('distribui dano de combate dentro dos limites e pausa em pergunta desconhecida sem adivinhar', async t => {
  const { socket, controller, stats, warnings } = await setup(t, 'standard');

  socket.event('GAME_GET_MULTI_AMOUNT', 3, {
    message: 'Assign combat damage',
    min: 7,
    max: 7,
    messages: [
      { message: 'Blocker 1', min: 0, max: 7 },
      { message: 'Blocker 2', min: 0, max: 7 },
    ],
    gameView: view({ turn: 13, phase: 'COMBAT', step: 'COMBAT_DAMAGE' }),
  });
  assert.deepEqual(await controller.step(), { accepted: true });
  assert.equal(socket.answers.at(-1).action, 'sendPlayerString');
  assert.equal(socket.answers.at(-1).args.value, '7 0');
  assert.equal(stats.allocations, 1);

  const sentBefore = socket.answers.length;
  socket.event('GAME_PLAY_XMANA', 4, {
    message: 'Choose X',
    gameView: view({ turn: 14, phase: 'PRECOMBAT_MAIN', step: 'PRECOMBAT_MAIN' }),
  });
  const paused = await controller.step();
  assert.equal(paused.paused, true);
  assert.equal(socket.answers.length, sentBefore);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /Auxiliar pausado/);
});

test('bloqueia favoravelmente no modo standard e recusa bloqueios no modo no-block', async t => {
  const standard = await setup(t, 'standard');
  const attacker = creature(ids.rivalCreature, 'Rumbling Baloth', 4, 4, 4);
  const blocker = creature(ids.baloth, 'Leatherback Baloth', 3, 4, 5);

  standard.socket.event('GAME_SELECT', 3, {
    message: 'Select blockers',
    options: { possibleBlockers: [ids.baloth] },
    gameView: view({
      turn: 10,
      phase: 'COMBAT',
      step: 'DECLARE_BLOCKERS',
      activePlayerId: ids.playerB,
      battlefieldA: [blocker],
      battlefieldB: [attacker],
      combat: [{ defenderId: ids.playerA, isBlocked: false, attackers: { [ids.rivalCreature]: { id: ids.rivalCreature } }, blockers: {} }],
    }),
  });
  assert.deepEqual(await standard.controller.step(), { accepted: true });
  assert.equal(standard.socket.answers.at(-1).args.value, ids.baloth);

  standard.socket.event('GAME_TARGET', 4, {
    message: 'Select attacker to block',
    targets: [ids.rivalCreature],
    flag: false,
    gameView: view({
      turn: 10,
      phase: 'COMBAT',
      step: 'DECLARE_BLOCKERS',
      activePlayerId: ids.playerB,
      battlefieldA: [blocker],
      battlefieldB: [attacker],
    }),
  });
  assert.deepEqual(await standard.controller.step(), { accepted: true });
  assert.equal(standard.socket.answers.at(-1).args.value, ids.rivalCreature);

  const noBlock = await setup(t, 'no-block');
  noBlock.socket.event('GAME_SELECT', 3, {
    message: 'Select blockers',
    options: { possibleBlockers: [ids.baloth] },
    gameView: view({
      turn: 10,
      phase: 'COMBAT',
      step: 'DECLARE_BLOCKERS',
      activePlayerId: ids.playerB,
      battlefieldA: [blocker],
      battlefieldB: [attacker],
      combat: [{ defenderId: ids.playerA, isBlocked: false, attackers: { [ids.rivalCreature]: { id: ids.rivalCreature } }, blockers: {} }],
    }),
  });
  assert.deepEqual(await noBlock.controller.step(), { accepted: true });
  assert.equal(noBlock.socket.answers.at(-1).action, 'sendPlayerBoolean');
  assert.equal(noBlock.socket.answers.at(-1).args.value, false);
});
