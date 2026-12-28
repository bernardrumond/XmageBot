import { randomBytes } from 'node:crypto';
import { preparedDeck } from '../src/main/js/deck-guide.mjs';
import { basicStrategy } from '../src/main/js/basic-strategy.mjs';
import { mkdir, writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { listChatGPTPlanModels, checkPlanModel } from '../src/main/js/chatgpt-plan-decision-client.mjs';
import { ChatGPTPlanError } from '../src/main/js/chatgpt-plan-errors.mjs';
import { withChatGPTPlanSession } from '../src/main/js/chatgpt-plan-session.mjs';
import { createGroqTransport, GROQ_DECISION_MODEL } from '../src/main/js/groq-decision-client.mjs';
import { GroqFreeQuota } from '../src/main/js/groq-free-quota.mjs';
import { createLunaController } from '../src/main/js/luna-controller.mjs';
import { AntigravityMatchSession } from '../src/main/js/antigravity-decision-client.mjs';
import { NexusSession } from '../src/main/js/nexus-session.mjs';
import { createDeterministicStrategy } from './reference-bot.mjs';
import { createManualIntervention } from './t31-manual.mjs';
import { MULTIPLAYER_GAME_TYPE } from '../src/main/js/commander-deck.mjs';

const deck = new URL('../decks/mono-verde-simples.txt', import.meta.url);
const retryWaitMs = 15_000;
const defaultLobbyTimeoutMs = 10 * 60_000;

function count(counts, name) {
  counts[name] = (counts[name] ?? 0) + 1;
}

function reason(code) {
  return /^[A-Za-z_]{1,45}$/.test(code ?? '') ? code : 'unknown';
}

async function waitAgain(operation, signal) {
  while (true) {
    signal.throwIfAborted();
    try {
      return await operation();
    } catch (error) {
      if (error.code !== 'WAIT_TIMEOUT') throw error;
    }
  }
}

function latencyStats(values) {
  if (!values.length) return { medianMs: null, p95Ms: null };
  const sorted = values.slice().sort((a, b) => a - b);
  const center = (sorted.length - 1) / 2;
  return {
    medianMs: Math.round((sorted[Math.floor(center)] + sorted[Math.ceil(center)]) / 2),
    p95Ms: sorted[Math.ceil(sorted.length * 0.95) - 1],
  };
}

function recordGroq(getKey, fetchImpl) {
  const attempts = [];
  const transport = createGroqTransport({
    getKey,
    async fetchImpl(url, request) {
      const started = performance.now();
      const attempt = { status: null, elapsedMs: null };
      attempts.push(attempt);
      const finish = () => { attempt.elapsedMs = Math.round(performance.now() - started); };
      let response;
      try {
        response = await fetchImpl(url, request);
        attempt.status = response.status;
      } catch (error) {
        finish();
        throw error;
      }
      if (!response.ok) {
        finish();
        return response;
      }
      return {
        status: response.status,
        async json() {
          try {
            return await response.json();
          } finally {
            finish();
          }
        },
      };
    },
  });
  return {
    transport,
    metrics() {
      const http = {};
      for (const { status } of attempts) count(http, status ?? 'no_response');
      const completed = attempts.map(attempt => attempt.elapsedMs).filter(Number.isFinite);
      return { attempts: attempts.length, http, timedAttempts: completed.length, ...latencyStats(completed) };
    },
  };
}

function equivalentBasicMana(prompt, decision) {
  if (decision.method !== 'GAME_PLAY_MANA') return false;
  const view = prompt.data.gameView;
  const self = view.players.find(player => player.playerId === view.myPlayerId);
  const sources = decision.alternatives.filter(option => option.kind === 'object');
  return sources.length > 0 && sources.every(({ value }) => self?.battlefield.some(card =>
    card.id === value && card.name === 'Forest' && card.cardTypes.includes('LAND') &&
    card.superTypes?.includes('BASIC') && !card.tapped));
}

export async function runGroqDuel({ getKey, fetchImpl = fetch, freePlanConfirmed, ...options } = {}) {
  if (freePlanConfirmed !== true) throw new Error('A confirmação Groq Free é obrigatória.');
  const quota = new GroqFreeQuota();
  const { transport, metrics } = recordGroq(getKey, fetchImpl);
  return runNexusDuel({ ...options,
    controllerOptions: { provider: 'groq', freePlanConfirmed, groqQuota: quota, transport },
    providerReport() {
      const { confirmedInputTokens, confirmedOutputTokens, uncertainRequests } = quota.snapshot();
      return { provider: 'groq', model: GROQ_DECISION_MODEL, freePlanConfirmed,
        groq: { ...metrics(), confirmedInputTokens, confirmedOutputTokens, uncertainRequests } };
    },
  });
}

export async function runChatGPTPlanDuel({ access, model, reasoningEffort, catalog, ...options } = {}) {
  const models = catalog ?? await listChatGPTPlanModels(access, { signal: options.signal });
  checkPlanModel(models, model, reasoningEffort);
  let attempts = 0;
  const chatgptAccess = { ...access, fetch(url, request) {
    if (request.method === 'POST') attempts++;
    return access.fetch(url, request);
  } };
  return runNexusDuel({ ...options,
    controllerOptions: { provider: 'chatgpt-plan', chatgptAccess, chatgptModel: model, chatgptWebsocket: options.chatgptWebsocket === true, reasoningEffort: reasoningEffort ?? 'low' },
    providerReport: () => ({ provider: 'chatgpt-plan', model, chatgptPlan: { attempts } }),
  });
}

export async function runAntigravityDuel({ model, request, ...options }) {
  const modelSession = request ? undefined : new AntigravityMatchSession(model);
  try {
    return await runNexusDuel({ ...options,
      controllerOptions: {
        provider: 'antigravity', antigravityModel: model, timeoutMs: 35_000,
        antigravityRequest: request ?? (turn => modelSession.request(turn)),
      },
      providerReport: () => ({ provider: 'antigravity', model }),
    });
  } finally {
    await modelSession?.close();
  }
}

export function runConfiguredDuel({ provider, model, configuredProvider, ...options }) {
  return runNexusDuel({ ...options,
    controllerOptions: { provider, configuredProvider, timeoutMs: 35_000 },
    providerReport: () => ({ provider, model }),
  });
}

async function runNexusDuel({ table, username, password, controllerOptions, providerReport,
  signal = new AbortController().signal, progress = () => {}, trace,
  lobbyTimeoutMs = defaultLobbyTimeoutMs, manual, session, deckSource = deck, study, multiplayer = false, onSeated = () => {},
  hostSeats, waitForStart, gameTrace, allowPartialPriority = false,
} = {}) {
  if (!session && !study) study = await preparedDeck(deckSource);
  session ??= new NexusSession(username, { waitMs: retryWaitMs, gameTrace });
  const lobbySignal = AbortSignal.any([signal, AbortSignal.timeout(lobbyTimeoutMs)]);
  const accepted = { model: 0, forced: 0, local: 0 };
  const strategicMethods = {};
  const failures = {};
  const pauses = {};
  let manualBotDecisions = 0;
  let selected;
  let bot;
  let stage = 'connect';
  let started;
  let ended;
  let result;
  let status = 'incomplete';
  let cleanupConfirmed = true;
  const startedAt = new Date().toISOString();

  try {
    signal.throwIfAborted();
    await session.connect();
    stage = 'find_table';
    const tableOptions = { mulliganType: 'LONDON', freeMulligans: 1, spectatorsAllowed: true, seats: hostSeats };
    const tableId = hostSeats ? await (multiplayer ? session.createPrivateMultiplayer(table, password, tableOptions) :
      session.createPrivateDuel(table, password, tableOptions)) :
      await waitAgain(() => multiplayer ? session.findPrivateMultiplayer(table) : session.findPrivateDuel(table), lobbySignal);
    stage = 'join_table';
    await session.seat(tableId, password, study?.deck ?? deckSource, multiplayer ? { gameType: MULTIPLAYER_GAME_TYPE } : undefined);
    onSeated(session);
    stage = 'start';
    progress(multiplayer ? 'O bot entrou. Aguarde todas as vagas no Nexus antes de iniciar.'
      : 'O assento do bot entrou. Aguarde 2/2 no Nexus e inicie a partida.');
    if (waitForStart) await waitForStart();
    await waitAgain(() => session.joinGame(), lobbySignal);
    started = performance.now();
    stage = 'initial_view';
    await session.waitForInitialView();

    stage = 'play';
    progress('Partida iniciada. Você joga no Nexus. O executor registra as métricas do bot.');
    bot = createLunaController(session, {
      ...controllerOptions, study, signal, trace, allowPartialPriority,
      ...(study && (controllerOptions.configuredProvider || ['chatgpt-plan', 'antigravity'].includes(controllerOptions.provider)) ? {
        failurePolicy: 'local', fallbackStrategy: basicStrategy(study),
      } : multiplayer || resolve(deckSource instanceof URL ? fileURLToPath(deckSource) : deckSource) !== resolve(fileURLToPath(deck)) ? { failurePolicy: 'manual' } : {
        failurePolicy: 'local', fallbackStrategy: createDeterministicStrategy(), preferLocal: equivalentBasicMana,
      }), notify: () => {},
      observeSelection(source, code) {
        trace?.({ type: 'selection', source, code });
        if (code) count(failures, reason(code));
        selected = { source, method: session.pendingPrompt?.method };
      },
    });

    while (!signal.aborted) {
      selected = null;
      let outcome;
      try {
        outcome = await waitAgain(() => bot.step(), signal);
      } catch (error) {
        if (error.code === 'GAME_ENDED') break;
        throw error;
      }
      if (outcome.paused) {
        if (signal.aborted) break;
        const code = reason(outcome.code);
        count(pauses, code);
        if (outcome.code && !selected) count(failures, reason(outcome.code));
        if (!manual) {
          progress(`Bot pausado (${code}). O relógio do Nexus pode continuar correndo.`);
          break;
        }
        const intervention = await manual.wait(bot, session, { signal, code });
        if (!intervention) break;
        if (intervention === 'resumed') {
          progress('O Nexus avançou para outra pergunta. O bot retomou a partida.');
          continue;
        }
        manualBotDecisions++;
        progress('A ponte aceitou a intervenção. O bot retomou a partida.');
        continue;
      }
      if (outcome.accepted && selected) {
        accepted[selected.source]++;
        if (selected.source === 'model') count(strategicMethods, reason(selected.method));
      }
    }

    stage = 'result';
    result = await waitAgain(() => session.waitForResult(), signal);
    ended = performance.now();
    status = result.won ? 'bot_win' : 'opponent_win';
  } catch (error) {
    if (started !== undefined) ended = performance.now();
    const failure = signal.aborted ? 'cancelled' : lobbySignal.aborted && started === undefined
      ? 'lobby_timeout' : reason(error.code ?? stage);
    trace?.({ type: 'failure', stage, code: failure });
    count(failures, failure);
    progress(stage === 'connect' && error.message === 'O nome informado já tem uma sessão na ponte.'
      ? 'Nome do bot já está em uso. Reabra a janela para gerar um nome novo.'
      : `Ensaio interrompido na etapa ${stage}.`);
  } finally {
    bot?.close?.();
    try {
      await session.close();
    } catch {
      cleanupConfirmed = false;
      count(failures, 'cleanup');
    }
  }

  return {
    startedAt, status, stage, durationMs: started === undefined ? null : Math.round(ended - started),
    result, node: process.version, botDeck: deckSource instanceof URL ? fileURLToPath(deckSource) : deckSource, ...providerReport(), reasoningEffort: controllerOptions.reasoningEffort ?? 'low',
    accepted, strategicMethods, manualBotDecisions, failures, pauses, cleanupConfirmed,
  };
}

async function main() {
  const args = process.argv.slice(2);
  let deckSource;
  const deckIndex = args.indexOf('--deck');
  if (deckIndex !== -1) {
    if (deckIndex !== args.length - 2 || !args[deckIndex + 1]) throw new Error('Deck inválido.');
    deckSource = args[deckIndex + 1];
    args.splice(deckIndex, 2);
  }
  const [confirmation, table, username, mode, ...extra] = args;
  const interactive = mode === '--interactive';
  const chatgpt = confirmation === '--included-usage-only';
  const [profile, model] = extra;
  if (process.stdin.isTTY || !table || !username || (chatgpt
    ? (!interactive && mode !== '--terminal') || extra.length !== 2 || !/^[1-9]\d{0,5}$/.test(profile) || !model
    : confirmation !== '--free' || mode !== undefined && !interactive || extra.length)) {
    throw new Error('Use o executor groq-duel.py ou groq-duel-gui.py.');
  }
  const terminal = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const lines = terminal[Symbol.asyncIterator]();
  const stop = new AbortController();
  const cancel = () => stop.abort();
  let key;
  let password;
  try {
    ({ value: key } = await lines.next());
    ({ value: password } = await lines.next());
    if ((chatgpt ? key !== '' : !/^gsk_[A-Za-z0-9_-]{1,256}$/.test(key)) || !password || password.length > 260 ||
        (!interactive && !(await lines.next()).done)) throw new Error('Entrada privada inválida.');

    const reportDir = new URL('../build/', import.meta.url);
    await mkdir(reportDir, { recursive: true });
    const report = new URL(`t31-${randomBytes(6).toString('hex')}.json`, reportDir);
    const emit = event => console.log(JSON.stringify(event));
    const manual = interactive ? createManualIntervention(emit) : undefined;
    const progress = interactive ? message => emit({ type: 'status', message }) : console.log;
    process.once('SIGINT', cancel);
    if (manual) void receiveInterventions(lines, manual, cancel);
    const study = await preparedDeck(deckSource ?? deck).catch(() => null);
    if (!study) {
      const message = 'Use “Ensinar a IA” no Iniciar Bots para preparar esta lista antes da partida.';
      if (interactive) emit({ type: 'error', message });
      else console.error(message);
      process.exitCode = 1;
      return;
    }
    const options = { study, table, username, password, signal: stop.signal, progress, manual, ...(deckSource && { deckSource }) };
    const result = chatgpt ? await withChatGPTPlanSession(chat => {
      const access = chat.useProfile(Number(profile), { includedUsageOnly: true });
      progress(`Usando o plano ChatGPT · ${access.account.label}.`);
      return runChatGPTPlanDuel({ ...options, access, model });
    }) : await runGroqDuel({ ...options, getKey: () => key, freePlanConfirmed: true });
    await writeFile(report, JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
    if (interactive) {
      emit({ type: 'finished', status: result.status, modelDecisions: result.accepted.model });
    } else {
      console.log(`Relatório local: ${fileURLToPath(report)}`);
      console.log(JSON.stringify(result));
    }
    if (result.status === 'incomplete' || result.accepted.model === 0) process.exitCode = 1;
  } finally {
    key = undefined;
    password = undefined;
    terminal.close();
    process.stdin.pause();
    process.removeListener('SIGINT', cancel);
  }
}

async function receiveInterventions(lines, manual, cancel) {
  try {
    for await (const line of lines) {
      if (line.length > 1800) continue;
      let command;
      try {
        command = JSON.parse(line);
      } catch {
        continue;
      }
      if (command?.type === 'answer') manual.submit(command);
      if (command?.type === 'cancel') {
        cancel();
        return;
      }
    }
  } catch {
    // A lost UI channel doesn't choose an answer or abandon the seat.
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    await main();
  } catch (error) {
    const message = error instanceof ChatGPTPlanError ? error.message
      : 'Executor T31 indisponível. Confira a entrada privada e a pasta local de relatórios.';
    if (process.argv.includes('--interactive')) console.log(JSON.stringify({ type: 'error', message }));
    else console.error(message);
    process.exitCode = 1;
  }
}
