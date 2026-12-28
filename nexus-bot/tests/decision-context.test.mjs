import assert from 'node:assert/strict';
import test from 'node:test';
import { buildDecisionContext, DecisionHistory } from '../src/main/js/decision-context.mjs';
import { seatPrompt } from '../src/main/js/seat-prompt.mjs';
import { SeatView } from '../src/main/js/seat-view.mjs';

function gameView() {
  return {
    myPlayerId: 'me', turn: 5, step: 'PRECOMBAT_MAIN', activePlayerId: 'me',
    myHand: {
      creature: { id: 'creature', name: 'Mana Creature', cardTypes: ['CREATURE'], manaCostLeftStr: ['{G}'],
        rules: ['<b>Vigilance</b>', '{T}: Add {G}.'], cardNumber: 'unused-art' },
    },
    stack: { spell: { id: 'spell', name: 'Spell', rules: ['Choose an object.'], targets: ['target'] } },
    exiles: [{ id: 'group', cards: { distant: { id: 'distant', name: 'Unrelated exile' } } }],
    players: [
      { name: 'Alice', playerId: 'me', life: 37, handCount: 1, libraryCount: 88, hasPriority: true,
        battlefield: { forest: { id: 'forest', name: 'Forest', tapped: false, rules: ['{T}: Add {G}.'] },
          otherForest: { id: 'otherForest', name: 'Forest', tapped: true, rules: ['{T}: Add {G}.'] } },
        graveyard: { unrelated: { id: 'unrelated', name: 'Unrelated graveyard' },
          target: { id: 'target', name: 'Public Target', rules: ['Public &amp; visible.'] } },
      },
      { name: 'Bob', playerId: 'them', life: 25, handCount: 3, libraryCount: 91,
        hand: { hidden: { id: 'hidden', name: 'Private hand card' } },
        library: { hidden: { id: 'hidden', name: 'Private library card' } },
        battlefield: { down: { id: 'down', name: 'Private face-down card', rules: ['Private rules'], faceDown: true } },
      },
    ],
  };
}

function makePrompt(seat, seq, method, view, fields = {}) {
  const event = { type: 'event', objectId: seat.snapshot?.gameId ?? 'game', messageId: seq, seq, method,
    data: { gameView: view, ...fields } };
  assert.equal(seat.update(event), true);
  const { revealed, ...snapshot } = seat.snapshot;
  const projected = seatPrompt(event, snapshot);
  projected.data.gameView = { ...snapshot, canPlayObjects: projected.canPlayObjects };
  return projected;
}

test('seleciona estado e texto úteis sem duplicar texto ou enviar zonas irrelevantes', () => {
  const seat = new SeatView('game', 'Alice');
  const raw = gameView();
  const prompt = makePrompt(seat, 1, 'GAME_TARGET', raw, {
    message: 'Choose a <b>target</b>.', targets: ['target', 'down', 'them', 'unseen-id'],
    options: { chosenTargets: ['forest'], 'UI.right.btn.text': 'Done' },
  });
  const { decision, context } = buildDecisionContext(prompt, { deckPlan: 'Ramp and attack.' });
  assert.deepEqual(decision.alternatives.map(option => option.id), [
    'target:target', 'target:down', 'target:them', 'target:unseen-id', 'done',
  ]);
  assert.deepEqual(decision.selectedTargetIds, ['forest']);
  assert.equal(context.deckPlan, 'Ramp and attack.');
  assert.equal(context.question.message, 'Choose a target.');
  assert.equal(context.state.priorityPlayerId, 'me');
  assert.equal(context.state.players[0].graveyardCount, 2);
  assert.equal(context.state.players[1].libraryCount, 91);
  assert.deepEqual(context.state.stack[0].targets, ['target']);
  assert.deepEqual(context.state.cardText[context.state.myHand[0].textId], {
    manaCost: ['{G}'], rules: ['Vigilance', '{T}: Add {G}.'],
  });
  const [forest, otherForest] = context.state.players[0].battlefield;
  assert.equal(forest.textId, otherForest.textId);
  assert.equal(otherForest.tapped, true);
  const [target] = context.state.players[0].graveyard;
  assert.deepEqual(context.state.cardText[target.textId].rules, ['Public & visible.']);
  assert.deepEqual(context.state.players[1].battlefield[0], { id: 'down', faceDown: true, counters: [] });
  assert.deepEqual(context.state.exiles, []);
  assert.doesNotMatch(JSON.stringify({ decision, context }), /Private |Unrelated |unused-art|Bob/);
  assert.throws(() => buildDecisionContext(prompt, { deckPlan: { cards: [] } }), /resumo do plano/);
  assert.throws(() => buildDecisionContext(prompt, { deckPlan: 'a'.repeat(1201) }), /resumo do plano/);
});

test('inclui apenas revelações pertinentes da revisão atual e não grava o texto no histórico', () => {
  const seat = new SeatView('game', 'Alice');
  const view = gameView();
  view.revealed = [{ cards: {
    shown: { id: 'shown', name: 'Temporary visible name', rules: ['Temporary visible rules'] },
    unrelated: { id: 'other', name: 'Unrelated visible name' },
  } }];
  const prompt = makePrompt(seat, 1, 'GAME_TARGET', view, { targets: ['shown'] });
  const staleView = seat.snapshot;
  assert.deepEqual(buildDecisionContext(prompt).context.state.revealed, []);
  const { decision, context } = buildDecisionContext(prompt, { currentView: staleView });
  assert.deepEqual(context.state.revealed.map(card => card.name), ['Temporary visible name']);
  assert.match(JSON.stringify(context.state.cardText), /Temporary visible rules/);
  const history = new DecisionHistory();
  history.record(decision, { key: decision.key, alternativeId: 'target:shown' });
  assert.throws(() => history.record(decision, { key: decision.key, alternativeId: 'target:shown' }), /sequência/);
  const next = makePrompt(seat, 2, 'GAME_ASK', gameView());
  assert.throws(() => buildDecisionContext(next, { currentView: staleView }), /revisão/);
  assert.throws(() => buildDecisionContext(prompt, { currentView: seat.snapshot }), /revisão/);
  const nextContext = buildDecisionContext(next, { history, currentView: seat.snapshot }).context;
  assert.doesNotMatch(JSON.stringify(nextContext), /shown|Temporary/);
  assert.deepEqual(nextContext.history, [{ questionId: 1, method: 'GAME_TARGET', answer: { kind: 'target' } }]);
});

test('mantém os rótulos das opções e limites do contrato e limita o histórico ao próprio assento', () => {
  const seat = new SeatView('game', 'Alice');
  const history = new DecisionHistory();
  for (let seq = 1; seq <= 8; seq++) {
    const prompt = makePrompt(seat, seq, 'GAME_ASK', gameView(), { message: `Question ${seq}` });
    const { decision } = buildDecisionContext(prompt);
    history.record(decision, { key: decision.key, alternativeId: seq % 2 ? 'yes' : 'no' });
  }
  const prompt = makePrompt(seat, 9, 'GAME_CHOOSE_CHOICE', gameView(), {
    choice: { message: 'Choose a mode.', keyChoices: { modeA: '<b>Draw.</b>', modeB: 'Attack.' } },
  });
  const { decision, context } = buildDecisionContext(prompt, { history });
  assert.deepEqual(context.question.labels, { 'choice:0': 'Draw.', 'choice:1': 'Attack.' });
  assert.deepEqual(decision.alternatives.map(option => option.value), ['modeA', 'modeB']);
  assert.deepEqual(context.history.map(entry => entry.questionId), [3, 4, 5, 6, 7, 8]);
  assert.equal(context.history[0].answer.value, true);
  const next = makePrompt(seat, 10, 'GAME_GET_MULTI_AMOUNT', gameView(), {
    message: 'Distribute two counters.', min: 2, max: 2,
    messages: [{ message: 'First card', min: 0, max: 2 }, { message: 'Second card', min: 0, max: 2 }],
  });
  const bounded = buildDecisionContext(next, { previousDecision: decision });
  assert.deepEqual(bounded.decision.sequence, [9, 10]);
  assert.deepEqual(bounded.decision.limits, { min: 2, max: 2 });
  assert.deepEqual(bounded.context.question.parts, ['First card', 'Second card']);
  const other = structuredClone(next);
  other.myPlayerId = 'them';
  other.data.gameView.myPlayerId = 'them';
  assert.deepEqual(buildDecisionContext(other, { history }).context.history, []);
});
