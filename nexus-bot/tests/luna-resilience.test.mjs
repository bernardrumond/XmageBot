import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { createLunaController } from '../src/main/js/luna-controller.mjs';
import { MatchDecisionBudget } from '../src/main/js/match-decision-budget.mjs';
import { initial, playing } from './local-session.mjs';

const landId = '00000000-0000-4000-8000-000000000009';
const priority = {
  ...initial, priorityPlayerName: 'Alice', special: false,
  myHand: { [landId]: { id: landId, name: 'Forest' } },
  canPlayObjects: { objects: { [landId]: {} } },
};

function timed(view, seconds, savedAt = Date.now()) {
  return {
    ...view, priorityTime: 1_500,
    players: view.players.map(player => ({
      ...player, timerActive: player.playerId === view.myPlayerId,
      priorityTimeLeftSecs: player.playerId === view.myPlayerId ? seconds : 0,
      priorityTimeSavedTimeMs: savedAt,
    })),
  };
}

function failed(status, code, retryAfter) {
  const headers = retryAfter === undefined ? new Headers() : new Headers({ 'Retry-After': retryAfter });
  return { status, headers, json: async () => ({ error: { code, message: 'PRIVATE_MARKER' } }) };
}

function completed(alternativeId = 'no') {
  return {
    status: 200,
    json: async () => ({
      status: 'completed',
      output: [{
        type: 'message', role: 'assistant',
        content: [{ type: 'output_text', text: JSON.stringify({ alternativeId }) }],
      }],
    }),
  };
}

async function setup(t, reply, { limitUsd = '1', ...options } = {}) {
  const { socket, session } = await playing(t);
  const requests = [];
  const notices = [];
  const budget = new MatchDecisionBudget({ gameId: session.gameId, limitUsd });
  const bot = createLunaController(session, {
    ...options, budget, maxOutputTokens: 256, notify: message => notices.push(message),
    transport(body, { signal }) {
      requests.push(body);
      return reply({ signal, budget, socket, session, attempt: requests.length });
    },
  });
  return { bot, budget, notices, requests, session, socket };
}

function ask(socket, id = 3) {
  socket.event('GAME_ASK', id, { gameView: initial, message: 'Mulligan?' });
}

function select(socket, view = priority, id = 3) {
  socket.event('GAME_SELECT', id, { gameView: view, message: 'Priority' });
}

test('recupera uma desconexão com uma única repetição e uma única jogada', async t => {
  const { bot, budget, notices, requests, socket } = await setup(t, ({ attempt }) => {
    if (attempt === 1) throw new Error('PRIVATE_MARKER');
    return completed();
  });
  ask(socket);
  assert.deepEqual(await bot.step(), { accepted: true });
  assert.deepEqual(socket.answers.map(({ args }) => args.value), [false]);
  assert.deepEqual(requests[0], requests[1]);
  assert.equal(budget.snapshot().attempts, 2);
  assert.equal(budget.snapshot().uncertainAttempts, 2);
  assert.equal(budget.snapshot().reservedUsd, '0');
  assert.deepEqual(notices, []);
});

test('repete 429 temporário dentro do prazo e para em 503 persistente', async t => {
  const responses = [failed(429, 'rate_limit_exceeded', '0'), completed(),
    failed(503, 'unavailable', '0'), failed(503, 'unavailable', '0')];
  const { bot, budget, notices, requests, socket } = await setup(t, ({ attempt }) => responses[attempt - 1]);
  ask(socket);
  assert.deepEqual(await bot.step(), { accepted: true });
  ask(socket, 4);
  const paused = await bot.step();
  assert.equal(paused.code, 'unavailable');
  assert.deepEqual(await bot.step(), paused);
  assert.equal(requests.length, 4);
  assert.equal(budget.snapshot().attempts, 4);
  assert.equal(socket.answers.length, 1);
  assert.match(notices[0], /intervenção manual/i);
  assert.doesNotMatch(JSON.stringify([notices, paused]), /PRIVATE_MARKER/);
});

test('respeita Retry-After em data HTTP sem aguardar além do prazo local', async t => {
  const retryAt = new Date(Date.now() + 60_000).toUTCString();
  const { bot, requests, socket } = await setup(t, () => failed(429, 'rate_limit_exceeded', retryAt), {
    timeoutMs: 2_000,
  });
  ask(socket);
  assert.equal((await bot.step()).code, 'rate_limited');
  assert.equal(requests.length, 1);
  assert.equal(socket.answers.length, 0);
});

test('o relógio ativo do próprio assento reduz o prazo e impede nova tentativa de 429', async t => {
  const { bot, requests, socket } = await setup(t, () => failed(429, 'rate_limit_exceeded', '4'));
  select(socket, timed(priority, 3));
  assert.equal((await bot.step()).code, 'rate_limited');
  assert.equal(requests.length, 1);
  assert.doesNotMatch(JSON.stringify(requests[0]), /priorityTime|timerActive/);
  assert.equal(socket.answers.length, 0);
});

test('o relógio vencido impede a primeira chamada e o passe de contingência', async t => {
  const { bot, budget, requests, socket } = await setup(t, () => completed(), { failurePolicy: 'local' });
  select(socket, timed(priority, 2, Date.now() - 3_000));
  assert.equal((await bot.step()).code, 'timeout');
  assert.equal(requests.length, 0);
  assert.equal(budget.snapshot().attempts, 0);
  assert.equal(socket.answers.length, 0);
});

test('o relógio ativo aborta uma chamada lenta antes do prazo de configuração', { timeout: 2000 }, async t => {
  const late = Promise.withResolvers();
  let attemptSignal;
  const { bot, budget, requests, socket } = await setup(t, ({ signal }) => {
    attemptSignal = signal;
    return late.promise;
  }, { timeoutMs: 5_000 });
  select(socket, timed(priority, 2, Date.now() - 400));
  assert.equal((await bot.step()).code, 'timeout');
  assert.equal(attemptSignal.aborted, true);
  assert.equal(budget.snapshot().uncertainAttempts, 1);
  late.resolve(completed(`object:${landId}`));
  await nextTurn();
  assert.equal(requests.length, 1);
  assert.equal(socket.answers.length, 0);
});

test('relógio desativado ou inativo do assento deixa valer o prazo local', async t => {
  const staleClock = timed(priority, 0);
  const inactiveClock = {
    ...staleClock,
    players: staleClock.players.map(player => ({ ...player, timerActive: player.playerId !== initial.myPlayerId })),
  };
  for (const gameView of [{ ...staleClock, priorityTime: 0 }, inactiveClock]) {
    const { bot, requests, socket } = await setup(t, () => completed(`object:${landId}`));
    select(socket, gameView);
    assert.deepEqual(await bot.step(), { accepted: true });
    assert.equal(requests.length, 1);
    assert.deepEqual(socket.answers.map(({ args }) => args.value), [landId]);
  }
});

test('atualização só do relógio não muda a revisão e limita a repetição', async t => {
  const { bot, requests, socket } = await setup(t, ({ session, socket }) => {
    const revision = session.seatView.revision;
    socket.event('GAME_UPDATE', 4, timed(priority, 3));
    assert.equal(session.seatView.revision, revision);
    return failed(503, 'unavailable', '4');
  });
  select(socket, timed(priority, 60));
  assert.equal((await bot.step()).code, 'unavailable');
  assert.equal(requests.length, 1);
  assert.equal(socket.answers.length, 0);
});

test('uma resposta lenta perde o prazo e o passe local fica como única jogada', { timeout: 2000 }, async t => {
  const late = Promise.withResolvers();
  let attemptSignal;
  const { bot, budget, notices, requests, socket } = await setup(t, ({ signal }) => {
    attemptSignal = signal;
    return late.promise;
  }, { failurePolicy: 'local', timeoutMs: 40 });
  select(socket);
  assert.deepEqual(await bot.step(), { accepted: true });
  assert.equal(attemptSignal.aborted, true);
  assert.equal(requests.length, 1);
  assert.equal(budget.snapshot().uncertainAttempts, 1);
  assert.equal(budget.snapshot().reservedUsd, '0');
  assert.match(notices[0], /prazo.*estratégia local/i);
  late.resolve(completed(`object:${landId}`));
  await nextTurn();
  assert.deepEqual(socket.answers.map(({ args }) => args.value), [false]);
});

test('orçamento insuficiente aciona a política escolhida sem transporte', async t => {
  for (const failurePolicy of ['manual', 'local']) {
    const { bot, budget, notices, requests, socket } = await setup(t, () => completed(), {
      failurePolicy, limitUsd: '0.000000001',
    });
    select(socket);
    const result = await bot.step();
    if (failurePolicy === 'manual') {
      assert.equal(result.code, 'budget_exhausted');
      assert.match(notices[0], /orçamento.*intervenção manual/i);
      assert.deepEqual(socket.answers, []);
    } else {
      assert.deepEqual(result, { accepted: true });
      assert.match(notices[0], /orçamento.*estratégia local/i);
      assert.deepEqual(socket.answers.map(({ args }) => args.value), [false]);
    }
    assert.equal(requests.length, 0);
    assert.equal(budget.snapshot().attempts, 0);
  }
});

test('cada repetição reserva orçamento e pausa sem contingência local legal', async t => {
  let limitUsd;
  const probe = await setup(t, ({ budget }) => {
    limitUsd = budget.snapshot().reservedUsd;
    return completed();
  });
  ask(probe.socket);
  await probe.bot.step();

  const { bot, budget, notices, requests, socket } = await setup(t, () => failed(503, 'unavailable', '0'), {
    failurePolicy: 'local', limitUsd,
  });
  ask(socket);
  const paused = await bot.step();
  assert.equal(paused.code, 'budget_exhausted');
  assert.equal(requests.length, 1);
  assert.equal(budget.snapshot().attempts, 1);
  assert.equal(budget.snapshot().remainingUsd, '0');
  assert.equal(socket.answers.length, 0);
  assert.match(notices[0], /estratégia local indisponível/i);
});

test('cota remota esgotada não é tratada como 429 temporário', async t => {
  const { bot, requests, socket } = await setup(t, () => failed(429, 'insufficient_quota', '0'));
  ask(socket);
  assert.equal((await bot.step()).code, 'quota_exhausted');
  assert.equal(requests.length, 1);
  assert.equal(socket.answers.length, 0);
});

test('uma pergunta substituída ou cancelada durante a espera não gera repetição ou passe', async t => {
  for (const [replace, code] of [[true, 'stale'], [false, 'cancelled']]) {
    const stop = new AbortController();
    const { bot, requests, socket } = await setup(t, ({ socket }) => {
      setImmediate(() => {
        if (replace) ask(socket, 4);
        else stop.abort(new Error('PRIVATE_MARKER'));
      });
      return failed(503, 'unavailable', '0');
    }, { failurePolicy: 'local', signal: stop.signal });
    select(socket);
    const paused = await bot.step();
    assert.equal(paused.code, code);
    assert.doesNotMatch(JSON.stringify(paused), /PRIVATE_MARKER/);
    assert.equal(requests.length, 1);
    assert.equal(socket.answers.length, 0);
  }
});
