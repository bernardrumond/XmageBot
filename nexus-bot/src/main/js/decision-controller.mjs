import { decisionFromPrompt, manualDecisionFromPrompt } from './decision-contract.mjs';
import { DecisionHistory, questionData } from './decision-context.mjs';

const warning = 'Auxiliar pausado. O relógio do servidor pode continuar correndo. Aguardo intervenção manual.';

export class DecisionPause {
  constructor(code, notice) {
    this.code = code;
    this.notice = notice;
  }
}

export function isCurrentDecision(prompt, key) {
  return prompt?.objectId === key.gameId && prompt.myPlayerId === key.seatId &&
    prompt.revision === key.revision && prompt.messageId === key.questionId;
}

export class DecisionController {
  #session;
  #decide;
  #notify;
  #history = new DecisionHistory();
  #paused = null;
  #busy = false;
  #pausedPriority;

  resumeSupersededPriority() {
    const current = this.#session.pendingPrompt;
    const old = this.#pausedPriority;
    if (this.#busy || this.#paused?.code !== 'incomplete_priority' || !old || !current ||
        current.objectId !== old.gameId || current.myPlayerId !== old.seatId ||
        !(current.messageId > old.questionId)) return false;
    this.#paused = null;
    this.#pausedPriority = undefined;
    return true;
  }

  #trace;
  #accepted;
  constructor(session, decide, notify = console.warn, trace, accepted) {
    this.#accepted = accepted;
    this.#trace = trace;
    this.#session = session;
    this.#decide = decide;
    this.#notify = notify;
  }

  get intervention() {
    if (!this.#paused) return null;
    const prompt = this.#session.pendingPrompt;
    const decision = prompt ? manualDecisionFromPrompt(prompt) : null;
    const question = prompt ? questionData(prompt.data, decision) : null;
    return { paused: true, warning, decision, question, ...this.#paused };
  }

  #pause(code, notice) {
    this.#paused = code ? { code } : {};
    if (notice) this.#paused.warning = `${notice} ${warning}`;
    this.#notify(this.#paused.warning ?? warning);
    return this.intervention;
  }

  // Consume one callback. A strategy can pause with null or a DecisionPause carrying a reason.
  async step() {
    if (this.#busy) throw new Error('Decisão em andamento.');
    if (this.#paused) return this.intervention;
    this.#busy = true;
    try {
      const prompt = await this.#session.waitForPrompt();
      const decision = decisionFromPrompt(prompt);
      if (this.#trace) {
        const { turn, phase, step, players, myPlayerId } = prompt.data.gameView;
        const ids = new Set(decision.alternatives?.map(a => a.value));
        const sources = players.find(p => p.playerId === myPlayerId)?.battlefield
          .filter(c => ids.has(c.id) && !c.faceDown && !c.hideInfo)
          .map(({ id, name, tapped, cardTypes, superTypes }) => ({ id, name, tapped, cardTypes, superTypes }));
        const handOffers = decision.method === 'GAME_PLAY_MANA'
          ? prompt.data.gameView.myHand.filter(c => ids.has(c.id)).length : undefined;
        this.#trace({ type: 'question', turn, phase, step, decision, sources, handOffers,
          message: prompt.data.message?.slice(0, 300) });
      }
      if (!isCurrentDecision(this.#session.pendingPrompt, decision.key)) return this.#pause('stale');
      if (decision.mode === 'unknown') return this.#pause();
      const priority = prompt.data.gameView.priorityPlayerId;
      if (decision.method === 'GAME_SELECT' && !decision.combat && priority && priority !== decision.key.seatId) {
        return this.#pause('other_seat');
      }
      const response = await this.#decide(prompt, decision, this.#history);
      if (!isCurrentDecision(this.#session.pendingPrompt, decision.key)) return this.#pause('stale');
      if (response instanceof DecisionPause) {
        this.#pausedPriority = response.code === 'incomplete_priority' ? decision.key : undefined;
        return this.#pause(response.code, response.notice);
      }
      if (response == null) return this.#pause();
      const result = await this.#session.answerDecision(response);
      this.#trace?.({ type: 'answer', response, accepted: result.accepted, code: result.code });
      if (!result.accepted) return this.#pause(result.code);
      this.#history.record(decision, response);
      this.#accepted?.(response);
      return result;
    } finally {
      this.#busy = false;
    }
  }

  async answerManual(response) {
    if (this.#busy || !this.#paused) throw new Error('Sem intervenção disponível.');
    this.#busy = true;
    try {
      const prompt = this.#session.pendingPrompt;
      const answer = structuredClone(response);
      const result = await this.#session.answerManual(answer);
      this.#trace?.({ type: 'manual', answer, accepted: result.accepted, code: result.code });
      if (result.accepted) {
        this.#history.record(manualDecisionFromPrompt(prompt), answer);
        this.#paused = null;
        this.#pausedPriority = undefined;
      }
      return result;
    } finally {
      this.#busy = false;
    }
  }
}

// Use a local readline/promises interface. Never substitute an answer for empty input.
export async function askManual(controller, terminal) {
  const intervention = controller.intervention;
  if (!intervention) throw new Error('Auxiliar fora de pausa.');
  const { warning, question, decision } = intervention;
  const lines = [warning, question?.message, question?.detail].filter(Boolean);
  if (!decision?.answer) {
    terminal.output.write('Sem resposta validável para a pergunta atual.\n');
    return intervention;
  }
  const { key, alternatives, limits, parts } = decision;
  if (decision.answer === 'alternative') {
    alternatives.forEach((option, i) => {
      lines.push(`${i + 1}) ${question.labels?.[option.id] ?? option.id}`);
    });
    lines.push('Digite o número da opção.');
  } else {
    lines.push(`Informe ${parts ? 'parcelas separadas por espaços, com total' : 'um inteiro'} de ${limits.min} a ${limits.max}.`);
    parts?.forEach((part, i) => lines.push(`${question.parts[i]} (${part.min} a ${part.max})`));
  }
  const display = lines.map(line => line.replace(/[\p{Cc}\p{Cf}]/gu, ' ')).join('\n');
  const input = (await terminal.question(display + '\n> ')).trim();
  if (!/^-?\d+(?:\s+-?\d+)*$/.test(input)) throw new Error('Entrada manual inválida.');
  const values = input.split(/\s+/).map(Number);
  if (parts) return controller.answerManual({ key, values });
  if (values.length !== 1) throw new Error('Informe um único número.');
  const [value] = values;
  if (decision.answer === 'integer') return controller.answerManual({ key, value });
  return controller.answerManual({ key, alternativeId: alternatives[value - 1]?.id });
}
