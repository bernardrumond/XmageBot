import test from 'node:test';
import assert from 'node:assert/strict';
import { LUNA_STRATEGY_INSTRUCTIONS } from '../src/main/js/luna-strategy.mjs';
import { decisionFromPrompt } from '../src/main/js/decision-contract.mjs';
import { decisionCommand } from '../src/main/js/decision-answer.mjs';

const id = '123e4567-e89b-12d3-a456-426614174000';
function prompt(method, data) {
  return { type: 'event', method, objectId: 'game', myPlayerId: 'me', revision: 1, messageId: 1,
    data: { ...data, gameView: { gameId: 'game', myPlayerId: 'me', revision: 1 } } };
}

test('instruções cobrem objetivos, curva, ameaças e respostas', () => {
  for (const term of ['win', 'mana curve', 'threats', 'removal', 'response', 'alternatives', 'game data'])
    assert.ok(LUNA_STRATEGY_INSTRUCTIONS.includes(term), term);
});

test('exemplos de saída usam IDs oferecidos e são aceitos pelo adaptador', () => {
  const cases = [
    [prompt('GAME_ASK', { message: 'Use the ability?' }), { alternativeId: 'no' }, 'sendPlayerBoolean', false],
    [prompt('GAME_TARGET', { targets: [id] }), { alternativeId: 'target:' + id }, 'sendPlayerUUID', id],
    [prompt('GAME_GET_AMOUNT', { min: 0, max: 4 }), { value: 2 }, 'sendPlayerInteger', 2],
    [prompt('GAME_GET_MULTI_AMOUNT', { min: 3, max: 3, messages: [{ min: 0, max: 3 }, { min: 0, max: 3 }] }),
      { values: [1, 2] }, 'sendPlayerString', '1 2'],
  ];
  for (const [event, output, action, value] of cases) {
    const decision = decisionFromPrompt(event);
    assert.deepEqual(decisionCommand(decision, { key: decision.key, ...output }),
      { action, args: { gameId: 'game', value } });
    if (output.alternativeId) assert.throws(() => decisionCommand(decision,
      { key: decision.key, alternativeId: 'invented' }));
  }
});
