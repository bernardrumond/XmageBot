import assert from 'node:assert/strict';
import test from 'node:test';
import { basicStrategy } from '../src/main/js/basic-strategy.mjs';

const creature = (id, name, power, toughness, rules = [], cost) => ({
  id, name, power, toughness, rules, cardTypes: ['CREATURE'],
  ...(cost && { manaValue: Number(cost.match(/\d+/)?.[0] ?? 0) + (cost.match(/[WUBRGC]/g)?.length ?? 0),
    manaCostLeftStr: [cost] }),
});
const land = (id, name, production, tapped = false) => ({ id, name, rules: [production], tapped, cardTypes: ['LAND'] });
const spell = (id, name, cardType, manaValue, cost, rules, extras) => ({
  id, name, cardTypes: [cardType], rules, manaValue, manaCostLeftStr: [cost], ...extras,
});
const yuriko = creature('yuriko', "Yuriko, the Tiger's Shadow", 1, 3, [
  'Commander ninjutsu {U}{B}', 'Whenever a Ninja you control deals combat damage to a player, draw a card.',
  '<b>Commander</b>',
], '{1}{U}{B}');
const path = land('path', 'Path of Ancestry',
  "{T}: Add one mana of any color in your commander's color identity. When that mana is spent to cast a creature spell that shares a creature type with your commander, scry 1.");
const blue = land('blue', 'Clearwater Pathway', '{T}: Add {U}.');
const swamp = land('swamp', 'Swamp', '{T}: Add {B}.');
const cavern = land('cavern', 'Cavern of Souls', '{T}: Add {C}.');
const ruse = spell('ruse', "Familiar's Ruse", 'INSTANT', 2, '{U}{U}', [
  "As an additional cost to cast this spell, return a creature you control to its owner's hand.", 'Counter target spell.',
]);
const monument = spell('monument', 'Eldrazi Monument', 'ARTIFACT', 5, '{5}', [
  'Creatures you control get +1/+1 and have flying and indestructible.',
  'At the beginning of your upkeep, sacrifice a creature.',
], { controllerId: 'them' });
const dryad = creature('dryad', 'Tendershoot Dryad', 3, 3, [
  'At the beginning of each upkeep, create a 1/1 green Saproling creature token.',
  'Saprolings you control get +2/+2.', 'Flying', 'Indestructible',
], '{4}{G}');
const harmless = spell('sol-ring', 'Sol Ring', 'ARTIFACT', 1, '{1}', ['{T}: Add {C}{C}.'], { controllerId: 'them' });
const me = { playerId: 'me', life: 38, battlefield: [yuriko, path, blue, cavern], manaPool: {}, commandList: [] };
const them = { playerId: 'them', life: 28, battlefield: [dryad], manaPool: {}, commandList: [] };

function pick(decide, ids, options = {}) {
  const { method = 'GAME_SELECT', step = 'PRECOMBAT_MAIN', combat, message = 'Play instants and activated abilities',
    self = me, opponent = them, hand = [ruse], stack = [], groups = [], forecast, history, choices,
    activePlayerId = 'them' } = options;
  const key = { questionId: 1 };
  const kind = method === 'GAME_TARGET' ? 'target' : method === 'GAME_CHOOSE_ABILITY' ? 'ability' : 'object';
  const alternatives = ids.map(id => ({ id, value: id, kind: ['pass', 'cancel', 'done'].includes(id) ? id : kind }));
  const gameView = { turn: 19, myPlayerId: 'me', players: [self, opponent], activePlayerId, step, myHand: hand, stack, combat: groups };
  return decide({ data: { message, gameView, choices } },
    { key, alternatives, method, combat, answer: 'alternative' }, history, forecast)?.alternativeId;
}

test('T19: responde ao Monumento com UU real e preserva Ruse quando o efeito é menor ou falta azul', () => {
  const decide = basicStrategy();
  assert.equal(pick(decide, ['ruse', 'cavern', 'blue', 'path', 'pass'], { stack: [monument, harmless] }), 'ruse');
  assert.equal(pick(decide, ['ruse', 'path', 'pass'], { stack: [harmless] }), 'pass');
  const self = { ...me, battlefield: [yuriko, path, cavern, swamp] };
  assert.equal(pick(decide, ['ruse', 'path', 'cavern', 'pass'], { stack: [monument], self }), 'pass');
  assert.equal(pick(decide, ['ruse', 'path', 'pass'], { stack: [{ ...monument, rules: ['This spell can’t be countered.', ...monument.rules] }] }), 'pass');
});

test('T19: bloqueia o ataque de 19 pontos com defensores voadores oferecidos', () => {
  const decide = basicStrategy();
  const strix = creature('strix', 'Baleful Strix', 1, 1, ['Flying', 'Deathtouch']);
  const faerie = creature('faerie', 'Faerie Seer', 1, 1, ['Flying']);
  const thopter = creature('thopter', 'Ornithopter', 0, 2, ['Flying']);
  const rival = { ...them, battlefield: [dryad, ...Array.from({ length: 4 }, (_, i) =>
    creature(`flyer${i}`, 'Token', 4, 4, ['Flying', 'Indestructible']))] };
  const self = { ...me, battlefield: [yuriko, strix, faerie, thopter] };
  const groups = rival.battlefield.map(c => ({ defenderId: 'me', attackers: [c.id], blockers: [], isBlocked: false }));
  const options = { self, opponent: rival, step: 'DECLARE_BLOCKERS', groups };
  const first = pick(decide, ['yuriko', 'strix', 'faerie', 'thopter', 'done'], { ...options, combat: 'blockers' });
  assert.ok(['strix', 'faerie', 'thopter'].includes(first));
  assert.match(pick(decide, rival.battlefield.map(c => c.id).concat('cancel'), {
    ...options, method: 'GAME_TARGET', message: 'Select attacker to block',
  }), /^flyer\d$/);
});

test('T20: o bounce opcional remove o motor de fichas indestrutível', () => {
  const decide = basicStrategy();
  const token = creature('token', 'Elephant Token', 4, 4, ['Flying', 'Indestructible']);
  const trigger = { id: 'bounce', isAbility: true, controllerId: 'me',
    rules: ["When Moonsnare Specialist enters, return up to one target creature to its owner's hand."] };
  assert.equal(pick(decide, ['token', 'yuriko', 'dryad', 'done'], {
    method: 'GAME_TARGET', message: 'Select up to one creature', stack: [trigger],
    opponent: { ...them, battlefield: [token, dryad, monument] },
  }), 'dryad');
});

test('prioridade preserva UU e evita conjurar uma ação filtrada mesmo quando ela é oferecida', () => {
  const decide = basicStrategy();
  const cheap = creature('cheap', 'Slither Blade', 1, 2, ["{this} can't be blocked."], '{U}');
  const black = creature('black', 'Changeling Outcast', 1, 1, ["{this} can't block and can't be blocked."], '{B}');
  const options = { self: { ...me, battlefield: [yuriko, blue, { ...blue, id: 'island', name: 'Island' }, swamp] },
    activePlayerId: 'me', hand: [ruse, cheap, black] };
  assert.equal(pick(decide, ['cheap', 'black', 'pass'], options), 'black');
  assert.equal(pick(decide, ['cheap', 'black', 'pass'], { ...options,
    history: { unavailable: () => new Set(['black']) } }), 'pass');
});

test('ninjutsu usa o plano e a alternativa atual sem devolver o Ninja que já conecta', () => {
  const decide = basicStrategy();
  const fresh = creature('fresh', 'Ornithopter', 0, 2, ['Flying']);
  const shinobi = creature('shinobi', 'Fallen Shinobi', 5, 4,
    ['Whenever this creature deals combat damage to a player, exile the top two cards of their library.']);
  const groups = [fresh, shinobi].map(c => ({ defenderId: 'them', attackers: [c.id], blockers: [], isBlocked: false }));
  const options = { self: { ...me, commandList: [yuriko], battlefield: [blue, swamp, fresh, shinobi] },
    hand: [], step: 'DECLARE_BLOCKERS', activePlayerId: 'me', groups };
  assert.equal(pick(decide, ['yuriko', 'pass'], options), 'yuriko');
  assert.equal(pick(decide, ['cast', 'ninjutsu'], { ...options, method: 'GAME_CHOOSE_ABILITY',
    choices: { cast: '1. Cast Yuriko', ninjutsu: '2. Commander ninjutsu {U}{B}' } }), 'ninjutsu');
  assert.equal(pick(decide, ['shinobi', 'fresh'], { ...options, method: 'GAME_TARGET',
    message: 'Select an unblocked attacker you control' }), 'fresh');
  assert.equal(pick(decide, ['yuriko', 'pass'], { ...options, groups: [{ ...groups[0], isBlocked: true }, groups[1]] }), 'pass');
});

test('seleciona a habilidade oferecida de Kaito e o modo incolor irrestrito de Cavern', () => {
  const decide = basicStrategy();
  assert.equal(pick(decide, ['emblem', 'draw', 'tap'], { method: 'GAME_CHOOSE_ABILITY', step: 'POSTCOMBAT_MAIN',
    choices: { emblem: '1. +1: You get an emblem.', draw: '2. 0: Surveil 2. Then draw a card.',
      tap: '3. -2: Tap target creature. Put two stun counters on it.' } }), 'draw');
  assert.equal(pick(decide, ['color', 'colorless'], { method: 'GAME_CHOOSE_ABILITY',
    choices: { color: '1. {T}: Add one mana of any color. Spend this mana only to cast a creature spell of the chosen type.',
      colorless: '2. {T}: Add {C}.' } }), 'colorless');
});
