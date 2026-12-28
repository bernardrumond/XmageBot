import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { checkAntigravityAccount } from '../src/main/js/antigravity-decision-client.mjs';
import { listChatGPTPlanModels, checkPlanModel } from '../src/main/js/chatgpt-plan-decision-client.mjs';
import { withChatGPTPlanSession } from '../src/main/js/chatgpt-plan-session.mjs';
import { MULTIPLAYER_GAME_TYPE } from '../src/main/js/commander-deck.mjs';
import { DecisionController } from '../src/main/js/decision-controller.mjs';
import { NexusSession } from '../src/main/js/nexus-session.mjs';
import { runAntigravityDuel, runChatGPTPlanDuel } from './groq-duel.mjs';
import { createDeterministicStrategy } from './reference-bot.mjs';

if (process.argv[2] !== '--confirm-existing-allowances') {
  throw new Error('Confirme o uso da franquia do ChatGPT e dos créditos existentes do Antigravity.');
}
const geminiModel = process.argv[3] ?? 'gemini-helium-low';
const chatgptModel = process.argv[4] ?? 'gpt-6-luna';
const stop = new AbortController();
const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(120_000)]);
await checkAntigravityAccount([geminiModel], signal);

await withChatGPTPlanSession(async chat => {
  const access = chat.useProfile(1, { includedUsageOnly: true });
  const catalog = await listChatGPTPlanModels(access, { signal });
  checkPlanModel(catalog, chatgptModel, 'low');
  const suffix = randomBytes(4).toString('hex');
  const table = `Teste IA ${suffix}`;
  const password = randomBytes(16).toString('hex');
  const deck = name => fileURLToPath(new URL(`../decks/${name}.txt`, import.meta.url));
  const host = new NexusSession(`Host${suffix}`, { waitMs: 15_000 });
  const games = [];
  const acknowledged = new Set();
  const failures = new Set();
  function trace(provider) {
    let selected;
    return event => {
      if (event.type === 'question') selected = undefined;
      if (event.type === 'selection') {
        selected = event.source;
        if (event.code) failures.add(`${provider}/${event.code}`);
      }
      if (event.type === 'answer' && event.accepted && selected === 'model') {
        acknowledged.add(provider);
        if (acknowledged.size === 2) stop.abort();
      }
    };
  }
  async function seat(run, options) {
    const ready = Promise.withResolvers();
    const game = run({ table, password, multiplayer: true, signal,
      onSeated: () => ready.resolve(), ...options });
    games.push(game);
    await Promise.race([ready.promise, game.then(result => {
      throw new Error(`Falha antes de ocupar a vaga (${result.stage}).`);
    })]);
  }
  try {
    await host.connect();
    const tableId = await host.createPrivateMultiplayer(table, password, { mulliganType: 'LONDON', freeMulligans: 0 });
    await host.seat(tableId, password, deck('mono-verde-simples'), { gameType: MULTIPLAYER_GAME_TYPE });
    await seat(runChatGPTPlanDuel, { access, catalog, model: chatgptModel, reasoningEffort: 'low',
      username: `GPT${suffix}`, deckSource: deck('adeline-humanos'), trace: trace('chatgpt-plan') });
    await seat(runAntigravityDuel, { model: geminiModel, username: `Gemini${suffix}`,
      deckSource: deck('ezuri-elfos'), trace: trace('antigravity') });
    await host.start();
    await host.joinGame();
    await host.waitForInitialView();
    const hostBot = new DecisionController(host, createDeterministicStrategy({ mode: 'passive' }), () => {});
    const cancelled = new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
    while (!signal.aborted) {
      try {
        const result = await Promise.race([hostBot.step(), cancelled, ...games]);
        if (!result || result.paused || result.status) break;
      } catch (error) {
        if (error.code === 'GAME_ENDED') break;
        if (error.code !== 'WAIT_TIMEOUT') throw error;
      }
    }
  } finally {
    stop.abort();
    const results = await Promise.allSettled(games);
    await host.close();
    console.log(JSON.stringify({ accepted: [...acknowledged], failures: [...failures],
      seats: results.map(result => result.status === 'fulfilled'
        ? { provider: result.value.provider, stage: result.value.stage, accepted: result.value.accepted.model,
            failures: result.value.failures, pauses: result.value.pauses }
        : { status: result.status }),
      cleanupConfirmed: results.every(result => result.status === 'fulfilled' && result.value.cleanupConfirmed) }));
  }
  if (acknowledged.size !== 2) process.exitCode = 1;
});
