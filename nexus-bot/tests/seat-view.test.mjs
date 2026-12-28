import assert from 'node:assert/strict';
import test from 'node:test';
import { SeatView } from '../src/main/js/seat-view.mjs';

function fixture() {
  return {
    myPlayerId: 'a', turn: 2, phase: 'PRECOMBAT_MAIN', step: 'PRECOMBAT_MAIN',
    activePlayerId: 'a', priorityPlayerName: 'Alice',
    myHand: { land: { id: 'land', name: 'Forest' } },
    players: [
      { playerId: 'a', name: 'Alice', life: 40, handCount: 1, libraryCount: 90,
        commandList: [{ id: 'leader', mageObjectType: 'COMMANDER' }] },
      { playerId: 'b', name: 'Bob', life: 40, handCount: 6, libraryCount: 92 },
    ],
  };
}

function frame(seq, data, method = 'GAME_UPDATE') {
  return { type: 'event', seq, method, objectId: 'game', data };
}

test('reconstrói zonas, pilha em ordem, alvos, mana e prioridade a partir de quadros completos', () => {
  const seat = new SeatView('game');
  const view = fixture();
  seat.update(frame(1, view, 'GAME_INIT'));
  assert.equal(seat.snapshot.priorityPlayerId, 'a');
  assert.equal(seat.snapshot.myHand[0].name, 'Forest');
  const [alice, bob] = view.players;
  alice.battlefield = { land: { ...view.myHand.land, tapped: true } };
  alice.handCount = 0;
  alice.manaPool = { green: 1, colorless: 2 };
  bob.hasPriority = true;
  bob.exile = { x: { id: 'x' } };
  view.exiles = [{ id: 'group', cards: bob.exile }];
  view.myHand = {};
  view.stack = { z: { id: 'z', targets: ['b'] }, a: { id: 'a1', targets: ['z'], isAbility: true } };
  seat.update(frame(2, { gameView: view }, 'GAME_SELECT'));
  const state = seat.snapshot;
  assert.equal(state.priorityPlayerId, 'b');
  assert.deepEqual(state.stack.map(card => [card.id, card.targets]), [['z', ['b']], ['a1', ['z']]]);
  assert.equal(state.stack[1].isAbility, true);
  assert.deepEqual(state.myHand, []);
  assert.equal(state.players[0].battlefield[0].tapped, true);
  assert.equal(state.players[0].manaPool.green, 1);
  assert.equal(state.players[0].manaPool.colorless, 2);
  assert.equal(state.players[1].exile[0].id, 'x');
  assert.equal(state.exiles[0].cards[0].id, 'x');
  view.stack = {};
  alice.graveyard = { z: { id: 'z' } };
  alice.manaPool = {};
  seat.update(frame(3, { gameView: view }, 'GAME_UPDATE_AND_INFORM'));
  assert.deepEqual(seat.snapshot.stack, []);
  assert.equal(seat.snapshot.players[0].graveyard[0].id, 'z');
  assert.equal(seat.snapshot.players[0].manaPool.green, 0);
  assert.equal(state.stack.length, 2);
});

test('conserva o total público por comandante e destinatário sem somar atualizações repetidas', () => {
  const seat = new SeatView('game');
  const view = fixture();
  seat.update(frame(1, view));
  view.phase = 'COMBAT';
  view.step = 'COMBAT_DAMAGE';
  const [alice, bob] = view.players;
  bob.life = 33;
  alice.commandList = [];
  alice.battlefield = { leader: { id: 'leader', power: '7', rules: [
    '<b>Commander</b> did 7 combat damage to player <span>Bob</span>.<b>Commander</b> did 1 combat damage to Alice.',
    'Vigilance',
  ] } };
  view.combat = [{ attackers: alice.battlefield, defenderId: 'b', isBlocked: false }];
  seat.update(frame(2, view));
  const state = seat.snapshot;
  assert.equal(state.revision, 2);
  assert.equal(state.players[1].life, 33);
  assert.equal(state.phase, 'COMBAT');
  assert.equal(state.step, 'COMBAT_DAMAGE');
  assert.deepEqual(state.combat[0].attackers, ['leader']);
  assert.deepEqual(state.commanderDamage, [{ commanderId: 'leader', byPlayer: { b: 7, a: 1 } }]);
  seat.update(frame(2, structuredClone(view)));
  seat.update(frame(4, { gameView: structuredClone(view) }));
  seat.update(frame(3, fixture()));
  assert.deepEqual(seat.snapshot, state);
  alice.battlefield.leader.rules = ['<b>Commander</b> did 14 combat damage to player Bob.'];
  seat.update(frame(5, view));
  assert.deepEqual(seat.snapshot.commanderDamage[0].byPlayer, { b: 14 });
  alice.battlefield = {};
  view.combat = [];
  seat.update(frame(6, view));
  assert.deepEqual(seat.snapshot.players[0].battlefield, []);
  assert.deepEqual(seat.snapshot.commanderDamage[0].byPlayer, { b: 14 });
});

test('isola partida, assento e cópias externas, ignorando mensagens sem visão', () => {
  const seat = new SeatView('game');
  const view = fixture();
  seat.update(frame(1, view));
  const original = seat.snapshot;
  seat.snapshot.myHand.pop();
  view.myHand = {};
  seat.update({ ...frame(2, view), objectId: 'other' });
  seat.update(frame(3, { ...view, myPlayerId: 'b' }));
  seat.update(frame(4, { message: 'Pass?' }, 'GAME_ASK'));
  assert.deepEqual(seat.snapshot, original);
});
