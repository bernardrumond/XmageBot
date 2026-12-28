import { DecisionPause } from '../src/main/js/decision-controller.mjs';

const MAIN_PHASES = new Set(['PRECOMBAT_MAIN', 'POSTCOMBAT_MAIN']);

function players(view) {
  const self = view.players.find(player => player.playerId === view.myPlayerId);
  const opponent = view.players.find(player => player.playerId !== view.myPlayerId);
  return { self, opponent };
}

function isLand(card) {
  return card.cardTypes?.includes('LAND') === true;
}

function isCreature(card) {
  return card.cardTypes?.includes('CREATURE') === true;
}

function manaValue(card) {
  return Number.isSafeInteger(card.manaValue) ? card.manaValue : Number.MAX_SAFE_INTEGER;
}

function powerOf(card) {
  const value = Number(card.power);
  return Number.isFinite(value) ? value : 0;
}

function toughnessOf(card) {
  const value = Number(card.toughness);
  return Number.isFinite(value) ? value : 0;
}

function compareCards(a, b) {
  return a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
}

function byAlternative(decision, kind, value) {
  return decision.alternatives.find(option => option.kind === kind && option.value === value);
}

function hasAlternative(decision, id) {
  return decision.alternatives.some(option => option.id === id);
}

function untappedLands(self) {
  return self.battlefield.filter(card => isLand(card) && !card.tapped);
}

function totalManaAvailable(self) {
  const pool = Object.values(self.manaPool ?? {}).reduce((sum, count) => sum + count, 0);
  return pool + untappedLands(self).length;
}

function chooseDiscardTarget(view, decision) {
  const handIds = new Set(view.myHand.map(card => card.id));
  const candidates = decision.alternatives
    .filter(option => option.kind === 'target' && handIds.has(option.value))
    .map(option => ({ option, card: view.myHand.find(card => card.id === option.value) }))
    .filter(({ card }) => card);
  if (!candidates.length) return null;

  // Keep non-lands on curve when we already have enough lands; otherwise drop highest mana value.
  candidates.sort((a, b) => {
    const aLand = isLand(a.card);
    const bLand = isLand(b.card);
    if (aLand !== bLand) return aLand ? -1 : 1;
    if (manaValue(b.card) !== manaValue(a.card)) return manaValue(b.card) - manaValue(a.card);
    return compareCards(a.card, b.card);
  });
  return candidates[0].option.id;
}

function chooseStartingPlayer(view, decision, mode) {
  const { self, opponent } = players(view);
  const preferredId = mode === 'passive' && opponent ? opponent.playerId : self.playerId;
  const option = byAlternative(decision, 'target', preferredId)
    ?? decision.alternatives.find(item => item.kind === 'target');
  return option?.id ?? null;
}

function chooseAttackers(view, decision, state) {
  const { self } = players(view);
  if (state.mode === 'passive') return 'done';

  const creatureIds = new Set(self.battlefield.filter(isCreature).map(card => card.id));
  const candidates = decision.alternatives
    .filter(option => option.kind === 'object' && creatureIds.has(option.value))
    .map(option => ({ option, card: self.battlefield.find(card => card.id === option.value) }))
    .filter(({ card }) => card && !state.attackedThisCombat.has(card.id));

  if (!candidates.length) return hasAlternative(decision, 'done') ? 'done' : null;

  // Deterministic ordering: highest power first, then name, then id.
  const preferred = state.mode === 'commander-focus'
    ? candidates.filter(({ card }) => card.mageObjectType === 'COMMANDER')
    : candidates;
  const pool = preferred.length ? preferred : candidates;
  pool.sort((a, b) => (powerOf(b.card) - powerOf(a.card)) || compareCards(a.card, b.card));
  const chosen = pool[0];
  state.attackedThisCombat.add(chosen.card.id);
  return chosen.option.id;
}

function chooseBlockers(view, decision, state) {
  const { self, opponent } = players(view);
  if (state.mode === 'passive' || state.mode === 'no-block') return 'done';

  const unblockedGroups = view.combat.filter(group =>
    group.defenderId === self.playerId && !group.isBlocked && group.attackers.length > 0);
  if (!unblockedGroups.length) return hasAlternative(decision, 'done') ? 'done' : null;

  const blockers = decision.alternatives
    .filter(option => option.kind === 'object')
    .map(option => ({ option, card: self.battlefield.find(card => card.id === option.value) }))
    .filter(({ card }) => card && isCreature(card) && !state.blockedThisCombat.has(card.id));
  if (!blockers.length) return hasAlternative(decision, 'done') ? 'done' : null;

  const attackers = unblockedGroups
    .flatMap(group => group.attackers)
    .map(id => opponent.battlefield.find(card => card.id === id))
    .filter(Boolean)
    .sort((a, b) => (powerOf(b) - powerOf(a)) || compareCards(a, b));
  if (!attackers.length) return hasAlternative(decision, 'done') ? 'done' : null;

  // Only block when a blocker survives or trades up/even, or when incoming damage is lethal/high.
  const incomingPower = attackers.reduce((sum, card) => sum + powerOf(card), 0);
  const desperate = self.life <= incomingPower;
  blockers.sort((a, b) => (toughnessOf(b.card) - toughnessOf(a.card)) || (powerOf(a.card) - powerOf(b.card)) || compareCards(a.card, b.card));

  for (const attacker of attackers) {
    const pick = blockers.find(({ card }) =>
      toughnessOf(card) > powerOf(attacker) ||
      powerOf(card) >= toughnessOf(attacker) ||
      desperate);
    if (pick) {
      state.blockedThisCombat.add(pick.card.id);
      state.pendingBlockTargetId = attacker.id;
      return pick.option.id;
    }
  }
  return hasAlternative(decision, 'done') ? 'done' : null;
}

function choosePriorityAction(view, decision, state) {
  const { self } = players(view);
  if (!hasAlternative(decision, 'pass')) return null;
  if (state.mode === 'passive') return 'pass';

  // Only act at sorcery speed on our own main phases with an empty stack.
  if (view.activePlayerId !== self.playerId || !MAIN_PHASES.has(view.phase) || view.stack.length > 0) {
    return 'pass';
  }

  const playableIds = new Set(
    decision.alternatives.filter(option => option.kind === 'object').map(option => option.value),
  );

  // 1. Always make land drops first.
  const land = view.myHand
    .filter(card => isLand(card) && playableIds.has(card.id))
    .sort(compareCards)[0];
  if (land) return `object:${land.id}`;

  if (state.mode === 'lands-only') return 'pass';

  // 2. Cast commander or creatures we can actually afford with untapped lands + pool.
  const availableMana = totalManaAvailable(self);
  const commanderCandidates = self.commandList
    .filter(card => playableIds.has(card.id) && manaValue(card) <= availableMana);
  const handCandidates = view.myHand
    .filter(card => !isLand(card) && playableIds.has(card.id) && manaValue(card) <= availableMana);

  if (state.mode === 'commander-focus') {
    if (!commanderCandidates.length) return 'pass';
    const [commander] = commanderCandidates.sort(compareCards);
    return `object:${commander.id}`;
  }

  // Prefer commander once affordable, otherwise largest affordable creature (deterministic tie-break).
  const spellCandidates = [
    ...commanderCandidates.map(card => ({ card, priority: 0 })),
    ...handCandidates.map(card => ({ card, priority: 1 })),
  ];
  if (!spellCandidates.length) return 'pass';

  spellCandidates.sort((a, b) =>
    (a.priority - b.priority) ||
    (manaValue(b.card) - manaValue(a.card)) ||
    compareCards(a.card, b.card));
  return `object:${spellCandidates[0].card.id}`;
}

function chooseCombatAllocation(decision) {
  const { limits, parts } = decision;
  if (!limits || !Array.isArray(parts) || !parts.length) return null;
  const values = parts.map(part => part.min);
  let remaining = limits.min - values.reduce((sum, value) => sum + value, 0);
  if (remaining < 0) return null;
  for (let i = 0; i < parts.length && remaining > 0; i++) {
    const room = parts[i].max - values[i];
    const add = Math.min(room, remaining);
    values[i] += add;
    remaining -= add;
  }
  const total = values.reduce((sum, value) => sum + value, 0);
  if (total < limits.min || total > limits.max) return null;
  return values;
}

/**
 * Creates a deterministic, seat-scoped strategy for DecisionController.
 * Modes:
 * - 'standard': plays lands, casts commander and creatures, attacks every combat, blocks favorably.
 * - 'no-block': plays lands, casts commander and creatures, attacks every combat, never blocks.
 * - 'commander-focus': prioritizes casting the commander, attacks every combat, blocks favorably.
 * - 'lands-only': plays lands only, never casts spells or attacks or blocks.
 * - 'passive': keeps hand, passes priority, never plays lands/spells/attacks/blocks (still discards legally).
 */
export function createDeterministicStrategy({ mode = 'standard', stats = null } = {}) {
  const state = {
    mode,
    combatKey: null,
    attackedThisCombat: new Set(),
    blockedThisCombat: new Set(),
    pendingBlockTargetId: null,
  };

  const resetCombatIfNeeded = (view) => {
    const key = `${view.turn}:${view.step}`;
    if (state.combatKey !== key) {
      state.combatKey = key;
      state.attackedThisCombat.clear();
      state.blockedThisCombat.clear();
      state.pendingBlockTargetId = null;
    }
  };

  return function decide(prompt, decision) {
    const { method, data } = prompt;
    const view = data.gameView;
    const message = data.message ?? '';
    const { key } = decision;

    if (stats) {
      stats.decisions++;
      stats.byMethod[method] = (stats.byMethod[method] ?? 0) + 1;
      const marker = `${view.turn}:${view.phase}/${view.step}`;
      if (stats.lastMarker !== marker) {
        stats.lastMarker = marker;
        stats.phasesVisited.add(`${view.phase}/${view.step}`);
        stats.maxTurn = Math.max(stats.maxTurn, view.turn ?? 0);
      }
    }

    if (decision.mode === 'unknown') {
      return new DecisionPause('unknown_prompt');
    }

    if (method === 'GAME_TARGET' && /\bstarting player\b/i.test(message)) {
      const alternativeId = chooseStartingPlayer(view, decision, mode);
      return alternativeId ? { key, alternativeId } : new DecisionPause('unhandled_starting_player');
    }

    if (method === 'GAME_ASK' && /\bmulligan\b/i.test(message)) {
      return { key, alternativeId: 'no' };
    }

    if (method === 'GAME_ASK' && /\bcommand zone\b/i.test(message)) {
      return { key, alternativeId: 'yes' };
    }

    if (method === 'GAME_TARGET' && /\bbottom\b/i.test(message)) {
      const handIds = new Set(view.myHand.map(card => card.id));
      const target = decision.alternatives.find(option => option.kind === 'target' && handIds.has(option.value));
      return target ? { key, alternativeId: target.id } : new DecisionPause('unhandled_bottom');
    }

    if (method === 'GAME_TARGET' && /\bdiscard\b/i.test(message)) {
      const alternativeId = chooseDiscardTarget(view, decision);
      if (stats) stats.discards++;
      return alternativeId ? { key, alternativeId } : new DecisionPause('unhandled_discard');
    }

    if (decision.combat === 'attackers') {
      resetCombatIfNeeded(view);
      const alternativeId = chooseAttackers(view, decision, state);
      if (stats && alternativeId && alternativeId !== 'done') stats.attacksDeclared++;
      return alternativeId ? { key, alternativeId } : new DecisionPause('unhandled_attackers');
    }

    if (decision.combat === 'blockers') {
      resetCombatIfNeeded(view);
      const alternativeId = chooseBlockers(view, decision, state);
      if (stats && alternativeId && alternativeId !== 'done') stats.blocksDeclared++;
      return alternativeId ? { key, alternativeId } : new DecisionPause('unhandled_blockers');
    }

    if (method === 'GAME_TARGET' && view.step === 'DECLARE_ATTACKERS') {
      const { opponent } = players(view);
      const option = byAlternative(decision, 'target', opponent.playerId)
        ?? decision.alternatives.find(item => item.kind === 'target');
      return option ? { key, alternativeId: option.id } : new DecisionPause('unhandled_attack_defender');
    }

    if (method === 'GAME_TARGET' && view.step === 'DECLARE_BLOCKERS') {
      const targetId = state.pendingBlockTargetId;
      state.pendingBlockTargetId = null;
      if (decision.noBlockTargets) return { key, alternativeId: 'cancel' };
      const option = (targetId && byAlternative(decision, 'target', targetId))
        ?? decision.alternatives.find(item => item.kind === 'target');
      return option ? { key, alternativeId: option.id } : new DecisionPause('unhandled_block_attacker');
    }

    if (method === 'GAME_PLAY_MANA') {
      const { self } = players(view);
      const land = untappedLands(self)
        .filter(card => byAlternative(decision, 'object', card.id))
        .sort(compareCards)[0];
      if (!land) return new DecisionPause('no_mana_source');
      if (stats) stats.manaActivations++;
      return { key, alternativeId: `object:${land.id}` };
    }

    if (method === 'GAME_SELECT' && hasAlternative(decision, 'pass')) {
      const alternativeId = choosePriorityAction(view, decision, state);
      if (stats && alternativeId && alternativeId !== 'pass') {
        const chosenId = alternativeId.slice('object:'.length);
        if (view.myHand.some(card => card.id === chosenId && isLand(card))) stats.landsPlayed++;
        else stats.spellsCast++;
      }
      return alternativeId ? { key, alternativeId } : new DecisionPause('unhandled_priority');
    }

    if (decision.answer === 'allocation') {
      const values = chooseCombatAllocation(decision);
      if (stats) stats.allocations++;
      return values ? { key, values } : new DecisionPause('unhandled_allocation');
    }

    if (decision.answer === 'integer' && decision.limits?.min === decision.limits?.max) {
      return { key, value: decision.limits.min };
    }

    if ((method === 'GAME_CHOOSE_ABILITY' || method === 'GAME_CHOOSE_CHOICE') &&
        decision.alternatives.length === 1) {
      return { key, alternativeId: decision.alternatives[0].id };
    }

    if (method === 'GAME_TARGET' && decision.required === true &&
        decision.alternatives.filter(option => option.kind === 'target').length === 1 &&
        !hasAlternative(decision, 'done')) {
      const target = decision.alternatives.find(option => option.kind === 'target');
      return { key, alternativeId: target.id };
    }

    return new DecisionPause('unhandled_prompt');
  };
}

export function createStats() {
  return {
    decisions: 0,
    byMethod: {},
    phasesVisited: new Set(),
    lastMarker: null,
    maxTurn: 0,
    landsPlayed: 0,
    spellsCast: 0,
    manaActivations: 0,
    attacksDeclared: 0,
    blocksDeclared: 0,
    allocations: 0,
    discards: 0,
  };
}
