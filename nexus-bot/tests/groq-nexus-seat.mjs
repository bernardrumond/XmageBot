import { randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { decisionFromPrompt } from '../src/main/js/decision-contract.mjs';
import { createLunaController } from '../src/main/js/luna-controller.mjs';
import { NexusSession } from '../src/main/js/nexus-session.mjs';

const deck = new URL('../decks/mono-verde-simples.txt', import.meta.url);
const waitMs = 12_000;

async function mulliganPrompt(session, signal) {
  const deadline = performance.now() + waitMs;
  while (!signal.aborted && performance.now() < deadline) {
    // Reading pendingPrompt leaves the callback available to the decision controller.
    const prompt = session.pendingPrompt;
    if (!prompt) {
      await delay(25);
      continue;
    }
    const { method, data } = prompt;
    const decision = decisionFromPrompt(prompt);
    if (method === 'GAME_ASK' && /\bmulligan\b/i.test(data.message)) return decision;
    if (method !== 'GAME_TARGET' || !/\bstarting player\b/i.test(data.message)) {
      throw new Error('O Nexus apresentou uma escolha inesperada durante a preparação.');
    }
    const ownTarget = decision.alternatives.find(option => option.value === decision.key.seatId);
    if (!ownTarget) throw new Error('O Nexus não ofereceu um jogador inicial válido.');
    const selected = await session.answerDecision({ key: decision.key, alternativeId: ownTarget.id });
    if (!selected.accepted) throw new Error('O Nexus recusou a escolha local do jogador inicial.');
  }
  if (!signal.aborted) throw new Error('O Nexus não apresentou o mulligan dentro do prazo.');
}

export async function runGroqNexusSeat({ quota, transport }) {
  const suffix = randomBytes(4).toString('hex');
  const name = `Groq teste ${suffix}`;
  const password = randomBytes(16).toString('hex');
  const host = new NexusSession(`GroqA${suffix}`, { waitMs });
  const peer = new NexusSession(`GroqB${suffix}`, { waitMs });
  const stop = new AbortController();
  let outcome;
  let elapsedMs;
  let stage = 'conexão';
  let failure;
  try {
    await Promise.all([host.connect(), peer.connect()]);
    stage = 'preparação da mesa';
    const tableId = await host.createPrivateDuel(name, password, { mulliganType: 'LONDON', freeMulligans: 0 });
    await host.seat(tableId, password, deck);
    if (await peer.findPrivateDuel(name) !== tableId) throw new Error('Mesa de teste divergente.');
    await peer.seat(tableId, password, deck);
    await host.start();
    await Promise.all([host.joinGame(), peer.joinGame()]);
    await Promise.all([host.waitForInitialView(), peer.waitForInitialView()]);

    stage = 'mulligan';
    const bot = createLunaController(host, {
      provider: 'groq', freePlanConfirmed: true, groqQuota: quota, transport,
      signal: stop.signal, notify: () => {},
    });
    const peerRun = (async () => {
      const decision = await mulliganPrompt(peer, stop.signal);
      if (!decision || stop.signal.aborted) return;
      const kept = await peer.answerDecision({ key: decision.key, alternativeId: 'no' });
      if (!kept.accepted) throw new Error('O Nexus recusou a resposta local de mulligan.');
    })();
    const hostRun = (async () => {
      const decision = await mulliganPrompt(host, stop.signal);
      if (!decision || stop.signal.aborted) return;
      const started = performance.now();
      const result = await bot.step();
      elapsedMs = Math.round(performance.now() - started);
      return result;
    })();
    outcome = await Promise.race([hostRun, peerRun.then(() => hostRun)]);
  } catch {
    failure = new Error(`Teste com o Nexus interrompido na etapa de ${stage}.`);
  } finally {
    stop.abort();
    const closing = await Promise.allSettled([host.close(), peer.close()]);
    if (closing.some(item => item.status === 'rejected')) failure ??= new Error('Encerramento da mesa de teste incerto.');
  }
  if (failure) throw failure;
  return { accepted: outcome.accepted, code: outcome.code, elapsedMs };
}
