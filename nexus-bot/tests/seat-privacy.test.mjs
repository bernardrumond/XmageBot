import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { buildDecisionContext } from '../src/main/js/decision-context.mjs';
import { MatchDecisionBudget } from '../src/main/js/match-decision-budget.mjs';
import { NexusSession } from '../src/main/js/nexus-session.mjs';
import { OpenAIDecisionClient } from '../src/main/js/openai-decision-client.mjs';

const privateMarkers = {
  hand: 'SENTINEL-opponent-hand', library: 'SENTINEL-library-order',
  face: 'SENTINEL-face-down', look: 'SENTINEL-private-look',
};
const reveal = 'SENTINEL-expiring-reveal';
const searchName = 'SENTINEL-authorized-search-choice';
const faceDownId = '00000000-0000-4000-8000-000000000001';
const searchId = '00000000-0000-4000-8000-000000000002';
const success = 'Fronteiras do assento verificadas.';

function excludes(serialized, markers, channel) {
  for (const [group, marker] of Object.entries(markers)) {
    assert.ok(!serialized.includes(marker), `Vazamento em ${channel} (${group}).`);
  }
}

class LocalSocket extends EventTarget {
  readyState = WebSocket.OPEN;
  sent = [];

  receive(packet) {
    this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(packet) }));
  }

  send(encoded) {
    this.sent.push(encoded);
    const { action, requestId } = JSON.parse(encoded);
    const results = {
      connect: { attached: false }, validateDeck: { ready: true, missing: [], mismatches: [] },
      validateDeckFormat: { ready: true, supported: true, valid: true, errors: [] },
    };
    queueMicrotask(() => this.receive({ type: 'result', action, requestId, ok: true, data: results[action] }));
  }

  close() {
    this.readyState = WebSocket.CLOSED;
    this.dispatchEvent(new Event('close'));
  }
}

function gameView() {
  const { hand, library, face, look } = privateMarkers;
  const opponentHand = { [hand]: { id: hand, name: hand } };
  const libraryOrder = [{ id: library, name: library }];
  const faceDown = {
    id: faceDownId, faceDown: true, tapped: true, name: face, parentId: face,
    cardTypes: [face], rules: [face], original: { name: face },
    mutateView: { cards: { [face]: { id: face, name: face } } },
  };
  const hiddenExile = { id: 'public-exile', hideInfo: true, name: face, expansionSetCode: face };
  return {
    myPlayerId: 'a', turn: 2, phase: 'PRECOMBAT_MAIN', step: 'PRECOMBAT_MAIN', activePlayerId: 'a',
    myHand: { own: { id: 'own', name: 'Forest' } },
    opponentHands: { Bob: opponentHand }, watchedHands: { Bob: opponentHand }, library: libraryOrder,
    lookedAt: [{ name: look, cards: { [look]: { id: look, name: look } } }],
    exiles: [{ id: 'public-group', cards: { 'public-exile': hiddenExile } }],
    players: [
      { playerId: 'a', name: 'Alice', life: 40, handCount: 1, libraryCount: 91, library: libraryOrder },
      { playerId: 'b', name: 'Bob', life: 39, handCount: 5, hand: opponentHand, libraryCount: 90,
        library: libraryOrder, topCard: libraryOrder[0], manaPool: { green: { libraryOrder } },
        battlefield: { [faceDownId]: faceDown, permanent: {
          id: 'permanent', name: 'Island', targets: [{ hidden: face }],
        } },
        exile: { 'public-exile': hiddenExile } },
    ],
  };
}

async function exercise() {
  const socket = new LocalSocket();
  const session = new NexusSession('Alice', { openSocket: () => socket });
  const deck = { cards: [{ amount: 99, cardName: 'Forest' }], commanders: [{ amount: 1, cardName: 'Commander' }] };
  const offWire = (seq, method, data) => socket.receive({
    type: 'event', method, seq, messageId: seq, objectId: 'game', data,
  });
  const modelRequests = [];
  function serialize(value) {
    const body = JSON.stringify(value);
    excludes(body, privateMarkers, 'contexto serializado');
    modelRequests.push(body);
    return body;
  }

  await session.connect();
  try {
    await session.seat('table', 'synthetic-room', deck);
    offWire(1, 'START_GAME');
    await session.joinGame();
    offWire(2, 'GAME_INIT', {
      ...gameView(), myPlayerId: 'b', myHand: { foreign: { id: 'foreign', name: privateMarkers.hand } },
    });
    assert.equal(session.seatView, undefined, 'A conexão não adota a mão de um assento com outro nome.');

    const visible = gameView();
    offWire(3, 'GAME_INIT', { gameView: visible });
    const initial = await session.waitForInitialView();
    assert.equal(initial.myHand[0].name, 'Forest');
    assert.equal(initial.players[1].handCount, 5);
    assert.deepEqual(initial.players.map(player => player.libraryCount), [91, 90]);
    assert.deepEqual(initial.players[1].battlefield[0], {
      id: faceDownId, faceDown: true, tapped: true, counters: [],
    });
    assert.deepEqual(initial.exiles[0].cards[0], { id: 'public-exile', faceDown: true, counters: [] });
    serialize(initial);

    const revealingView = { ...visible, revealed: [{ cards: { shown: { id: 'shown', name: reveal } } }] };
    const oldPrompt = { gameView: revealingView, message: `Escolha ${reveal}`, targets: ['shown'] };
    offWire(4, 'GAME_TARGET', oldPrompt);
    assert.ok(serialize(session.seatView).includes(reveal), 'Revelação pública disponível no quadro atual.');

    offWire(5, 'GAME_UPDATE', visible);
    offWire(4, 'GAME_TARGET', oldPrompt);
    const afterReveal = await session.waitForInitialView();
    assert.deepEqual(afterReveal.revealed, []);
    assert.equal(afterReveal.revision, 3);
    serialize(afterReveal);

    offWire(6, 'GAME_TARGET', {
      gameView: { ...visible, canPlayObjects: { objects: {
        own: { secret: privateMarkers.library }, [privateMarkers.library]: {},
      } } },
      targets: [faceDownId], message: 'Selecione um alvo',
      cardsView1: { [faceDownId]: { id: faceDownId, name: privateMarkers.face, faceDown: true } },
      options: { notes: { hidden: privateMarkers.look } }, internal: oldPrompt,
    });
    const prompt = await session.waitForPrompt(() => true);
    assert.equal(prompt.messageId, 6, 'Pergunta expirada descartada ao mudar de revisão.');
    assert.deepEqual(prompt.data.targets, [faceDownId]);
    assert.deepEqual(prompt.data.gameView.canPlayObjects.objects, { own: {} });
    serialize({ state: session.seatView, prompt });
    const { decision, context } = buildDecisionContext(prompt, { currentView: session.seatView });
    assert.deepEqual(decision.alternatives.map(({ id }) => id), [`target:${faceDownId}`]);
    assert.deepEqual(context.state.players[1].battlefield[0], initial.players[1].battlefield[0]);
    const client = new OpenAIDecisionClient({
      model: 'gpt-6-luna', maxOutputTokens: 256,
      budget: new MatchDecisionBudget({ gameId: decision.key.gameId, limitUsd: '1' }),
      transport: async body => {
        const [input] = body.input;
        assert.equal(input.role, 'user');
        assert.deepEqual(JSON.parse(input.content[0].text), { decision, context });
        serialize(body);
        return { status: 200, json: async () => ({
          status: 'completed', output: [{ type: 'message', role: 'assistant', content: [
            { type: 'output_text', text: JSON.stringify({ alternativeId: `target:${faceDownId}` }) },
          ] }],
        }) };
      },
    });
    const { answer } = await client.decide({ decision, context });
    assert.equal(modelRequests.filter(body => body.includes(reveal)).length, 1);
    assert.deepEqual(await session.answerDecision(answer), { accepted: true });

    offWire(7, 'GAME_TARGET', {
      gameView: visible, message: 'Select a card', targets: [searchId, faceDownId],
      cardsView1: {
        [searchId]: { id: searchId, name: searchName, rules: [privateMarkers.library] },
        [faceDownId]: { id: faceDownId, name: privateMarkers.face, hideInfo: true },
        unoffered: { id: 'unoffered', name: privateMarkers.look },
      },
    });
    const search = await session.waitForPrompt();
    assert.deepEqual(search.data.offeredCardNames, { [searchId]: searchName });
    assert.deepEqual(search.data.targets, [faceDownId, searchId]);
    excludes(JSON.stringify(search), privateMarkers, 'pergunta de busca do assento');
    const searchContext = buildDecisionContext(search, { currentView: session.seatView });
    excludes(serialize(searchContext), { searchName }, 'contexto externo de busca');
    excludes(JSON.stringify(session.seatView), { searchName }, 'estado do assento');
    await session.answerDecision({ key: searchContext.decision.key, alternativeId: `target:${searchId}` });
    assert.equal(session.pendingPrompt, undefined);

    offWire(8, 'END_GAME_INFO', { won: true, wins: 1, loses: 0 });
    assert.equal(session.seatView, undefined);
    assert.equal((await session.waitForResult()).won, true);
  } finally {
    await session.close();
  }
  excludes(socket.sent.join('\n'), { ...privateMarkers, reveal, searchName }, 'mensagens da ponte');
}

if (process.argv.includes('--privacy-scenario')) {
  await exercise();
  console.log(success);
} else {
  test('protege o contexto, as respostas e os registros do assento com dados sentinela', () => {
    const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--privacy-scenario'], {
      encoding: 'utf8', timeout: 10_000,
    });
    excludes(`${child.stdout}\n${child.stderr}`, { ...privateMarkers, reveal, searchName }, 'stdout/stderr');
    assert.equal(child.status, 0, child.stderr);
    assert.equal(child.stdout.trim(), success);
    assert.equal(child.stderr, '');
  });
}
