// One decision describes exactly one callback, never a complete spell or attack.
// Input is the seat-scoped prompt returned by NexusSession.waitForPrompt.
function identity(prompt) {
  const { objectId: gameId, myPlayerId: seatId, revision, messageId: questionId } = prompt;
  const view = prompt.data?.gameView;
  if (prompt.type !== 'event' || !isId(prompt.method) || !isId(gameId) || !isId(seatId) ||
      !Number.isSafeInteger(revision) || revision < 1 ||
      !Number.isSafeInteger(questionId) || questionId < 1 ||
      view?.gameId !== gameId || view.myPlayerId !== seatId || view.revision !== revision) {
    throw new Error('Pergunta sem identificação consistente com a visão do assento.');
  }
  return { gameId, seatId, revision, questionId };
}

// Only the caller knows whether this callback continues the previous action.
// Keep question IDs in order, without retaining previous views or alternatives.
function sequence(key, previous) {
  if (!previous) return [key.questionId];
  const last = previous.key;
  if (last.gameId !== key.gameId || last.seatId !== key.seatId ||
      last.revision > key.revision || last.questionId >= key.questionId) {
    throw new Error('Sequência de decisões incompatível com a pergunta.');
  }
  return [...previous.sequence, key.questionId];
}

const isId = value => typeof value === 'string' && value.trim().length > 0;
const unknown = () => ({ mode: 'unknown', answer: null, alternatives: [], limits: null });

function options(mode, alternatives) {
  if (!alternatives.length) return unknown();
  return { mode, answer: 'alternative', alternatives, limits: { min: 1, max: 1 } };
}

function references(kind, ids) {
  if (!Array.isArray(ids) || !ids.every(isId)) return [];
  return [...new Set(ids)].map(value => ({ id: `${kind}:${value}`, kind, value }));
}

function bounds({ min, max } = {}) {
  return Number.isSafeInteger(min) && Number.isSafeInteger(max) && min <= max ? { min, max } : null;
}

function combatSelection(data) {
  const { message, options: metadata, gameView: { step } } = data;
  const combat = step === 'DECLARE_ATTACKERS' && message === 'Select attackers' ? 'attackers'
    : step === 'DECLARE_BLOCKERS' && message === 'Select blockers' ? 'blockers' : null;
  if (!combat) return null;
  const ids = combat === 'attackers' ? metadata?.possibleAttackers : metadata?.possibleBlockers;
  if (!Array.isArray(ids) || !ids.every(isId)) return unknown();
  return { ...options('staged', [...references('object', ids), { id: 'done', kind: 'done' }]), combat };
}

function describe(method, data) {
  switch (method) {
    case 'GAME_ASK':
      return options('explicit', [
        { id: 'yes', kind: 'boolean', value: true },
        { id: 'no', kind: 'boolean', value: false },
      ]);
    case 'GAME_TARGET': {
      if (data.flag === true && data.options?.queryType === 'PICK_ABILITY') {
        return options('explicit', references('ability', Object.keys(data.choices ?? {})));
      }
      const blockTargets = data.gameView.step === 'DECLARE_BLOCKERS' && data.flag === false &&
        /^Select attacker to block\b/i.test(data.message) && Array.isArray(data.targets) && data.targets.every(isId);
      const alternatives = references('target', data.targets ?? data.options?.possibleTargets);
      if (data.options?.['UI.right.btn.text'] === 'Done') {
        alternatives.push({ id: 'done', kind: 'done' });
      } else if (blockTargets) {
        alternatives.push({ id: 'cancel', kind: 'boolean', value: false });
      }
      const selected = data.options?.chosenTargets ?? [];
      if (!Array.isArray(selected) || !selected.every(isId)) return unknown();
      // XMage emits an explicit empty target set when the selected blocker cannot block any attacker.
      const noBlockTargets = blockTargets && data.targets.length === 0 && selected.length === 0 &&
        alternatives[0]?.id === 'cancel';
      // GameClientMessage.min/max are zero defaults on target prompts.
      return {
        ...options(/\bstarting player\b/i.test(data.message) ? 'explicit' : 'staged', alternatives),
        selectedTargetIds: [...selected], required: typeof data.flag === 'boolean' ? data.flag : null,
        ...(noBlockTargets && { noBlockTargets }),
      };
    }
    case 'GAME_SELECT':
    case 'GAME_PLAY_MANA': {
      if (method === 'GAME_SELECT') {
        const combat = combatSelection(data);
        if (combat) return combat;
      }
      const priority = /play spells and abilities|play instants and activated abilities|cast spells and activate abilities|\bpriority\b/i;
      if (method === 'GAME_SELECT' && !priority.test(data.message)) return unknown();
      const playable = data.gameView.canPlayObjects?.objects;
      const alternatives = references('object', Object.keys(playable ?? {}));
      // HumanPlayer.playManaHandling ends payment on a boolean response.
      if (method === 'GAME_PLAY_MANA' && /^Pay \{/.test(data.message ?? '')) {
        if (data.specialPayment === true) alternatives.push({ id: 'special', kind: 'special', value: 'special' });
        alternatives.push({ id: 'cancel', kind: 'boolean', value: false });
      }
      if (method === 'GAME_SELECT') {
        alternatives.push({ id: 'pass', kind: 'boolean', value: false });
      }
      return options('staged', alternatives);
    }
    case 'GAME_CHOOSE_ABILITY':
      return options('explicit', references('ability', Object.keys(data.choices ?? {})));
    case 'GAME_CHOOSE_PILE':
      return options('explicit', [1, 2].map(value => ({
        id: `pile:${value}`, kind: 'pile', value, cardIds: Object.keys(data[`cardsView${value}`] ?? {}),
      })));
    case 'GAME_CHOOSE_CHOICE': {
      const choice = data.choice;
      if (!choice || choice.specialEnabled) return unknown();
      const keys = Object.keys(choice.keyChoices ?? {});
      const values = keys.length ? keys : choice.choices;
      if (!Array.isArray(values) || !values.every(isId)) return unknown();
      return options('explicit', values.map((value, i) => ({ id: `choice:${i}`, kind: 'choice', value })));
    }
    case 'GAME_GET_AMOUNT': {
      const limits = bounds(data);
      return limits ? { mode: 'bounded', answer: 'integer', alternatives: [], limits } : unknown();
    }
    case 'GAME_GET_MULTI_AMOUNT': {
      const limits = bounds(data);
      if (!limits || !Array.isArray(data.messages) || !data.messages.length) return unknown();
      const parts = data.messages.map(item => item && bounds(item));
      if (parts.some(item => !item)) return unknown();
      if (parts.reduce((sum, part) => sum + part.min, 0) > limits.max ||
          parts.reduce((sum, part) => sum + part.max, 0) < limits.min) return unknown();
      return { mode: 'bounded', answer: 'allocation', alternatives: [], limits, parts };
    }
    // GAME_PLAY_XMANA has no numeric bounds in this bridge. Never infer 0..0.
    default:
      return unknown();
  }
}

function freeze(value) {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}

export function decisionFromPrompt(prompt, previousDecision) {
  const key = identity(prompt);
  const { method, data } = prompt;
  return freeze({ key, method, sequence: sequence(key, previousDecision), ...describe(method, data) });
}

// Only the ordinary options can be validated when a separate special button is enabled.
export function manualDecisionFromPrompt(prompt) {
  const { data } = prompt;
  if (prompt.method !== 'GAME_CHOOSE_CHOICE' || !data.choice?.specialEnabled) {
    return decisionFromPrompt(prompt);
  }
  return decisionFromPrompt({
    ...prompt, data: { ...data, choice: { ...data.choice, specialEnabled: false } },
  });
}
