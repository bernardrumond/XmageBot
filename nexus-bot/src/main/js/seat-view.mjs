import { isDeepStrictEqual } from 'node:util';

const resources = ['white', 'blue', 'black', 'red', 'green', 'colorless'];
const visibleFields = [
  'name', 'mageObjectType', 'parentId', 'controllerId', 'manaValue', 'power', 'toughness',
  'loyalty', 'defense', 'isAbility', 'isToken', 'transformed', 'attachedTo',
];

const strings = values => Array.isArray(values) ? values.filter(value => typeof value === 'string') : [];
const string = (value, fallback) => typeof value === 'string' ? value : fallback;
const integer = (value, fallback) => Number.isSafeInteger(value) ? value : fallback;
const faceDown = card => !!(card.faceDown || card.hideInfo);

function counters(items) {
  if (!Array.isArray(items)) return [];
  return items.filter(item => typeof item?.name === 'string' && Number.isSafeInteger(item.count))
    .map(({ name, count }) => ({ name, count }));
}

function object(card) {
  const result = { id: card.id, faceDown: faceDown(card), counters: counters(card.counters) };
  if (typeof card.tapped === 'boolean') result.tapped = card.tapped;
  if (typeof card.phasedIn === 'boolean') result.phasedIn = card.phasedIn;
  if (Number.isSafeInteger(card.damage)) result.damage = card.damage;
  if (result.faceDown) return result;
  if (card.summoningSickness === true) result.summoningSickness = true;
  for (const field of visibleFields) {
    if (['string', 'number', 'boolean'].includes(typeof card[field])) result[field] = card[field];
  }
  result.cardTypes = strings(card.cardTypes);
  result.targets = strings(card.targets);
  result.attachments = strings(card.attachments);
  for (const field of ['rules', 'manaCostLeftStr', 'manaCostRightStr', 'superTypes']) {
    const values = strings(card[field]);
    if (values.length) result[field] = values;
  }
  return result;
}

// CommanderInfoWatcher embeds cumulative damage in visible CardView rules.
// Keep the last public totals when a commander leaves the visible zones.
function commanderDamage(view, previous) {
  const totals = new Map(previous.map(row => [row.commanderId, row]));
  const players = new Map(view.players.map(p => [p.name, p.playerId]));
  const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'" };
  function inspect(card) {
    if (typeof card?.id !== 'string' || faceDown(card)) return;
    const rules = strings(card.rules);
    if (card.mageObjectType !== 'COMMANDER' && !rules.some(line => line?.includes('<b>Commander</b>'))) return;
    const damage = new Map();
    for (const part of rules.join('\n').split(/\n|(?=<b>Commander<\/b>)/i)) {
      const text = part.replace(/<[^>]*>/g, '').replace(/&(amp|lt|gt|quot|apos|#39);/g, (_, key) => entities[key]);
      const match = /did\s+(\d+)\s+combat damage to(?:\s+player)?\s+(.+?)\s*\.*\s*$/i.exec(text);
      if (!match) continue;
      const playerId = players.get(match[2]);
      if (playerId) damage.set(playerId, Number(match[1]));
    }
    if (damage.size || !totals.has(card.id)) {
      totals.set(card.id, { commanderId: card.id, byPlayer: Object.fromEntries(damage) });
    }
  }
  for (const p of view.players) {
    for (const card of p.commandList ?? []) inspect(card);
    for (const cards of [p.battlefield, p.graveyard, p.exile]) {
      for (const card of cardEntries(cards)) {
        inspect(card);
        if (!faceDown(card)) cardEntries(card.mutateView?.cards).forEach(inspect);
      }
    }
  }
  return [...totals.values()];
}

const cardEntries = cards => Object.values(cards ?? {}).filter(card => typeof card?.id === 'string');
const zone = cards => cardEntries(cards).map(object);
const ids = cards => cardEntries(cards).map(card => card.id);

function priorityDeadlineFor(view) {
  const player = view.players.find(({ playerId }) => playerId === view.myPlayerId);
  const { priorityTimeLeftSecs, priorityTimeSavedTimeMs } = player;
  if (!Number.isSafeInteger(view.priorityTime) || view.priorityTime < 1 || player.timerActive !== true ||
      !Number.isSafeInteger(priorityTimeLeftSecs) || priorityTimeLeftSecs < 0 ||
      !Number.isSafeInteger(priorityTimeSavedTimeMs) || priorityTimeSavedTimeMs < 1) return;

  // The server and companion share a host. Convert the server snapshot to a monotonic deadline.
  const ageMs = Math.max(0, Date.now() - priorityTimeSavedTimeMs);
  return performance.now() + Math.max(0, priorityTimeLeftSecs * 1_000 - ageMs);
}

function project(gameId, view, previous) {
  const priority = view.players.find(p => p.hasPriority) ??
    view.players.find(p => p.name === view.priorityPlayerName);
  return {
    gameId, myPlayerId: view.myPlayerId, turn: integer(view.turn),
    phase: string(view.phase), step: string(view.step),
    activePlayerId: string(view.activePlayerId, null), priorityPlayerId: string(priority?.playerId, null),
    myHand: zone(view.myHand), stack: zone(view.stack),
    exiles: (view.exiles ?? []).map(group => ({ id: string(group.id), cards: zone(group.cards) })),
    revealed: (view.revealed ?? []).flatMap(group => zone(group.cards)),
    combat: (view.combat ?? []).map(group => ({
      defenderId: string(group.defenderId), isBlocked: group.isBlocked === true,
      attackers: ids(group.attackers), blockers: ids(group.blockers),
    })),
    players: view.players.map(p => ({
      playerId: string(p.playerId), name: string(p.name), life: integer(p.life), hasLeft: p.hasLeft === true,
      handCount: integer(p.handCount), libraryCount: integer(p.libraryCount), counters: counters(p.counters),
      manaPool: Object.fromEntries(resources.map(key => [key, integer(p.manaPool?.[key], 0)])),
      battlefield: zone(p.battlefield), graveyard: zone(p.graveyard), exile: zone(p.exile),
      commandList: zone(p.commandList),
    })),
    commanderDamage: commanderDamage(view, previous?.commanderDamage ?? []),
  };
}

// One game and one socket stream per instance. Each GameView is a full snapshot.
export class SeatView {
  #gameId;
  #playerName;
  #seq = -1;
  #state;
  #revision = 0;
  #priorityDeadline;

  constructor(gameId, playerName) {
    this.#gameId = gameId;
    this.#playerName = playerName;
  }

  get snapshot() {
    if (this.#state) return { revision: this.#revision, ...structuredClone(this.#state) };
  }

  get revision() { return this.#revision; }
  get priorityDeadline() { return this.#priorityDeadline; }

  update(event, { confirmOnly = false } = {}) {
    if (event.type !== 'event' || event.objectId !== this.#gameId || !event.method?.startsWith('GAME_')) return;
    const view = event.data?.gameView ?? event.data;
    if (typeof view?.myPlayerId !== 'string' || !Array.isArray(view.players) ||
        !view.players.some(p => p.playerId === view.myPlayerId &&
          (this.#playerName === undefined || p.name === this.#playerName)) ||
        this.#state && view.myPlayerId !== this.#state.myPlayerId) return;
    if (confirmOnly) return isDeepStrictEqual(project(this.#gameId, view, this.#state), this.#state);
    if (Number.isSafeInteger(event.seq)) {
      if (event.seq <= this.#seq) return;
      this.#seq = event.seq;
    }
    this.#priorityDeadline = priorityDeadlineFor(view);
    const state = project(this.#gameId, view, this.#state);
    if (!isDeepStrictEqual(state, this.#state)) {
      this.#state = structuredClone(state);
      this.#revision++;
    }
    return true;
  }
}
