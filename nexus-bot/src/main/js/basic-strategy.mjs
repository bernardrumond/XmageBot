import { chooseMana } from './mana-choice.mjs';
import { combatForecast, needsBlockers } from './combat-forecast.mjs';
import { commanderColors } from './deck-strategy.mjs';
import { interaction } from './table-memory.mjs';
import { costOf, hasType, manaBook, rules, sourceOf, symbols, visible } from './turn-mana.mjs';

export function openingInteraction(prompt, decision, identity) {
  if (decision.method !== 'GAME_ASK' ||
      !/mulligan[^?]*down to\s*(?:<[^>]*>\s*)*6 cards/i.test(prompt.data.message ?? '')) return;
  const view = prompt.data.gameView;
  const lands = view.myHand.filter(c => visible(c) && hasType(c, 'LAND'));
  if (lands.length < 3 || lands.length > 4) return;
  const self = view.players.find(p => p.playerId === view.myPlayerId);
  const untapped = lands.filter(c => sourceOf(c, identity, true, 0));
  const mana = manaBook(self, identity, untapped);
  if (untapped.length < 3) return;
  const playable = view.myHand.filter(c => !hasType(c, 'LAND') && visible(c))
    .map(card => ({ card, cost: costOf(card) })).filter(({ cost }) => cost && cost.size <= 3 && mana.pay(cost));
  const interaction = ({ card, cost }) => cost.size <= 2 && hasType(card, 'INSTANT') &&
    /counter target|(?:destroy|exile|return) target creature/i.test(rules(card));
  if (playable.some(interaction) && playable.some(action => !interaction(action) &&
      !hasType(action.card, 'INSTANT') && !hasType(action.card, 'SORCERY'))) {
    return { key: decision.key, alternativeId: 'no' };
  }
}

export function transmuteDefense(prompt, decision) {
  const { gameView: view, offeredCardNames, message } = prompt.data;
  if (decision.method !== 'GAME_TARGET' || !/^Select a card with mana value 0$/i.test(message ?? '') ||
      !view.stack.some(c => /^Transmute\b/i.test(rules(c)))) return;
  const self = view.players.find(p => p.playerId === view.myPlayerId);
  if (self.battlefield.filter(c => hasType(c, 'LAND')).length < 4) return;
  const commanderThreat = view.players.some(p => p !== self && !p.hasLeft && p.battlefield.some(c => {
    if (!visible(c) || !hasType(c, 'CREATURE') || /\bdefender\b/i.test(rules(c))) return false;
    const damage = view.commanderDamage?.find(row => row.commanderId === c.id);
    return damage && (Number(c.power) >= 4 || (damage.byPlayer[self.playerId] ?? 0) >= 7 ||
      /whenever you attack/i.test(rules(c)));
  }));
  const otawara = decision.alternatives.find(a => offeredCardNames?.[a.value] === 'Otawara, Soaring City');
  if (commanderThreat && otawara) return { key: decision.key, alternativeId: otawara.id };
}

const land = card => hasType(card, 'LAND');
const creature = card => hasType(card, 'CREATURE');
const instant = card => hasType(card, 'INSTANT') || /^Flash\b/im.test(rules(card));
const power = card => Math.max(0, Number(card.power) || 0);
const ninjutsu = card => /^(?:Commander )?ninjutsu ((?:\{[WUBRGC0-9]+\})+)/im.exec(rules(card))?.[1];
const evade = card => /^(?:Flying\b|(?:\{this\} )?can't be blocked\b)/im.test(rules(card));
const engine = /at the beginning of (?:each|your) (?:upkeep|end step)|whenever (?:you|another|a|one or more)|creatures? [^\n.]* you control (?:get |have )/i;
const costText = text => text && costOf({ manaCostLeftStr: [text] });
const clean = text => (text ?? '').replace(/<[^>]*>/g, '').replaceAll('’', "'");
const abilityText = text => clean(text).replace(/^\d+\.\s*/, '');
const combatHit = (view, card) => view.commanderDamage?.find(row => row.commanderId === card.id)
  ?.byPlayer?.[view.myPlayerId] ?? 0;

function threatScore(view, card, owner) {
  const text = rules(card);
  const wide = (owner?.battlefield ?? []).filter(c => visible(c) && creature(c)).length;
  const boardBuff = /(?:^|\n)[^\n.]*\byou control (?:get|have) [^\n.]*(?:[+-]\d|flying|indestructible|trample)/i.test(text);
  const engineBonus = engine.test(text) ? 4 : 0;
  const repeats = /at the beginning of each upkeep.*create/i.test(text) ? 5 : 0;
  const finishes = /(?:win the game|extra turn|destroy all|exile all|each opponent loses .*life)/i.test(text) ? 4 : 0;
  const commander = combatHit(view, card);
  return power(card) + (card.manaValue ?? 0) / 2 + engineBonus + repeats + finishes +
    (boardBuff ? 4 + Math.min(wide, 8) * 2 : 0) + commander / 3 +
    (commander && commander + power(card) >= 21 ? 20 : 0);
}

function counterTarget(view, card, rivals) {
  const text = rules(card);
  const counter = text.match(/counter target ((?:[\w -]+ )?spell)\b/i)?.[1]?.toLowerCase();
  if (!counter) return;
  return view.stack.filter(spell => visible(spell) && !spell.isAbility &&
    (spell.controllerId ? spell.controllerId !== view.myPlayerId : false) &&
    !/can't be countered/i.test(rules(spell)) &&
    (counter === 'spell' || counter === 'noncreature spell' && !creature(spell) ||
      counter === 'creature spell' && creature(spell) || counter === 'artifact spell' && hasType(spell, 'ARTIFACT') ||
      counter === 'instant or sorcery spell' && (hasType(spell, 'INSTANT') || hasType(spell, 'SORCERY'))))
    .find(spell => {
      const enemy = rivals.find(p => p.playerId === spell.controllerId);
      return threatScore(view, spell, enemy) >= 8 ||
        /return (?:the chosen|target|those) [^.]* to the battlefield/i.test(rules(spell)) ||
        (/destroy target|exile target|return target/i.test(rules(spell)) &&
          view.players.find(p => p.playerId === view.myPlayerId).battlefield.some(c =>
            spell.targets?.includes(c.id) && threatScore(view, c) >= 5));
    });
}

function bounceCost(card, important) {
  return power(card) + (card.manaValue ?? 0) / 2 + Number(important(card)) * 3 +
    (card.rules?.some(line => /<b>Commander<\/b>/i.test(line)) ? 7 : 0) +
    (card.isToken ? 4 : 0) + (!card.tapped && evade(card) ? 2 : 0) -
    (/when [^.]* enters[, ]/i.test(rules(card)) ? 3 : 0);
}

// One strategy per seat. A staged choice keeps only the intended ID, and the
// next Nexus callback must offer it again before it can become a target.
export function basicStrategy(study) {
  const guide = study?.record?.guide;
  const plan = guide?.piloto ?? '';
  const priorities = new Set(guide?.linhas?.flatMap(line => line.pecas ?? []) ?? []);
  const important = card => card.name && (priorities.has(card.name) || plan.includes(card.name));
  const identity = new Set();
  let staged;
  return (prompt, decision, history, forecast) => {
    if (decision.answer !== 'alternative') return;
    const { key, alternatives, method } = decision;
    const { gameView: view, choices, offeredCardNames } = prompt.data;
    const self = view.players.find(p => p.playerId === view.myPlayerId);
    if (!self) return;
    const board = self.battlefield.filter(visible);
    const rivals = view.players.filter(p => p !== self && !p.hasLeft && !(p.life <= 0));
    const hand = view.myHand.filter(visible);
    const commanders = [...(self.commandList ?? []), ...board.filter(c => /<b>Commander<\/b>/i.test((c.rules ?? []).join(' ')))];
    for (const commander of commanders.filter(visible)) {
      for (const color of commanderColors(commander) ?? symbols(commander).match(/[WUBRG]/g) ?? []) identity.add(color);
    }
    const colors = [...identity].join('');
    const answer = option => option && { key, alternativeId: option.id };
    const byId = id => alternatives.find(a => a.id === id);
    const chosen = new Set(decision.selectedTargetIds);
    const offered = id => !chosen.has(id) && alternatives.find(a => (a.kind === 'target' || a.kind === 'object') && a.value === id);
    const stage = (kind, id) => { staged = { kind, id, turn: view.turn, step: view.step }; };
    const previous = staged?.turn === view.turn && staged?.step === view.step ? staged : undefined;
    const message = clean(prompt.data.message);
    const ownTurn = view.activePlayerId === self.playerId;
    const main = ownTurn && /MAIN/.test(view.step) && !view.stack.length;
    const best = (items, score) => items.map(item => ({ item, score: score(item) }))
      .sort((a, b) => b.score - a.score)[0]?.item;
    const target = card => answer(card && offered(card.id));
    const hostile = rivals.flatMap(player => player.battlefield.filter(visible).map(card => ({ card, player })));
    const top = view.stack[0];
    const threat = ({ card, player }) => threatScore(view, card, player);
    const activationScore = label => {
      if (/^0:.*(?:surveil|draw)/i.test(label)) return view.step === 'POSTCOMBAT_MAIN' ? 8 : 2;
      if (/^-\d+:.*tap target creature/i.test(label)) return hostile.some(x =>
        creature(x.card) && power(x.card) >= Math.max(4, self.life / 4)) ? 9 : 0;
      if (/^\+\d+:.*(?:emblem|token|draw)/i.test(label)) return 5;
      return 0;
    };

    if (method === 'GAME_PLAY_MANA') {
      return chooseMana(prompt, decision, plan, undefined, colors) ?? answer(byId('special') ?? byId('cancel'));
    }
    if (method === 'GAME_ASK' && /mulligan/i.test(message)) {
      const lands = hand.filter(land);
      const openingMana = manaBook(self, colors, lands);
      const playable = hand.some(c => !land(c) && (c.manaValue ?? 9) <= 3 &&
        openingMana.pay(costOf(c)));
      const early = /down to\s+[1-5] cards/i.test(message);
      const keep = early || lands.length >= 2 && lands.length <= 5 && (playable || lands.length === 3);
      return answer(byId(keep ? 'no' : 'yes'));
    }
    if (method === 'GAME_ASK' && /include your tapped lands to untap/i.test(message)) return answer(byId('yes'));
    if (decision.combat) {
      const combat = forecast?.combat ?? combatForecast({ ...view, combat: view.combat ?? [] }, decision,
        rivals.map(p => ({ id: p.playerId })));
      if (decision.combat === 'blockers') {
        const pair = combat?.pairs?.find(([blocker]) => offered(blocker));
        if (pair) {
          stage('block', pair[1]);
          return answer(offered(pair[0]));
        }
      } else if (!combat?.stayBack) {
        const attacker = combat?.attack?.find(id => offered(id));
        if (attacker) {
          stage('attack', combat.to);
          return answer(offered(attacker));
        }
        const book = manaBook(self, colors);
        const carrier = combat?.crack < self.life && !needsBlockers(view) &&
          [...hand, ...(self.commandList ?? [])].some(c => book.pay(costText(ninjutsu(c)))) &&
          board.find(c => offered(c.id) && /can't be blocked\.?$/im.test(rules(c)));
        if (carrier) return target(carrier);
      }
      return answer(byId('done'));
    }
    if (method === 'GAME_SELECT') {
      staged = undefined;
      const book = manaBook(self, colors);
      const tax = view.players.flatMap(p => p.battlefield).filter(c =>
        /noncreature spells cost \{1\} more to cast/i.test(rules(c))).length;
      const spellCost = card => {
        const commandTax = self.commandList?.includes(card) ? Number(/(?:Commander )?(\d+) times? played from the command zone/i
          .exec(rules(card))?.[1] ?? 0) * 2 : 0;
        return costOf(card, commandTax + (creature(card) ? 0 : tax));
      };
      const canReturn = card => !/as an additional cost.*return a creature you control/i.test(rules(card)) || board.some(creature);
      const replies = hand.filter(c => instant(c) && interaction(c) && canReturn(c) && book.pay(spellCost(c)));
      const excluded = history?.unavailable(view);
      const canSelect = card => offered(card.id) && !excluded?.has(card.id);
      const counters = replies.filter(card => canSelect(card) && counterTarget(view, card, rivals));
      if (counters.length) return target(best(counters, c => -spellCost(c).size));

      const ninjas = [...hand, ...(self.commandList ?? [])].filter(c => visible(c) && ninjutsu(c));
      const ninjaOptions = new Map(forecast?.ninjutsu?.map(option => [option.id, option]));
      const openings = (view.combat ?? []).filter(g => !g.isBlocked && !g.blockers.length &&
        rivals.some(p => p.playerId === g.defenderId)).flatMap(g => g.attackers);
      const carrier = best(board.filter(c => openings.includes(c.id)), c => -bounceCost(c, important));
      if (ownTurn && /^(?:DECLARE_BLOCKERS|FIRST_COMBAT_DAMAGE)$/.test(view.step) && !top && carrier) {
        const safeCarrier = c => !/whenever [^.]* deals combat damage/i.test(rules(c));
        const play = best(ninjas.filter(c => canSelect(c) && (forecast?.ninjutsu ? ninjaOptions.has(c.id) :
          book.pay(costText(ninjutsu(c))))), c => (Number(important(c)) || 0) * 3 + power(c) -
          costText(ninjutsu(c)).size + (commanders.some(x => x.id === c.id) ? 6 : 0));
        const returned = board.find(c => c.id === ninjaOptions.get(play?.id)?.returnId) ?? carrier;
        if (play && safeCarrier(returned) && (power(play) >= power(returned) || important(play) ||
            /whenever a Ninja/i.test(rules(play)))) {
          stage('ninjutsu', returned.id);
          return target(play);
        }
      }

      const isRemoval = card => /\b(?:destroy|exile|return|tap) (?:up to one )?target (?:nonland permanent|permanent|creature|artifact|enchantment)/i.test(rules(card));
      const removalTarget = (effect, card) => (!/destroy (?:up to one )?target/i.test(effect) || !/^Indestructible\b/im.test(rules(card))) &&
        (!/target (?:nonlegendary |tapped |untapped |nonblack )?creature/i.test(effect) || creature(card)) &&
        (!/target artifact (?:or enchantment)/i.test(effect) || hasType(card, 'ARTIFACT') || hasType(card, 'ENCHANTMENT'));
      const sameTarget = id => view.stack.some(c => c.controllerId === self.playerId && c.targets?.includes(id) && isRemoval(c));
      const enemyTarget = card => best(hostile.filter(x => removalTarget(rules(card), x.card) &&
        !sameTarget(x.card.id) && !land(x.card) && !/^(?:Hexproof|Shroud)\b/im.test(rules(x.card))), threat);
      const removal = replies.filter(c => canSelect(c) && interaction(c) === 'removal' && isRemoval(c))
        .map(card => ({ card, enemy: enemyTarget(card) })).filter(x => x.enemy && threat(x.enemy) >= 9);
      if (removal.length) return target(best(removal, x => threat(x.enemy) - spellCost(x.card).size).card);

      if (main) {
        const lands = hand.filter(c => canSelect(c) && land(c));
        const landCount = board.filter(land).length;
        const ready = card => sourceOf(card, colors, true, landCount);
        if (lands.length) return target(best(lands, c => Number(!!ready(c)) * 5 + (ready(c)?.outputs.length ?? 0)));
        const activation = best(board.filter(c => canSelect(c) &&
          prompt.data.priorityAbilities?.[c.id]?.other?.some(label => activationScore(abilityText(label)))),
        c => Math.max(...prompt.data.priorityAbilities[c.id].other.map(label => activationScore(abilityText(label)))));
        if (activation) return target(activation);
      }
      const canAttack = ownTurn && view.step === 'PRECOMBAT_MAIN' && board.some(c =>
        creature(c) && evade(c) && !c.tapped && !c.summoningSickness);
      const ninjaReserve = canAttack && ninjas.map(c => costText(ninjutsu(c))).filter(c => book.pay(c))
        .sort((a, b) => a.size - b.size)[0];
      const responseReserve = replies.some(c => interaction(c) === 'counter') ?
        replies.filter(c => interaction(c) === 'counter') : replies;
      const reserve = cost => (!ninjaReserve || book.pay(cost, ninjaReserve)) &&
        (!responseReserve.length || responseReserve.some(card => book.pay(cost, spellCost(card))));
      const keepDefense = needsBlockers(view);
      const untappedFlyer = c => creature(c) && /^(?:Flying|Reach)\b/im.test(rules(c));
      const develop = [...hand, ...(self.commandList ?? [])].filter(c => {
        if (!visible(c) || !canSelect(c) || land(c) || !main && !instant(c) || top && !instant(c)) return false;
        const cost = spellCost(c);
        if (!book.pay(cost) || /additional cost/i.test(rules(c))) return false;
        if (!main && !(creature(c) && (view.step === 'END_TURN' && !top || keepDefense && untappedFlyer(c)))) return false;
        const enemy = isRemoval(c) && enemyTarget(c);
        const stabilizes = enemy && threat(enemy) >= 14 && keepDefense;
        if (!reserve(cost) && !stabilizes && !(keepDefense && untappedFlyer(c) && !board.some(untappedFlyer))) return false;
        if (isRemoval(c)) return !!enemy && threat(enemy) >= 7;
        return creature(c) || hasType(c, 'ARTIFACT') || hasType(c, 'ENCHANTMENT') || hasType(c, 'PLANESWALKER') ||
          /draw (?:two|three|[2-9]) cards|search your library for [^.]*land/i.test(rules(c));
      });
      const play = best(develop, c => (Number(important(c)) || 0) * 4 + (forecast?.options?.[0]?.play[0] === c.id ? 2 : 0) +
        (engine.test(rules(c)) ? 3 : 0) + (sourceOf(c, colors, true) ? 3 : 0) +
        (evade(c) && spellCost(c).size <= 2 ? 3 : 0) + (untappedFlyer(c) && keepDefense ? 5 : 0) +
        (isRemoval(c) ? 4 : 0) + Math.min(4, power(c)) - spellCost(c).size - (ninjutsu(c) && canAttack ? 3 : 0));
      if (play) return target(play);
      return answer(byId('pass'));
    }
    if (method === 'GAME_CHOOSE_ABILITY') {
      const label = a => abilityText(choices?.[a.value]);
      const option = previous?.kind === 'ninjutsu' && alternatives.find(a => /\bninjutsu\b/i.test(label(a)));
      if (option) return answer(option);
      const activation = best(alternatives.filter(a => activationScore(label(a)) > 0), a => activationScore(label(a)));
      if (activation) return answer(activation);
      const colorless = alternatives.find(a => /^\{T\}: Add \{C\}\.?$/i.test(label(a)));
      if (colorless && alternatives.every(a => /:\s*Add\b/i.test(label(a)))) return answer(colorless);
      if (alternatives.length === 1) return answer(alternatives[0]);
      return;
    }
    if (method === 'GAME_TARGET') {
      if (/select a player.*to attack/i.test(message)) {
        const defended = previous?.kind === 'attack' && offered(previous.id);
        const targetPlayer = best(rivals.filter(p => offered(p.playerId)), p =>
          -p.life - p.battlefield.filter(c => visible(c) && creature(c) && !c.tapped).length * 3);
        return answer(defended || targetPlayer && offered(targetPlayer.playerId));
      }
      if (/select attacker to block/i.test(message)) {
        const assigned = previous?.kind === 'block' && offered(previous.id);
        const open = new Set((view.combat ?? []).filter(g => g.defenderId === self.playerId && !g.isBlocked)
          .flatMap(g => g.attackers));
        const attacker = best(hostile.filter(x => offered(x.card.id) && (!view.combat?.length || open.has(x.card.id))),
          x => power(x.card) + combatHit(view, x.card));
        return answer(assigned || attacker && offered(attacker.card.id) || byId('cancel'));
      }
      if (/unblocked attacker you control/i.test(message) || /creature you control.*(?:return|hand)/i.test(message) ||
          /^select .*creature/i.test(message) && /as an additional cost.*return a creature/i.test(rules(top))) {
        const selected = previous?.kind === 'ninjutsu' && offered(previous.id);
        return answer(selected) ?? target(best(board.filter(c => creature(c) && offered(c.id)), c => -bounceCost(c, important)));
      }
      if (/select .*spell/i.test(message)) {
        return target(best(view.stack.filter(c => visible(c) && !c.isAbility &&
          c.controllerId !== self.playerId && offered(c.id)), c => threatScore(view, c, rivals.find(p => p.playerId === c.controllerId))));
      }
      if (/bottom of your library/i.test(message)) {
        const lands = hand.filter(land).length;
        const score = c => land(c) ? (lands <= 3 ? -100 : 10) : -(Number(important(c)) || 0) * 20 + (c.manaValue ?? 0);
        const card = best(hand.filter(c => offered(c.id)), score);
        if (card) return target(card);
      }
      const removalPrompt = /select .*?(?:creature|permanent|artifact|enchantment)/i.test(message) &&
        !/you control|(?:your|a) graveyard|to sacrifice|to tap|to equip/i.test(message);
      if (removalPrompt && (top && /return .*target|destroy .*target|exile .*target|tap .*target/i.test(rules(top)) ||
          !top && /^select up to one (?:creature|permanent)/i.test(message))) {
        const enemy = best(hostile.filter(x => offered(x.card.id) &&
          (!/destroy .*target/i.test(rules(top)) || !/^Indestructible\b/im.test(rules(x.card)))), threat);
        if (enemy) return target(enemy.card);
      }
      if (/select a card with mana value 0/i.test(message)) {
        const landName = alternatives.find(a => offeredCardNames?.[a.value] === 'Otawara, Soaring City');
        if (landName) return answer(landName);
      }
      return answer(byId('done'));
    }
  };
}
