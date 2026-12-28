import { chooseTokenX, createTurnPlanner, preserveResponse } from './turn-planner.mjs';
import { createBlockGuard } from './block-guard.mjs';
import { openingInteraction, transmuteDefense } from './basic-strategy.mjs';
import { createProgressGuard } from './progress-guard.mjs';
import { AntigravityDecisionClient, AntigravityDecisionError } from './antigravity-decision-client.mjs';
import { setTimeout as delay } from 'node:timers/promises';
import { createPilotEncoder } from './pilot-encoder.mjs';
import { createMatchMemory } from './match-memory.mjs';
import { ChatGPTPlanDecisionClient, isPlanEffort } from './chatgpt-plan-decision-client.mjs';
import { ChatGPTPlanError } from './chatgpt-plan-errors.mjs';
import { decisionCommand } from './decision-answer.mjs';
import { buildDecisionContext, DECK_PLAN_LIMIT } from './decision-context.mjs';
import { DecisionController, DecisionPause, isCurrentDecision } from './decision-controller.mjs';
import { forcedDecisionAnswer, landTaxAnswer } from './forced-decision-answer.mjs';
import { createGroqTransport, GroqDecisionClient, GroqDecisionError } from './groq-decision-client.mjs';
import { LUNA_STRATEGY_INSTRUCTIONS } from './luna-strategy.mjs';
import { chooseMana, parsePayment, chooseGroupCost, paymentOptions, priorityActions, priorityAbilityChoices } from './mana-choice.mjs';
import { LUNA_DECISION_PRICING } from './match-decision-budget.mjs';
import { OpenAIDecisionClient, OpenAIDecisionError } from './openai-decision-client.mjs';
import { ConfiguredProviderError, isConfiguredProvider } from './configured-provider.mjs';

const retryDelays = new Map([['unavailable', 250], ['rate_limited', 1_000]]);
const recoverableFailures = new Set([
  'timeout', 'unavailable', 'rate_limited', 'quota_exhausted', 'budget_exhausted',
  'invalid_key', 'access_denied', 'request_rejected',
  'plan_disabled', 'confirmation_required', 'storage_failed', 'unsupported_capability', 'missing_cli', 'sign_in_required',
]);
const serverClockMarginMs = 1_000;

// One controller per seat and match. Groq requires an explicit Free plan confirmation and a private key source.
export function createLunaController(session, {
  transport, budget, maxOutputTokens, deckPlan, reasoningEffort = 'low',
  timeoutMs = 10_000, signal, notify = console.warn, failurePolicy = 'manual',
  provider = 'openai', getKey, freePlanConfirmed, groqQuota, fallbackStrategy,
  chatgptAccess, chatgptModel, chatgptWebsocket, antigravityModel, antigravityRequest, configuredProvider, study,
  preferLocal = () => false, observeSelection = () => {}, trace, allowPartialPriority = false,
} = {}) {
  const summary = study?.record.guide.piloto;
  const planOverride = summary?.length > DECK_PLAN_LIMIT
    ? summary.slice(0, DECK_PLAN_LIMIT - 1).replace(/\s+\S*$/, '') + '…'
    : summary ?? deckPlan;
  const groq = provider === 'groq';
  const chatgpt = provider === 'chatgpt-plan';
  const antigravity = provider === 'antigravity';
  const configured = isConfiguredProvider(provider);
  const DecisionError = groq ? GroqDecisionError : chatgpt ? ChatGPTPlanError :
    antigravity ? AntigravityDecisionError : configured ? ConfiguredProviderError : OpenAIDecisionError;
  if ((!configured && !['groq', 'openai', 'chatgpt-plan', 'antigravity'].includes(provider)) ||
      (configured && !configuredProvider) || (groq && freePlanConfirmed !== true) ||
      (chatgpt && (maxOutputTokens !== undefined || transport !== undefined || budget !== undefined)) ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647 ||
      signal !== undefined && !(signal instanceof AbortSignal) ||
      !['manual', 'local'].includes(failurePolicy) ||
      (fallbackStrategy !== undefined && (failurePolicy !== 'local' || typeof fallbackStrategy !== 'function')) ||
      typeof preferLocal !== 'function' || typeof observeSelection !== 'function' ||
      !(chatgpt ? isPlanEffort(reasoningEffort) : ['low', 'medium'].includes(reasoningEffort))) throw new DecisionError('invalid_request');
  const client = groq ? new GroqDecisionClient({
    transport: transport ?? createGroqTransport({ getKey }), gameId: session.gameId,
    freePlanConfirmed, quota: groqQuota, maxOutputTokens, reasoningEffort,
  }) : chatgpt ? new ChatGPTPlanDecisionClient({
    access: chatgptAccess, model: chatgptModel, gameId: session.gameId, reasoningEffort, websocket: chatgptWebsocket,
  }) : antigravity ? new AntigravityDecisionClient({
    model: antigravityModel, gameId: session.gameId, request: antigravityRequest,
  }) : configured ? configuredProvider.pilot(session.gameId) : new OpenAIDecisionClient({
    model: LUNA_DECISION_PRICING.model, instructions: LUNA_STRATEGY_INSTRUCTIONS,
    transport, budget, maxOutputTokens, reasoningEffort,
  });

  const memory = study && (chatgpt || antigravity || configured) && study.record.guide.plano
    ? createMatchMemory(study, trace) : undefined;
  const encode = memory && createPilotEncoder();
  const notes = new WeakMap();
  const modelAnswers = new WeakSet();
  const progressGuard = createProgressGuard();
  const blockGuard = createBlockGuard();
  const planner = createTurnPlanner();
  const blockTargets = new WeakMap();
  let pendingBlock;
  session.observeTable?.(planner.observe);
  async function decide(prompt, decision, history) {
    if (signal?.aborted) return new DecisionPause('cancelled');
    const view = prompt.data.gameView;
    planner.observe(view);
    const lastBlock = pendingBlock;
    pendingBlock = undefined;
    const partialPriority = allowPartialPriority && prompt.data.priorityOptionsPartial === true;
    if (decision.method === 'GAME_SELECT' && !decision.combat &&
        prompt.data.priorityOptionsComplete !== true && !partialPriority) {
      return new DecisionPause('incomplete_priority');
    }
    if (partialPriority) trace?.({ type: 'partial_priority', method: decision.method });
    decision = priorityActions(prompt, decision, trace, study?.rows);
    if (decision.method === 'GAME_CHOOSE_ABILITY' && /choose spell or ability to play/i.test(prompt.data.message) &&
        history.recent(decision.key, view).at(-1)?.method === 'GAME_SELECT') {
      decision = priorityAbilityChoices(prompt, decision);
    }
    const recovery = progressGuard(prompt, decision);
    if (recovery) {
      trace?.({ type: 'no_progress', method: decision.method, recovery });
      if (recovery === 'pause') return new DecisionPause('no_progress', 'Pergunta repetida sem progresso e sem saída segura.');
      observeSelection('local');
      return { key: decision.key, alternativeId: recovery };
    }
    const canCancel = decision.method === 'GAME_PLAY_MANA' && decision.alternatives.some(a => a.id === 'cancel');
    if (canCancel) {
      const sources = paymentOptions(prompt, decision);
      const special = decision.alternatives.find(a => a.kind === 'special');
      if (!sources.length && special) {
        trace?.({ type: 'payment_special', questionId: decision.key.questionId });
        observeSelection('local');
        return { key: decision.key, alternativeId: special.id };
      }
      if (special) sources.push(special);
      if (!sources.length) {
        trace?.({ type: 'payment_cancel', reason: 'no_source' });
        observeSelection('local');
        return { key: decision.key, alternativeId: 'cancel' };
      }
      // Keep cancellation available for a model evaluating unfamiliar costs.
      if (!study && !special) decision = { ...decision, alternatives: sources };
      else decision = { ...decision, alternatives: [...sources, decision.alternatives.find(a => a.id === 'cancel')] };
    }
    const blocked = history.unavailable(prompt.data.gameView);
    if (blocked.size && decision.method === 'GAME_SELECT' && !decision.combat) {
      decision = { ...decision, alternatives: decision.alternatives.filter(a => !blocked.has(a.value)) };
    }
    const only = decision.alternatives.length === 1 && decision.alternatives[0];
    if (partialPriority && only?.id === 'pass') {
      observeSelection('local');
      return { key: decision.key, alternativeId: 'pass' };
    }
    // Delve and other special mana payments use the seat name as the message.
    // The explicit callback has no cancel button or second legal ability.
    if (only?.kind === 'ability' && decision.method === 'GAME_CHOOSE_ABILITY') {
      const response = { key: decision.key, alternativeId: only.id };
      try { decisionCommand(decision, response); } catch { return new DecisionPause('invalid_choice'); }
      observeSelection('local');
      return response;
    }
    let mana = chooseTokenX(prompt, decision, planner.identity(view.myPlayerId)) ||
      landTaxAnswer(prompt, decision) || chooseGroupCost(prompt, decision, planOverride) ||
      decision.method === 'GAME_PLAY_MANA' && chooseMana(prompt, decision,
      planOverride ?? session.planForHand?.(prompt.data.gameView.myHand), trace, planner.identity(view.myPlayerId));
    if (mana) {
      if (canCancel) mana = preserveResponse(view, decision, parsePayment(prompt.data.message), mana,
        planner.identity(view.myPlayerId));
      decisionCommand(decision, mana);
      observeSelection('local');
      return mana;
    }
    // In multiplayer choose our own seat to start, never confuse this with targeting an opponent.
    if (decision.method === 'GAME_TARGET' && /^Select a starting player$/i.test(prompt.data.message) &&
        prompt.data.gameView.players.length > 2) {
      const own = decision.alternatives.find(a => a.kind === 'target' && a.value === decision.key.seatId);
      if (own) {
        observeSelection('local');
        return { key: decision.key, alternativeId: own.id };
      }
    }
    const forced = forcedDecisionAnswer(prompt, decision);
    if (forced) {
      try {
        decisionCommand(decision, forced);
        observeSelection('forced');
        return forced;
      } catch {
        return new DecisionPause('invalid_choice');
      }
    }
    const setupAnswer = openingInteraction(prompt, decision, planner.identity(view.myPlayerId)) ||
      transmuteDefense(prompt, decision);
    if (setupAnswer) {
      decisionCommand(decision, setupAnswer);
      observeSelection('local');
      return setupAnswer;
    }
    const { key } = decision;
    const initialClockDeadline = session.priorityDeadline ?? Infinity;
    const clockDeadline = () => Math.min(initialClockDeadline, session.priorityDeadline ?? Infinity);
    const deadline = performance.now() + timeoutMs;
    const remaining = () => Math.min(deadline, clockDeadline() - serverClockMarginMs) - performance.now();
    const timer = new AbortController();
    const stop = signal ? AbortSignal.any([signal, timer.signal]) : timer.signal;

    function localDecision(code) {
      if (!fallbackStrategy || signal?.aborted || !isCurrentDecision(session.pendingPrompt, key) ||
          performance.now() >= clockDeadline() - serverClockMarginMs) return null;
      let answer = fallbackStrategy(prompt, decision, history, forecast);
      if (answer?.alternativeId==='done' && decision.combat==='blockers') {
        answer=blockGuard(view,decision,trace,forecast?.combat) ?? answer;
      }
      if (!answer || answer instanceof DecisionPause) return null;
      try {
        decisionCommand(decision, answer);
      } catch {
        return null;
      }
      rememberBlock(answer);
      observeSelection('local', code);
      return answer;
    }

    function fail(code) {
      const safeFallback = recoverableFailures.has(code) ||
        ['incomplete_choice', 'invalid_choice', 'invalid_response', 'incomplete', 'refusal'].includes(code);
      if (safeFallback) {
        const answer = localDecision(code);
        if (answer) return answer;
        if (study && canCancel && !signal?.aborted && isCurrentDecision(session.pendingPrompt,key) &&
            performance.now() < clockDeadline()) {
          observeSelection('local',code);
          return {key, alternativeId:'cancel'};
        }
      }
      if (!recoverableFailures.has(code)) return new DecisionPause(code);
      const destination = groq ? 'ao Groq' : chatgpt ? 'ao ChatGPT' : antigravity ? 'ao Antigravity' :
        configured ? 'ao provedor ' + configuredProvider.label : 'à OpenAI';
      const reason = code === 'timeout' ? `O prazo da consulta ${destination} terminou.`
        : new DecisionError(code, configuredProvider?.label).message;
      if (failurePolicy === 'manual') return new DecisionPause(code, `${reason} Política de intervenção manual.`);
      const canPass = decision.method === 'GAME_SELECT' && !decision.combat &&
        prompt.data.gameView.priorityPlayerId === key.seatId &&
        decision.alternatives.some(({ id }) => id === 'pass') &&
        performance.now() < clockDeadline();
      if (!canPass) return new DecisionPause(code, `${reason} Estratégia local indisponível para esta pergunta.`);
      notify(`${reason} Estratégia local vai passar esta prioridade.`);
      observeSelection('local', code);
      return { key, alternativeId: 'pass' };
    }

    function interruption() {
      if (signal?.aborted) return 'cancelled';
      if (!isCurrentDecision(session.pendingPrompt, key)) return 'stale';
      // A synchronous transport or parser can return before the timeout callback runs.
      if (timer.signal.aborted || remaining() <= 0) {
        timer.abort();
        return 'timeout';
      }
    }

    let forecast;
    if (decision.method === 'GAME_SELECT' || decision.method === 'GAME_TARGET' || view.stack?.length) {
      forecast = planner.forecast(view, decision);
      if (forecast) trace?.({type:'simulation',questionId:key.questionId,
        lines:forecast.branches ?? forecast.combat?.scenarios ?? 0, opponents:forecast.risk.length,
        combat:!!forecast.combat});
    }
    // Recompute the pairing and check the new target list after an accepted blocker.
    if (lastBlock && decision.method==='GAME_TARGET' && /^Select attacker to block/i.test(prompt.data.message) &&
        view.step==='DECLARE_BLOCKERS' && view.turn===lastBlock.turn &&
        decision.alternatives.some(a=>a.kind==='target' && a.value===lastBlock.attacker) && !interruption()) {
      const response={key,alternativeId:'target:'+lastBlock.attacker};
      decisionCommand(decision,response);
      observeSelection('local');
      return response;
    }
    function rememberBlock(answer) {
      if (decision.combat!=='blockers') return;
      const pair=forecast?.combat?.pairs?.find(([id])=>'object:'+id===answer.alternativeId);
      if (pair) blockTargets.set(answer,{turn:view.turn,blocker:pair[0],attacker:pair[1]});
    }
    const combat = forecast?.combat;
    const defensiveAnswer = decision.combat === 'blockers' &&
      (combat?.commanderPressure || combat?.commanderThreat) ? blockGuard(view, decision, trace, combat)
      : decision.combat === 'attackers' && combat?.stayBack ? { key, alternativeId: 'done' } : undefined;
    if (defensiveAnswer && !interruption()) {
      decisionCommand(decision, defensiveAnswer);
      rememberBlock(defensiveAnswer);
      if (combat?.stayBack) trace?.({ type: 'hold_attack', questionId: key.questionId, crack: combat.crack });
      observeSelection('local');
      return defensiveAnswer;
    }
    if (preferLocal(prompt, decision)) {
      const answer = localDecision();
      if (answer) return answer;
    }
    if (decision.answer === 'alternative' && decision.alternatives.length === 1) return fail('incomplete_choice');

    const timeout = setTimeout(() => timer.abort(), Math.max(1, Math.ceil(remaining())));
    try {
      const stopped = interruption();
      if (stopped) return fail(stopped);
      const plan = planOverride ?? session.planForHand?.(prompt.data.gameView.myHand);
      const { context } = buildDecisionContext(prompt, { deckPlan: plan, history, currentView: session.seatView });
      if (partialPriority) context.priorityOptionsIncomplete = true;
      if (forecast) context.forecast = forecast;
      memory?.prepare(context, decision);
      const wire = encode?.(decision, context);
      for (let attempt = 1; ; attempt++) {
        const stopped = interruption();
        if (stopped) return fail(stopped);
        let answer;
        try {
          const result = await client.decide({ decision: wire?.decision ?? decision,
            context: wire?.context ?? context, signal: stop,
            onUsage: usage => trace?.({ type: 'model_usage', questionId: key.questionId, ...usage }) });
          answer = wire ? wire.restore(result.answer) : result.answer;
          if (result.note) notes.set(answer, result.note);
        } catch (error) {
          if (!(error instanceof DecisionError)) throw error;
          const stopped = interruption();
          if (stopped) return fail(stopped);
          if (provider !== 'openai') return fail(error.code);
          const waitMs = error.retryAfterMs ?? retryDelays.get(error.code);
          if (attempt === 2 || waitMs === undefined || waitMs >= remaining()) return fail(error.code);
          await delay(waitMs, undefined, { signal: stop }).catch(error => {
            if (error.name !== 'AbortError') throw error;
          });
          continue;
        }
        const interrupted = interruption();
        if (interrupted) return fail(interrupted);
        try {
          decisionCommand(decision, answer);
        } catch {
          return fail('invalid_choice');
        }
        if (answer.alternativeId === 'done' && decision.combat === 'blockers' ||
            answer.alternativeId === 'cancel' && /^Select attacker to block/i.test(prompt.data.message)) {
          const rescue = blockGuard(prompt.data.gameView, decision, trace, forecast?.combat);
          if (rescue) {
            decisionCommand(decision, rescue);
            rememberBlock(rescue);
            observeSelection('local');
            return rescue;
          }
        }
        rememberBlock(answer);
        modelAnswers.add(answer);
        observeSelection('model');
        return answer;
      }
    } finally {
      clearTimeout(timeout);
    }
  }

  const controller = new DecisionController(session, decide, notify, trace,
    answer => {
      pendingBlock=blockTargets.get(answer);
      if (modelAnswers.has(answer)) { client.commit?.(); memory?.accepted(answer, notes.get(answer)); }
    });
  controller.close = () => { session.observeTable?.(undefined); client.close?.(); };
  return controller;
}

