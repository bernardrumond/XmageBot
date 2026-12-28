// Independent seats share only the account session and its usage limits.
import { checkPlanModel, listChatGPTPlanModels } from '../src/main/js/chatgpt-plan-decision-client.mjs';
import { AntigravityDecisionError, checkAntigravityAccount } from '../src/main/js/antigravity-decision-client.mjs';
import { ChatGPTPlanError } from '../src/main/js/chatgpt-plan-errors.mjs';
import { createInterface } from 'node:readline';
import { readFile } from 'node:fs/promises';
import { preparedDeck } from '../src/main/js/deck-guide.mjs';
import { withChatGPTPlanSession } from '../src/main/js/chatgpt-plan-session.mjs';
import { runAntigravityDuel, runChatGPTPlanDuel, runConfiguredDuel } from './groq-duel.mjs';
import { ConfiguredProviderError, createConfiguredProvider, isConfiguredProvider } from '../src/main/js/configured-provider.mjs';
import { createManualIntervention } from './t31-manual.mjs';
import { uiText } from '../src/main/js/ui-language.mjs';

import { matchLog } from '../src/main/js/match-log.mjs';
import { basename } from 'node:path';
const stop = new AbortController();
let requireFullLog = false;
const log = matchLog(() => {
  const message = requireFullLog ? 'Falha no log local. A gravação ficou incompleta.' : 'Falha no log local. A sessão continua.';
  console.log(JSON.stringify({ type: 'error', message: uiText(message) }));
  if (requireFullLog) stop.abort();
});
const emit = event => {
  log({ ...event, bot: event.bot === undefined ? undefined : event.bot + 1 });
  const message = event.type === 'pause' ? event.message : uiText(event.message);
  console.log(JSON.stringify({ ...event, message }));
};
const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
const lines = input[Symbol.asyncIterator]();
try {
  const fromFile = process.argv[2] === '--config' && process.argv[3];
  const configText = fromFile
    ? await readFile(process.argv[3], 'utf8') : (await lines.next()).value;
  const config = JSON.parse(configText);
  requireFullLog = config.hostBots === true || config.fullLog === true;
  if (typeof config.table !== 'string' || !config.table.trim() ||
      typeof config.password !== 'string' || !config.password || config.password.length > 260 ||
      !Array.isArray(config.bots) || config.bots.length < 1 || config.bots.length > 7 ||
      (config.hostBots === true ? (config.multiplayer === false ? config.bots.length !== (config.humanOpponent === true ? 1 : 2) : config.bots.length < 3) :
        config.multiplayer === false && config.bots.length !== 1) ||
      new Set(config.bots.map(bot => bot.name.toLowerCase())).size !== config.bots.length ||
      config.bots.some(bot => !/^[a-zA-Z0-9_]{1,14}$/.test(bot.name) ||
        !['chatgpt-plan', 'antigravity'].includes(bot.provider ?? 'chatgpt-plan') && !isConfiguredProvider(bot.provider) ||
        typeof bot.deck !== 'string' || !bot.deck || typeof bot.model !== 'string' || !bot.model)) {
    throw new Error('Configuração inválida.');
  }
  const chatgpt = config.bots.filter(bot => (bot.provider ?? 'chatgpt-plan') === 'chatgpt-plan');
  const antigravity = config.bots.filter(bot => bot.provider === 'antigravity');
  const configured = new Map();
  for (const bot of config.bots.filter(bot => isConfiguredProvider(bot.provider))) {
    if (fromFile || config.apiConfirmed !== true) throw new ConfiguredProviderError('invalid_request');
    configured.set(bot, createConfiguredProvider(bot));
  }
  if (chatgpt.length && config.confirmed !== true || antigravity.length && config.antigravityConfirmed !== true) {
    throw new AntigravityDecisionError('invalid_request');
  }
  const studies = await Promise.all(config.bots.map(bot => preparedDeck(bot.deck).catch(() => null)));
  const missing = studies.flatMap((s,i) => s ? [] : [i + 1]);
  if (missing.length) {
    emit({ type: 'error', message: 'Falta o guia do deck da partida para os bots ' + missing.join(', ') +
      '. Em Aprender um deck, selecione a mesma lista e use Gerar guia. As vagas continuam livres.' });
    process.exitCode = 1;
  } else {
    log({ type: 'match_setup', table: config.table, seats: config.bots.length,
      multiplayer: config.multiplayer ?? true, spectatorsAllowed: config.hostBots === true, chatgptTransport: config.chatgptWebsocket === true ? 'websocket' : 'http' });
    const manuals = config.bots.map((bot, index) => createManualIntervention(event => emit({ ...event, bot: index }), {
      allowPartialPriority: true,
    }));
    void (async () => {
      try {
        for await (const line of lines) {
          if (line.length > 2500) continue;
          let cmd; try { cmd = JSON.parse(line); } catch { continue; }
          if (cmd.type === 'cancel') stop.abort();
          if (cmd.type === 'answer' && Number.isInteger(cmd.bot)) manuals[cmd.bot]?.submit(cmd);
        }
      } catch { stop.abort(); }
    })();
    if (antigravity.length) await checkAntigravityAccount(antigravity.map(bot => bot.model), stop.signal);
    const run = async chat => {
      const access = chat?.useProfile(1, { includedUsageOnly: true });
      const catalog = access && await listChatGPTPlanModels(access, { signal: stop.signal });
      for (const bot of chatgpt) checkPlanModel(catalog, bot.model, bot.reasoningEffort);
      config.bots.forEach(({ provider = 'chatgpt-plan', model, deck, reasoningEffort }, i) =>
        log({ type: 'setup', bot: i + 1, provider, model, reasoningEffort, deck: basename(deck),
          deckId: studies[i].record.id, commanders: studies[i].deck.commanders.map(c => c.cardName) }));
      const startHost = Promise.withResolvers();
      const make = (bot, index, onSeated) => {
        const provider = bot.provider ?? 'chatgpt-plan';
        const notices = new Set();
        const options = {
          trace(event) {
            log({ ...event, bot: index + 1, provider });
            const kind = event.type === 'failure' ? 'stopped' :
              event.type === 'selection' && event.source === 'local' && event.code ? 'fallback' :
              event.type === 'answer' && event.accepted === false ? 'rejected' : undefined;
            if (!kind || event.code === 'cancelled') return;
            const key = JSON.stringify([kind, event.code, event.stage]);
            if (notices.has(key)) return;
            notices.add(key);
            console.log(JSON.stringify({ type: 'match_notice', bot: index, kind, code: event.code, stage: event.stage }));
          },
          gameTrace: requireFullLog ? event => log({ ...event, bot: index + 1, provider }) : undefined,
          allowPartialPriority: true,
          hostSeats: config.hostBots === true && index === 0 ? (config.humanOpponent === true ? 2 : config.bots.length) : undefined,
          waitForStart: config.hostBots === true && index === 0 ? () => startHost.promise : undefined,
          table: config.table, username: bot.name, password: config.password, deckSource: bot.deck,
          study: studies[index], model: bot.model, multiplayer: config.multiplayer ?? true,
          signal: stop.signal, onSeated, manual: manuals[index], chatgptWebsocket: config.chatgptWebsocket === true,
          progress: message => emit({ type: 'status', bot: index, message }),
        };
        if (configured.has(bot)) return runConfiguredDuel({ ...options, provider, configuredProvider: configured.get(bot) });
        return provider === 'antigravity' ? runAntigravityDuel(options) :
          runChatGPTPlanDuel({ ...options, reasoningEffort: bot.reasoningEffort, catalog, access });
      };
      const running = [];
      try {
        let host;
        emit({ type: 'log', path: log.path });
        for (const [bot, options] of config.bots.entries()) {
          stop.signal.throwIfAborted();
          const ready = Promise.withResolvers();
          const game = make(options, bot, session => ready.resolve(session));
          running.push(game);
          const seated = await Promise.race([ready.promise, game.then(() => false)]);
          if (!seated) {
            throw new Error('Falha ao ocupar a mesa.');
          }
          if (bot === 0) host = seated;
        }
        if (config.hostBots === true) {
          for (;;) {
            stop.signal.throwIfAborted();
            try { await host.start(); break; }
            catch (error) {
              if (config.humanOpponent !== true || error.code !== 'WAIT_TIMEOUT') throw error;
            }
          }
          startHost.resolve();
          emit({ type: 'spectate', table: config.table, message: 'Mesa iniciada. Disponível para espectadores.' });
        }
        await Promise.all(running.map(async (game, bot) => {
          const result = await game;
          log({ type: 'bot_summary', bot: bot + 1, provider: result.provider, accepted: result.accepted,
            status: result.status, result: result.result, failures: result.failures, pauses: result.pauses });
          emit({ type: 'finished', bot, provider: result.provider, status: result.status,
            cleanupConfirmed: result.cleanupConfirmed, modelDecisions: result.accepted.model });
        }));
      } finally {
        stop.abort();
        startHost.resolve();
        await Promise.allSettled(running);
      }
    };
    if (chatgpt.length) await withChatGPTPlanSession(run);
    else await run();
  }
} catch (error) {
  emit({ type: 'error', message: error instanceof ChatGPTPlanError || error instanceof AntigravityDecisionError ||
    error instanceof ConfiguredProviderError
    ? error.message : 'Não foi possível concluir a sessão multijogador. Confira a mesa e os baralhos.' });
  process.exitCode = 1;
} finally {
  stop.abort(); input.close(); process.stdin.pause();
}
