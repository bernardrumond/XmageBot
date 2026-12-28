import assert from 'node:assert/strict';
import test from 'node:test';
import { decisionCommand } from '../src/main/js/decision-answer.mjs';
import { decisionFromPrompt } from '../src/main/js/decision-contract.mjs';
import { questionData } from '../src/main/js/decision-context.mjs';
import { seatPrompt } from '../src/main/js/seat-prompt.mjs';
import { SeatView } from '../src/main/js/seat-view.mjs';

function prompt(method, data = {}, messageId = 17, { gameId = 'game', seatId = 'me', revision = 1 } = {}) {
  const gameView = { gameId, myPlayerId: seatId, revision };
  return {
    type: 'event', objectId: gameId, method, messageId, myPlayerId: seatId, revision,
    data: { gameView, ...data },
  };
}

test('a pergunta tem identidade própria mesmo sem alteração na visão do assento', () => {
  const seat = new SeatView('game');
  const gameView = { myPlayerId: 'me', players: [{ playerId: 'me' }], myHand: { x: { id: 'x', name: 'PRIVATE' } } };
  const ask = prompt('GAME_ASK', { message: 'Mulligan?' });
  seat.update({ ...ask, data: { gameView }, seq: 5 });
  ask.data.gameView = seat.snapshot;
  const first = decisionFromPrompt(ask);
  assert.deepEqual(first.key, { gameId: 'game', seatId: 'me', revision: 1, questionId: 17 });
  assert.equal(first.mode, 'explicit');
  assert.deepEqual(first.alternatives.map(o => o.value), [true, false]);
  assert.deepEqual(first, decisionFromPrompt({ ...ask, seq: 6 }));
  assert.doesNotMatch(JSON.stringify(first), /PRIVATE/);
  assert.throws(() => { first.alternatives[0].value = false; }, TypeError);
  seat.update({ ...ask, data: { gameView }, seq: 7 });
  const second = decisionFromPrompt({ ...ask, messageId: 18, data: { gameView: seat.snapshot } });
  assert.equal(second.key.revision, first.key.revision);
  assert.notEqual(second.key.questionId, first.key.questionId);
  assert.deepEqual(second.sequence, [18]);
});

test('rejeita identificação inconsistente ou sequência cruzada, repetida ou retroativa', () => {
  const ask = prompt('GAME_ASK', {}, 17, { revision: 2 });
  const first = decisionFromPrompt(ask);
  for (const invalid of [{ objectId: 'other' }, { myPlayerId: 'other' }, { revision: 1 },
    { messageId: null }, { messageId: 1.5 }, { type: 'result' }, { data: {} }]) {
    assert.throws(() => decisionFromPrompt({ ...ask, ...invalid }), /identificação/);
  }
  for (const invalid of [ask, { ...ask, messageId: 16 }, prompt('GAME_ASK', {}, 18),
    prompt('GAME_ASK', {}, 18, { gameId: 'other', revision: 2 }),
    prompt('GAME_ASK', {}, 18, { seatId: 'other', revision: 2 })]) {
    assert.throws(() => decisionFromPrompt(invalid, first), /Sequência/);
  }
});

test('separa a lista explícita de jogadores da seleção progressiva de alvos', () => {
  const start = decisionFromPrompt(prompt('GAME_TARGET', {
    message: 'Choose starting player', targets: ['me', 'opponent'], flag: true,
  }));
  assert.equal(start.mode, 'explicit');
  assert.deepEqual(start.alternatives.map(o => o.value), ['me', 'opponent']);
  const select = prompt('GAME_SELECT', { message: 'Cast spells and activate abilities' }, 21);
  select.data.gameView.canPlayObjects = { objects: { spell: {} } };
  const action = decisionFromPrompt(select);
  assert.equal(action.mode, 'staged');
  assert.deepEqual(action.alternatives.map(o => o.id), ['object:spell', 'pass']);
  const instantPriority = decisionFromPrompt(prompt('GAME_SELECT', { message: 'Play instants and activated abilities' }));
  assert.deepEqual(instantPriority.alternatives.map(o => o.id), ['pass']);
  const ability = decisionFromPrompt(prompt('GAME_CHOOSE_ABILITY', {
    choices: { a: 'First', b: 'Second' },
  }, 22), action);
  assert.equal(ability.mode, 'explicit');
  assert.deepEqual(ability.alternatives.map(o => o.value), ['a', 'b']);
  const targets = decisionFromPrompt(prompt('GAME_TARGET', {
    flag: true, targets: ['opponent', 'opponent', 'creature'], min: 0, max: 0,
    options: { chosenTargets: ['priorA', 'priorB'], 'UI.right.btn.text': 'Done' },
  }, 27, { revision: 4 }), ability);
  assert.equal(targets.mode, 'staged');
  assert.equal(targets.required, true);
  assert.deepEqual(targets.sequence, [21, 22, 27]);
  assert.deepEqual(targets.selectedTargetIds, ['priorA', 'priorB']);
  assert.deepEqual(targets.alternatives.map(o => o.id), ['target:opponent', 'target:creature', 'done']);
  assert.deepEqual(targets.limits, { min: 1, max: 1 });
  assert.deepEqual(action.sequence, [21]);
  assert.doesNotMatch(JSON.stringify(targets), /object:spell|ability:a/);
});

test('limites de quantidades são inclusivos, com parcelas em ordem e total separado', () => {
  const amount = decisionFromPrompt(prompt('GAME_GET_AMOUNT', { min: 0, max: 5 }));
  assert.equal(amount.answer, 'integer');
  assert.deepEqual(amount.limits, { min: 0, max: 5 });
  const allocation = decisionFromPrompt(prompt('GAME_GET_MULTI_AMOUNT', {
    min: 4, max: 4, messages: [{ min: 1, max: 4, message: 'PRIVATE' }, { min: 0, max: 3 }],
  }));
  assert.equal(allocation.answer, 'allocation');
  assert.deepEqual(allocation.limits, { min: 4, max: 4 });
  assert.deepEqual(allocation.parts, [{ min: 1, max: 4 }, { min: 0, max: 3 }]);
  assert.doesNotMatch(JSON.stringify(allocation), /PRIVATE/);
});

test('PICK_ABILITY usa somente os gatilhos oferecidos e envia a escolha atual como UUID', () => {
  const first = '00000000-0000-4000-8000-000000000001';
  const second = '00000000-0000-4000-8000-000000000002';
  const gameView = { gameId: 'game', myPlayerId: 'me', revision: 1 };
  const ability = (id, rules) => ({ id, name: 'Ability', mageObjectType: 'NULL', rules: [rules] });
  const event = prompt('GAME_TARGET', {
    flag: true, message: 'Pick triggered ability (goes to the stack first)', targets: null,
    options: { queryType: 'PICK_ABILITY' },
    cardsView1: {
      first: ability(first, '<b>First trigger</b>'),
      second: ability(second, 'Second trigger'),
      hidden: { ...ability('hidden', 'PRIVATE'), faceDown: true },
      unrelated: { id: 'other', name: 'Private card', rules: ['PRIVATE'] },
    },
  });
  const scoped = seatPrompt(event, gameView);
  scoped.data.gameView = gameView;
  const decision = decisionFromPrompt(scoped);
  assert.deepEqual(decision.alternatives.map(o => o.id), [`ability:${first}`, `ability:${second}`]);
  assert.deepEqual(questionData(scoped.data, decision).labels,
    { [`ability:${first}`]: 'First trigger', [`ability:${second}`]: 'Second trigger' });
  assert.doesNotMatch(JSON.stringify(scoped), /PRIVATE/);
  assert.deepEqual(decisionCommand(decision, { key: decision.key, alternativeId: `ability:${second}` }),
    { action: 'sendPlayerUUID', args: { gameId: 'game', value: second } });

  const ordinary = seatPrompt({ ...event, data: { ...event.data, options: {} } }, gameView);
  ordinary.data.gameView = gameView;
  assert.equal(decisionFromPrompt(ordinary).mode, 'unknown');
});

test('representa pilhas, opções com ou sem chaves e fontes de mana', () => {
  const pile = decisionFromPrompt(prompt('GAME_CHOOSE_PILE', { cardsView2: { card: { id: 'card' } } }));
  assert.deepEqual(pile.alternatives.map(o => o.id), ['pile:1', 'pile:2']);
  assert.deepEqual(pile.alternatives[1].cardIds, ['card']);
  const keyed = decisionFromPrompt(prompt('GAME_CHOOSE_CHOICE', { choice: { keyChoices: { a: 'Same', b: 'Same' } } }));
  assert.deepEqual(keyed.alternatives.map(o => o.value), ['a', 'b']);
  const plain = decisionFromPrompt(prompt('GAME_CHOOSE_CHOICE', { choice: { choices: ['Blue', 'Green'] } }));
  assert.deepEqual(plain.alternatives.map(o => o.value), ['Blue', 'Green']);
  const mana = prompt('GAME_PLAY_MANA');
  mana.data.gameView.canPlayObjects = { objects: { forest: {} } };
  assert.deepEqual(decisionFromPrompt(mana).alternatives.map(o => o.id), ['object:forest']);
});

test('perguntas desconhecidas ou incompletas não oferecem comandos por padrão', () => {
  const combat = prompt('GAME_SELECT', { message: 'Select attackers' });
  combat.data.gameView.canPlayObjects = { objects: { forest: {} } };
  for (const event of [combat,
    prompt('GAME_TARGET'), prompt('GAME_PLAY_XMANA', { min: 0, max: 0 }),
    prompt('GAME_GET_AMOUNT', { min: 3, max: 1 }), prompt('GAME_GET_AMOUNT', { min: 1.5, max: 3 }),
    prompt('GAME_GET_MULTI_AMOUNT', { min: 0, max: 3, messages: [{ min: 1 }] }),
    prompt('GAME_GET_MULTI_AMOUNT', { min: 3, max: 3, messages: [{ min: 0, max: 1 }] }),
    prompt('GAME_CHOOSE_CHOICE', { choice: { specialEnabled: true, choices: ['x'] } }),
    prompt('GAME_UNSUPPORTED')]) {
    const decision = decisionFromPrompt(event);
    assert.equal(decision.mode, 'unknown');
    assert.equal(decision.answer, null);
    assert.deepEqual(decision.alternatives, []);
  }
});
