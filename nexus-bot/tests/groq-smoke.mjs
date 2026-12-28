import { createGroqTransport, GROQ_DECISION_MODEL } from '../src/main/js/groq-decision-client.mjs';
import { GroqFreeQuota } from '../src/main/js/groq-free-quota.mjs';
import { createLunaController } from '../src/main/js/luna-controller.mjs';
import { runGroqNexusSeat } from './groq-nexus-seat.mjs';
import { initial, playing } from './local-session.mjs';

async function runSyntheticSeat({ quota, transport }) {
  let close;
  try {
    const { session, socket } = await playing({ after(callback) { close = callback; } });
    const bot = createLunaController(session, {
      provider: 'groq', freePlanConfirmed: true, groqQuota: quota, transport,
      notify: () => {},
    });
    socket.event('GAME_ASK', 3, {
      gameView: initial, message: 'Mulligan? Choose whether to take a new opening hand in this synthetic game.',
    });
    const started = performance.now();
    const outcome = await bot.step();
    const elapsedMs = Math.round(performance.now() - started);
    const command = socket.answers[0];
    const accepted = outcome.accepted === true && socket.answers.length === 1 &&
      command.action === 'sendPlayerBoolean' && typeof command.args.value === 'boolean';
    return { accepted, code: outcome.code, elapsedMs };
  } finally {
    await close?.();
  }
}

async function run() {
  if (process.stdin.isTTY) throw new Error('Use o executor Python com entrada sem eco.');
  let key = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) {
    key += chunk;
    if (key.length > 260) throw new Error('Credencial inválida.');
  }
  if (!key) throw new Error('Credencial indisponível.');

  const quota = new GroqFreeQuota();
  let status = null;
  let attempted = false;
  const transport = createGroqTransport({
    getKey: () => key,
    async fetchImpl(url, request) {
      if (attempted) throw new Error('O teste permite uma única consulta.');
      attempted = true;
      const response = await fetch(url, request);
      status = response.status;
      return response;
    },
  });
  try {
    const localNexus = process.argv.includes('--nexus');
    const runSeat = localNexus ? runGroqNexusSeat : runSyntheticSeat;
    const { accepted, code, elapsedMs } = await runSeat({ quota, transport });
    const { confirmedInputTokens, confirmedOutputTokens, uncertainRequests } = quota.snapshot();
    const hasUsage = attempted && uncertainRequests === 0;
    console.log(JSON.stringify({
      seat: localNexus ? 'nexus-local' : 'synthetic',
      http: status, model: accepted ? GROQ_DECISION_MODEL : null, elapsedMs, attempts: Number(attempted),
      inputTokens: hasUsage ? confirmedInputTokens : null,
      outputTokens: hasUsage ? confirmedOutputTokens : null,
      accepted: accepted === true, code: accepted ? null : code ?? 'invalid_result',
    }));
    if (!accepted) process.exitCode = 1;
  } finally {
    key = '';
  }
}

try {
  await run();
} catch (error) {
  process.exitCode = 1;
  const message = error?.message;
  const diagnostic = /^(Teste com o Nexus interrompido na etapa de (conexão|preparação da mesa|mulligan)|Encerramento da mesa de teste incerto)\.$/.test(message)
    ? message : 'O teste não pôde ser executado. Use tests/groq-smoke.py --free em um terminal interativo.';
  console.error(diagnostic);
}
