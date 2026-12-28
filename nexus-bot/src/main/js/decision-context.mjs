import { isDeepStrictEqual } from 'node:util';
import { decisionFromPrompt } from './decision-contract.mjs';

const HISTORY_LIMIT = 6;
export const DECK_PLAN_LIMIT = 1200;
const cardFields = [
  'name', 'summoningSickness', 'mageObjectType', 'parentId', 'controllerId', 'manaValue', 'power', 'toughness',
  'loyalty', 'defense', 'isAbility', 'isToken', 'transformed', 'attachedTo',
  'cardTypes', 'superTypes', 'targets', 'attachments',
];
const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'", nbsp: ' ' };

function plainText(value) {
  return typeof value === 'string' ? value.replace(/<br\s*\/?\s*>/gi, '\n').replace(/<[^>]*>/g, '')
    .replace(/&(amp|lt|gt|quot|apos|#39|nbsp);/g, (_, key) => entities[key]).trim() : '';
}

function copyFields(source, fields) {
  return Object.fromEntries(fields.filter(key => source[key] !== undefined)
    .map(key => [key, structuredClone(source[key])]));
}

function alternativeReferences(decision) {
  const ids = new Set(decision.selectedTargetIds ?? []);
  for (const option of decision.alternatives) {
    if (option.kind === 'object' || option.kind === 'target') ids.add(option.value);
    for (const id of option.cardIds ?? []) ids.add(id);
  }
  return ids;
}

function cardProjector() {
  const cardText = [];
  const textIds = new Map();
  function card(source) {
    const result = copyFields(source, ['id', 'faceDown', 'tapped', 'phasedIn', 'damage', 'counters']);
    if (source.faceDown || source.hideInfo) return { ...result, faceDown: true };
    for (const [key, value] of Object.entries(copyFields(source, cardFields))) {
      if (!Array.isArray(value) || value.length) result[key] = value;
    }
    // Commander damage already has a structured field in the state.
    const rules = (source.rules ?? []).map(line => plainText(line.split(/<b>Commander<\/b>\s*did\s+\d+/i)[0]))
      .filter(Boolean);
    const text = { rules };
    if (source.manaCostLeftStr?.length) text.manaCost = [...source.manaCostLeftStr];
    if (source.manaCostRightStr?.length) text.otherManaCost = [...source.manaCostRightStr];
    if (rules.length || text.manaCost || text.otherManaCost) {
      const signature = JSON.stringify(text);
      if (!textIds.has(signature)) {
        textIds.set(signature, cardText.length);
        cardText.push(text);
      }
      result.textId = textIds.get(signature);
    }
    return result;
  }
  return { card, cardText };
}

function relevantState(view, decision, currentView) {
  const { card, cardText } = cardProjector();
  const myHand = view.myHand.map(card);
  const stack = view.stack.map(card);
  const ids = alternativeReferences(decision);
  for (const object of stack) {
    for (const id of object.targets ?? []) ids.add(id);
    if (object.parentId) ids.add(object.parentId);
  }
  const related = zone => zone.filter(object => ids.has(object.id)).map(card);
  const players = view.players.map(player => ({
    ...copyFields(player, ['playerId', 'life', 'hasLeft', 'handCount', 'libraryCount', 'counters', 'manaPool']),
    battlefield: player.battlefield.map(card), commandList: player.commandList.map(card),
    graveyardCount: player.graveyard.length, graveyard: related(player.graveyard),
    exileCount: player.exile.length, exile: related(player.exile),
  }));
  const exiles = view.exiles.map(group => ({ id: group.id, cards: related(group.cards) }))
    .filter(group => group.cards.length);
  const revealed = related(currentView?.revealed ?? []);
  return {
    ...copyFields(view, ['turn', 'phase', 'step', 'activePlayerId', 'priorityPlayerId', 'combat', 'commanderDamage']),
    myHand, stack, players, exiles, revealed, cardText,
  };
}

export function questionData(data, decision) {
  const question = {
    message: plainText(data.choice?.message || data.message || data.options?.title),
  };
  const detail = data.choice?.subMessage || data.options?.header;
  if (detail) question.detail = plainText(detail);
  if (decision.answer === 'allocation') question.parts = data.messages.map(part => plainText(part.message));
  const labels = decision.alternatives.flatMap(option => {
    let label;
    if (option.kind === 'ability') label = data.choices?.[option.value];
    if (option.kind === 'choice') label = data.choice.keyChoices?.[option.value] ?? option.value;
    return typeof label === 'string' ? [[option.id, plainText(label)]] : [];
  });
  if (labels.length) question.labels = Object.fromEntries(labels);
  return question;
}

function acceptedAnswer(decision, response) {
  if (decision.answer === 'alternative') {
    const option = decision.alternatives.find(item => item.id === response.alternativeId);
    if (option?.kind === 'target' || option?.kind === 'object') return { kind: option.kind, ref: option.value };
    if (option?.kind === 'boolean' || option?.kind === 'pile') return { kind: option.kind, value: option.value };
    if (option) return { kind: option.kind };
  }
  const inBounds = (value, limits) => Number.isSafeInteger(value) && value >= limits.min && value <= limits.max;
  if (decision.answer === 'integer' && inBounds(response.value, decision.limits)) {
    return { kind: 'integer', value: response.value };
  }
  const values = response.values;
  if (decision.answer === 'allocation' && Array.isArray(values) && values.length === decision.parts.length &&
      decision.parts.every((part, index) => inBounds(values[index], part)) &&
      inBounds(values.reduce((sum, value) => sum + value, 0), decision.limits)) {
    return { kind: 'allocation', values: [...values] };
  }
  throw new Error('Resposta incompatível com o histórico da decisão.');
}

export class DecisionHistory {
  #entries = [];
  #paymentSource;
  #cancelled = new Set();
  #step;

  unavailable(view) {
    const step = JSON.stringify([view.turn, view.step, view.activePlayerId]);
    if (this.#step !== step) {
      this.#step = step;
      this.#cancelled.clear();
      this.#paymentSource = undefined;
    }
    return this.#cancelled;
  }

  // Record only once the controller confirms the answer was accepted.
  record(decision, response) {
    const key = decision.key;
    const last = this.#entries.at(-1)?.key;
    if (!isDeepStrictEqual(key, response?.key) || last && (key.gameId !== last.gameId ||
        key.seatId !== last.seatId || key.revision < last.revision || key.questionId <= last.questionId)) {
      throw new Error('Resposta fora da sequência do histórico da partida.');
    }
    const answer = acceptedAnswer(decision, response);
    if (decision.method === 'GAME_SELECT') this.#paymentSource = answer.ref;
    if (decision.method === 'GAME_PLAY_MANA' && response.alternativeId === 'cancel' && this.#paymentSource)
      this.#cancelled.add(this.#paymentSource);
    this.#entries.push({ key: { ...key }, method: decision.method, answer });
    if (this.#entries.length > HISTORY_LIMIT) this.#entries.shift();
  }

  recent(key, state) {
    const visible = new Set(state.players.map(player => player.playerId));
    const zones = [state.myHand, state.stack, ...state.exiles.map(group => group.cards),
      ...state.players.flatMap(player => [player.battlefield, player.commandList, player.graveyard, player.exile])];
    for (const object of zones.flat()) {
      if (!object.faceDown) visible.add(object.id);
    }
    return this.#entries.filter(({ key: past }) => past.gameId === key.gameId && past.seatId === key.seatId &&
      past.revision <= key.revision && past.questionId < key.questionId)
      .map(({ key: past, method, answer }) => {
        const { ref, ...result } = answer;
        if (visible.has(ref)) result.ref = ref;
        return { questionId: past.questionId, method, answer: structuredClone(result) };
      });
  }
}

// Use prompts from NexusSession and, when needed, its current seatView from the same revision.
export function buildDecisionContext(prompt, { deckPlan, previousDecision, history, currentView } = {}) {
  if (deckPlan !== undefined && (typeof deckPlan !== 'string' || deckPlan.length > DECK_PLAN_LIMIT)) {
    throw new Error(`Informe um resumo do plano do deck com até ${DECK_PLAN_LIMIT} caracteres.`);
  }
  if (history !== undefined && !(history instanceof DecisionHistory)) {
    throw new Error('Informe um histórico de decisões do assento.');
  }
  const decision = decisionFromPrompt(prompt, previousDecision);
  const { key } = decision;
  if (currentView && (currentView.gameId !== key.gameId || currentView.myPlayerId !== key.seatId ||
      currentView.revision !== key.revision)) {
    throw new Error('A visão atual do assento diverge da revisão da pergunta.');
  }
  const state = relevantState(prompt.data.gameView, decision, currentView);
  const context = { state, question: questionData(prompt.data, decision), history: history?.recent(key, state) ?? [] };
  if (deckPlan?.trim()) context.deckPlan = deckPlan.trim();
  return { decision, context };
}
