import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { DecisionController } from '../src/main/js/decision-controller.mjs';
import { GROQ_DECISION_MODEL } from '../src/main/js/groq-decision-client.mjs';
import { NexusSession } from '../src/main/js/nexus-session.mjs';
import { runGroqDuel } from './groq-duel.mjs';
import { createDeterministicStrategy } from './reference-bot.mjs';

const suffix = randomBytes(4).toString('hex');
const table = `T31 ensaio ${suffix}`;
const password = randomBytes(16).toString('hex');
const deck = new URL('../decks/mono-verde-simples.txt', import.meta.url);
const host = new NexusSession(`Fix${suffix}`);
const stop = new AbortController();
let attempts = 0;

async function mockGroq(_url, request) {
  const body = JSON.parse(request.body);
  const { decision, context } = JSON.parse(body.messages[1].content);
  attempts++;
  if (attempts === 3 || decision.answer !== 'alternative') {
    return new Response(null, { status: 429, headers: { 'Retry-After': '60' } });
  }
  const alternativeId = /mulligan/i.test(context.question.message) ? 'no'
    : decision.alternatives.find(({ kind }) => kind === 'object' || kind === 'target')?.id
      ?? decision.alternatives[0].id;
  return Response.json({
    model: GROQ_DECISION_MODEL,
    choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify({ alternativeId }) } }],
    usage: { prompt_tokens: 1_100, completion_tokens: 25, total_tokens: 1_125 },
  });
}

async function playSyntheticHost() {
  const player = new DecisionController(host, createDeterministicStrategy({ mode: 'no-block' }));
  for (;;) {
    try {
      const selection = await player.step();
      assert.equal(selection.accepted, true, 'O assento de teste precisa concluir por meios normais.');
    } catch (error) {
      if (error.code !== 'GAME_ENDED') throw error;
      return host.waitForResult();
    }
  }
}

try {
  await host.connect();
  const tableId = await host.createPrivateDuel(table, password, { mulliganType: 'LONDON', freeMulligans: 0 });
  await host.seat(tableId, password, deck);
  const botRun = runGroqDuel({
    session: new NexusSession(`Bot${suffix}`), table, username: `Bot${suffix}`, password, getKey: () => 'gsk_local_fixture',
    freePlanConfirmed: true, fetchImpl: mockGroq, signal: AbortSignal.any([stop.signal, AbortSignal.timeout(90_000)]),
  });
  await host.start();
  await host.joinGame();
  await host.waitForInitialView();

  const [report, hostResult] = await Promise.all([botRun, playSyntheticHost()]);
  console.log(JSON.stringify({ mode: 'synthetic_host_and_transport', ...report }));
  assert.equal(report.result?.won, !hostResult.won);
  assert.ok(report.accepted.model > 0 && report.accepted.local > 0 && report.accepted.forced > 0);
  assert.equal(report.groq.attempts, attempts);
  assert.deepEqual(report.pauses, {});
  assert.equal(report.manualBotDecisions, 0);
  assert.equal(report.cleanupConfirmed, true);
} finally {
  stop.abort();
  await host.close();
}
