import test from 'node:test';
import assert from 'node:assert/strict';
import { createProgressGuard } from '../src/main/js/progress-guard.mjs';
import { pilotFormat, parsePilotResult } from '../src/main/js/model-decision-format.mjs';

test('só confirma o aviso de mana repetido na mesma situação', () => {
  const guard = createProgressGuard();
  const gameView = { turn: 1, step: 'PRECOMBAT_MAIN', players: [] };
  const decision = { method: 'GAME_ASK', alternatives: [{ id: 'yes' }, { id: 'no' }] };
  const ask = message => guard({ data: { message, gameView } }, decision);
  const warning = 'You still have mana in your mana pool and it will be lost. Pass anyway?';
  assert.equal(ask(warning), undefined);
  assert.equal(ask(warning), 'yes');
  gameView.turn++;
  assert.equal(ask(warning), undefined);
  assert.equal(ask('Pay life?'), undefined);
  assert.equal(ask('Pay life?'), undefined);
});

test('descarta foco inválido e nunca mistura avaliação com o comando de jogo', () => {
  const format = pilotFormat('integer', { update: 'review', active: ['P1', 'P2'] });
  const strategy = { leader: 'P2', behind: 'P1', focus: 'P3', objective: 'Defender' };
  const key = { seatId: 'a' };
  const parse = value => parsePilotResult(JSON.stringify({ value, strategy }), 'integer', key, format);
  assert.deepEqual(parse(2), { answer: { key, value: 2 } });
  strategy.focus = 'P2';
  assert.deepEqual(parse(2), { answer: { key, value: 2 }, note: strategy });
  assert.equal(parse('2'), null);
});
