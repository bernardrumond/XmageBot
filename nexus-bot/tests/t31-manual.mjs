import { setTimeout as delay } from 'node:timers/promises';
import { decisionCommand } from '../src/main/js/decision-answer.mjs';
import { isCurrentDecision } from '../src/main/js/decision-controller.mjs';
import { uiText } from '../src/main/js/ui-language.mjs';

const displayText = value => typeof value === 'string'
  ? value.replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim().slice(0, 256) : '';
const fixedLabels = new Map([
  ['yes', 'Sim'], ['no', 'Não'], ['done', 'Concluir seleção'], ['pass', 'Passar prioridade'],
  ['cancel', 'Cancelar seleção'], ['special', 'Ação especial de pagamento'],
]);

function namedOptions(prompt, { decision, question }) {
  const { players, stack, myHand } = prompt.data.gameView;
  const inHand = new Set(myHand.map(card => card.id));
  const names = new Map(players.map(player => [player.playerId, player.name]));
  const publicCards = [...stack, ...players.flatMap(player =>
    [...player.battlefield, ...player.commandList, ...player.graveyard, ...player.exile])];
  for (const card of publicCards) {
    if (!card.faceDown && card.name) names.set(card.id, card.name);
  }
  const offered = prompt.data.offeredCardNames ?? {};

  return decision.alternatives.flatMap(option => {
    const { id, value } = option;
    const offeredName = !inHand.has(value) && Object.hasOwn(offered, value) ? offered[value] : undefined;
    const payment = decision.method === 'GAME_PLAY_MANA' && option.kind === 'object'
      ? (inHand.has(value) ? 'Opção de mana na mão' : 'Opção de mana oferecida pelo Nexus') : undefined;
    const label = displayText(uiText(id === 'cancel' && decision.method === 'GAME_PLAY_MANA'
      ? 'Cancelar pagamento' : fixedLabels.get(id)) ?? question.labels?.[id] ?? names.get(value) ?? offeredName ?? uiText(payment));
    if (!label) return [];
    const answer = { key: decision.key, alternativeId: id };
    try {
      decisionCommand(decision, answer);
      return [{ label, answer }];
    } catch {
      return [];
    }
  });
}

function manualAnswer(panel, input) {
  const text = input.trim();
  if (!/^-?\d+(?:[ \t]+-?\d+)*$/.test(text)) return;
  const values = text.split(/[ \t]+/).map(Number);
  const { decision, options } = panel;
  if (decision.answer === 'allocation') return { key: decision.key, values };
  if (values.length !== 1) return;
  const [value] = values;
  if (decision.answer === 'integer') return { key: decision.key, value };
  return options[value - 1]?.answer;
}

function panelFor(prompt, intervention, expired, previousAttempts, allowPartialPriority) {
  const { decision, question } = intervention;
  const info = { message: displayText(question?.message), detail: displayText(question?.detail), answer: null };
  if (!decision?.answer || !isCurrentDecision(prompt, decision.key) || expired) return { info };
  if (decision.method === 'GAME_SELECT' && !decision.combat &&
      ((prompt.data.priorityOptionsComplete !== true && !(allowPartialPriority && prompt.data.priorityOptionsPartial === true)) ||
        prompt.data.gameView.priorityPlayerId !== decision.key.seatId)) {
    return { info };
  }
  if (decision.answer === 'alternative') {
    const options = namedOptions(prompt, intervention).filter(({ answer }) =>
      !previousAttempts.has(JSON.stringify(decisionCommand(decision, answer))));
    if (!options.length) return { info };
    return { decision, options, info: { ...info, answer: 'alternative', options: options.map(({ label }) => label) } };
  }
  return { decision, info: { ...info, answer: decision.answer, limits: decision.limits,
    parts: decision.parts?.map((part, index) => ({ ...part, label: displayText(question.parts[index]) })),
  } };
}

// Only this local subprocess channel carries options. Reports contain counts and reason codes.
export function createManualIntervention(publish, { pollMs = 200, allowPartialPriority = false } = {}) {
  let nextId = 0;
  let panel;
  let submitted;

  return {
    submit({ id, input } = {}) {
      if (!panel?.decision || panel.id !== id || submitted !== undefined ||
          typeof input !== 'string' || input.length > 1600) return;
      submitted = input;
    },

    async wait(bot, session, { signal, code }) {
      let key;
      let expired;
      let notice;
      const previousAttempts = new Set();
      try {
        for (;;) {
          signal.throwIfAborted();
          if (session.gameEnded) return false;
          if (!session.connected) throw Object.assign(new Error('A ponte local fechou.'), { code: 'bridge_closed' });

          if (code === 'incomplete_priority' && bot.resumeSupersededPriority?.()) return 'resumed';
          const intervention = bot.intervention;
          const currentKey = JSON.stringify(intervention.decision?.key);
          const currentExpired = performance.now() >= (session.priorityDeadline ?? Infinity);
          if (!panel || key !== currentKey || expired !== currentExpired) {
            if (key !== currentKey) {
              previousAttempts.clear();
              notice = undefined;
            }
            key = currentKey;
            expired = currentExpired;
            submitted = undefined;
            panel = { id: ++nextId, ...panelFor(session.pendingPrompt, intervention, expired, previousAttempts, allowPartialPriority) };
            publish({ type: 'pause', id: panel.id, code, expired, notice, ...panel.info });
          }

          if (submitted !== undefined) {
            const answer = manualAnswer(panel, submitted);
            submitted = undefined;
            let command;
            try {
              command = JSON.stringify(decisionCommand(panel.decision, answer));
              if (previousAttempts.has(command)) throw new Error();
            } catch {
              notice = 'invalid';
              panel = undefined;
              continue;
            }

            const decision = panel.decision;
            panel = undefined;
            if (!isCurrentDecision(session.pendingPrompt, decision.key) ||
                performance.now() >= (session.priorityDeadline ?? Infinity)) continue;

            previousAttempts.add(command);
            publish({ type: 'submitting' });
            let result;
            try {
              result = await bot.answerManual(answer);
            } catch (error) {
              if (error.code !== 'DUPLICATE_ANSWER') throw error;
              result = { accepted: false };
            }
            if (result.accepted) return true;
            notice = 'rejected';
          }
          await delay(pollMs, undefined, { signal });
        }
      } finally {
        panel = undefined;
        submitted = undefined;
      }
    },
  };
}
