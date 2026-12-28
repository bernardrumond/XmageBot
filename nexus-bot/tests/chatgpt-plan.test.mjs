import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { issuer, resource } from '../src/main/js/chatgpt-plan-auth.mjs';
import { ChatGPTPlanDecisionClient, listChatGPTPlanModels, checkPlanModel } from '../src/main/js/chatgpt-plan-decision-client.mjs';
import { withChatGPTPlanSession } from '../src/main/js/chatgpt-plan-session.mjs';
import { withWindowsChatGPTStore } from '../src/main/js/chatgpt-plan-store.mjs';
import { createLunaController } from '../src/main/js/luna-controller.mjs';
import { runAntigravityDuel, runChatGPTPlanDuel, runConfiguredDuel } from './groq-duel.mjs';
import { createConfiguredProvider } from '../src/main/js/configured-provider.mjs';
import { initial, playing } from './local-session.mjs';

const testModel = 'nexus-fixture-model';
const accessMarker = 'local-fixture-access';
const refreshMarker = 'local-fixture-refresh';
const scope = 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct';
const no = { alternativeId: 'no' };
const keyPair = generateKeyPairSync('rsa', { modulusLength: 2_048 });
const keyId = 'test-signing-key';
const jwk = { ...keyPair.publicKey.export({ format: 'jwk' }), kid: keyId, use: 'sig', alg: 'RS256' };
const planTokens = { access_token: accessMarker, refresh_token: refreshMarker, scope, expires_in: 3_600, token_type: 'Bearer' };

function idToken(authorization, clientId, claims) {
  const encode = object => Buffer.from(JSON.stringify(object)).toString('base64url');
  const header = encode({ alg: 'RS256', kid: keyId });
  const payload = encode({ iss: issuer, aud: clientId, exp: Math.floor(Date.now() / 1_000) + 3_600,
    sub: 'subject-1', email: 'test@example.invalid', nonce: authorization.get('nonce'), ...claims });
  const signature = sign('RSA-SHA256', Buffer.from(`${header}.${payload}`), keyPair.privateKey).toString('base64url');
  return `${header}.${payload}.${signature}`;
}

function vault(data) {
  const snapshot = () => structuredClone(data);
  return { snapshot, withStore: run => run({ read: snapshot, write: value => { data = structuredClone(value); } }) };
}

function oauthFixture() {
  const store = vault();
  const browserCalls = [];
  const calls = [];
  let authorization;
  let clientId;
  const scenario = { nextId: 'oaiapp_nexus_test1', claims: {}, scope, wrongState: true };

  async function openBrowser(url) {
    assert.equal(url.origin, issuer);
    assert.equal(url.pathname, '/api/accounts/authorize');
    authorization = url.searchParams;
    browserCalls.push(authorization);
    const registeredId = authorization.get('client_id');
    clientId = registeredId === 'dynamic_agent_client' ? scenario.nextId : registeredId;
    const callback = new URL(authorization.get('redirect_uri'));
    assert.equal(callback.hostname, '127.0.0.1');
    assert.equal(callback.pathname, '/auth/callback');
    if (scenario.wrongState) {
      callback.search = new URLSearchParams({ state: 'wrong-state', code: 'unused' });
      const rejected = await fetch(callback);
      assert.equal(rejected.status, 404);
      await rejected.text();
    }
    callback.search = new URLSearchParams({ state: authorization.get('state'), code: 'local-code',
      ...(registeredId === 'dynamic_agent_client' && { client_id: clientId }),
    });
    const accepted = await fetch(callback);
    assert.equal(accepted.status, 200);
    assert.doesNotMatch(await accepted.text(), /local-code|token/i);
  }

  async function fetchImpl(url, options) {
    calls.push({ url: String(url), options });
    assert.equal(options.redirect, 'error');
    if (url === `${issuer}/.well-known/jwks.json`) return Response.json({ keys: [jwk] });
    if (url === `${issuer}/api/accounts/oauth/token`) {
      assert.equal(options.body.get('client_id'), clientId);
      assert.equal(options.body.get('resource'), resource);
      assert.equal(options.body.get('code'), 'local-code');
      assert.equal(options.body.get('redirect_uri'), authorization.get('redirect_uri'));
      assert.equal(authorization.get('code_challenge_method'), 'S256');
      assert.equal(authorization.get('code_challenge'), createHash('sha256').update(options.body.get('code_verifier')).digest('base64url'));
      return Response.json({ ...planTokens, scope: scenario.scope, id_token: idToken(authorization, clientId, scenario.claims) });
    }
    if (url === `${issuer}/.well-known/openid-configuration`) {
      return Response.json({ issuer, revocation_endpoint: `${issuer}/local-revoke-fixture` });
    }
    assert.equal(String(url), `${issuer}/local-revoke-fixture`);
    assert.equal(options.body.get('token'), refreshMarker);
    assert.equal(options.body.get('client_id'), 'oaiapp_nexus_test1');
    assert.equal(options.body.get('token_type_hint'), 'refresh_token');
    return new Response();
  }

  const run = action => withChatGPTPlanSession(action, { withStore: store.withStore, openBrowser, fetchImpl });
  return { run, scenario, browserCalls, calls, snapshot: store.snapshot };
}

test('OAuth conecta, volta à mesma conta, separa inscrições e revoga tokens', async () => {
  const { run, scenario, browserCalls, snapshot } = oauthFixture();
  await run(async session => {
    const first = await session.signIn();
    assert.deepEqual(first, { id: 1, label: 'Conta 1 (test@example.invalid)', signedIn: true, planEnabled: true });
    assert.throws(() => session.useProfile(1), { code: 'confirmation_required' });
    assert.equal(await session.useProfile(1, { includedUsageOnly: true }).getToken(), accessMarker);
    assert.doesNotMatch(JSON.stringify(session.list()), /local-fixture|oaiapp_/);
  });
  const saved = snapshot();
  assert.equal(saved.pendingClientId, undefined);
  assert.match(saved.hostId, /^urn:uuid:/);
  await run(async session => {
    assert.deepEqual(await session.signIn({ id: 1 }), session.list()[0]);
    scenario.nextId = 'oaiapp_nexus_test2';
    scenario.claims.sub = 'subject-2';
    scenario.scope = 'openid profile email';
    assert.equal((await session.signIn()).planEnabled, false);
    assert.throws(() => session.useProfile(2, { includedUsageOnly: true }), { code: 'plan_disabled' });
    scenario.claims.sub = 'subject-1';
    await assert.rejects(session.signIn({ id: 2, reconsent: true }), { code: 'identity_invalid' });
    assert.equal((await session.signOut(1)).revoked, true);
    assert.throws(() => session.useProfile(1, { includedUsageOnly: true }), { code: 'invalid_key' });
  });
  assert.deepEqual(browserCalls.map(params => params.get('client_id')),
    ['dynamic_agent_client', 'oaiapp_nexus_test1', 'dynamic_agent_client', 'oaiapp_nexus_test2']);
  assert.deepEqual(browserCalls.map(params => params.get('ext_agent_host_id')), Array(4).fill(saved.hostId));
  assert.equal(browserCalls[0].get('agent_name_hint'), 'Nexus Bot');
  assert.equal(browserCalls[1].has('agent_name_hint'), false);
  assert.equal(browserCalls[1].get('id_token_hint'), saved.profiles[0].idToken);
  assert.equal(browserCalls[3].get('prompt'), 'consent');
  assert.equal(new Set(browserCalls.map(params => params.get('state'))).size, 4);
  assert.equal(snapshot().profiles[0].refreshToken, undefined);
  assert.equal(snapshot().profiles[0].clientId, 'oaiapp_nexus_test1');
  assert.equal(snapshot().profiles[1].subject, 'subject-2');
});

test('OAuth rejeita identidade incorreta e mantém a inscrição pendente para repetir', async () => {
  const { run, scenario, browserCalls, snapshot } = oauthFixture();
  scenario.claims.nonce = 'incorrect-nonce';
  await run(session => assert.rejects(session.signIn(), { code: 'identity_invalid' }));
  assert.equal(snapshot().pendingClientId, 'oaiapp_nexus_test1');
  assert.equal(snapshot().profiles.length, 0);
  scenario.claims = {};
  await run(session => session.signIn());
  assert.equal(browserCalls[1].get('client_id'), 'oaiapp_nexus_test1');
  assert.equal(snapshot().pendingClientId, undefined);
});

function signedInVault(overrides) {
  return vault({ version: 1, hostId: 'urn:uuid:12345678-1234-1234-1234-123456789abc', profiles: [{
    id: 1, clientId: 'oaiapp_nexus_test1', subject: 'subject-1', idToken: 'verified-fixture-id', scopes: scope.split(' '),
    accessToken: accessMarker, refreshToken: refreshMarker, expiresAt: Date.now() + 3_600_000, ...overrides,
  }] });
}

test('renova uma vez em concorrência, persiste a rotação e limpa sessão após erro terminal', async () => {
  const { withStore, snapshot } = signedInVault({ expiresAt: Date.now() + 30_000 });
  let calls = 0;
  const fetchImpl = (url, { body }) => {
    assert.equal(url, `${issuer}/api/accounts/oauth/token`);
    assert.equal(body.get('grant_type'), 'refresh_token');
    assert.equal(body.get('client_id'), 'oaiapp_nexus_test1');
    assert.equal(body.get('resource'), resource);
    assert.equal(body.has('scope'), false);
    calls++;
    if (calls === 1) {
      assert.equal(body.get('refresh_token'), refreshMarker);
      return Response.json({ ...planTokens, access_token: 'rotated-access', refresh_token: 'rotated-refresh' });
    }
    assert.equal(body.get('refresh_token'), 'rotated-refresh');
    return Response.json({ error: 'invalid_grant' }, { status: 400 });
  };
  await withChatGPTPlanSession(async session => {
    const access = session.useProfile(1, { includedUsageOnly: true });
    assert.deepEqual(await Promise.all([access.getToken(), access.getToken()]), ['rotated-access', 'rotated-access']);
    assert.equal(calls, 1);
    assert.equal(snapshot().profiles[0].refreshToken, 'rotated-refresh');
  }, { withStore, fetchImpl });
  await withStore(async store => {
    const state = await store.read();
    state.profiles[0].expiresAt = Date.now() + 30_000;
    await store.write(state);
  });
  await withChatGPTPlanSession(async session => {
    const access = session.useProfile(1, { includedUsageOnly: true });
    const checks = await Promise.allSettled([access.getToken(), access.getToken()]);
    assert.deepEqual(checks.map(result => result.reason.code), ['invalid_key', 'invalid_key']);
    assert.equal(calls, 2);
    assert.equal(snapshot().profiles[0].refreshToken, undefined);
    assert.equal(snapshot().profiles[0].clientId, 'oaiapp_nexus_test1');
  }, { withStore, fetchImpl });
});

function stream(events) {
  const bytes = new TextEncoder().encode(events.map(event => `event: ${event.type}\r\ndata: ${JSON.stringify(event)}\r\n\r\n`).join(''));
  return new Response(new ReadableStream({
    start(controller) {
      for (let index = 0; index < bytes.length; index += 7) controller.enqueue(bytes.slice(index, index + 7));
      controller.close();
    },
  }), { headers: { 'Content-Type': 'text/event-stream; charset=utf-8', 'X-Request-Id': 'request-test' } });
}

function completed(answer) {
  return { type: 'response.completed', response: { status: 'completed', output: [
    { type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: JSON.stringify(answer) }] },
  ] } };
}

test('catálogo, transporte SSE e validação do assento usam a sessão autorizada', async t => {
  const { session, socket } = await playing(t);
  const { withStore } = signedInVault();
  const calls = [];
  const privateText = 'PRIVATE_MARKER senha e cartas ocultas';
  const fetchImpl = (url, request) => {
    calls.push({ url, request });
    assert.equal(request.headers.Authorization, `Bearer ${accessMarker}`);
    assert.equal(request.redirect, 'error');
    if (request.method === 'GET') return Response.json({ models: [
      { slug: testModel, display_name: 'Modelo simulado', visibility: 'list' },
      { slug: 'hidden', display_name: 'Oculto', visibility: 'hidden' },
    ] });
    const source = stream([{ type: 'response.output_text.delta', delta: 'unusable' }, completed(no)]);
    return new Response(source.body); // The live endpoint can omit Content-Type.
  };
  await withChatGPTPlanSession(async chat => {
    const access = chat.useProfile(1, { includedUsageOnly: true });
    assert.deepEqual(await listChatGPTPlanModels(access), [{ slug: testModel, name: 'Modelo simulado' }]);
    const bot = createLunaController(session, { provider: 'chatgpt-plan', chatgptAccess: access, chatgptModel: testModel });
    socket.event('GAME_ASK', 3, { gameView: { ...initial, chat: privateText }, message: 'Mulligan?', password: privateText });
    assert.deepEqual(await bot.step(), { accepted: true });
    assert.equal(socket.answers[0].args.value, false);
    assert.deepEqual(calls.map(call => call.url), [`${resource}/models`, `${resource}/responses`]);
    const requestBody = calls[1].request.body;
    assert.doesNotMatch(requestBody, /PRIVATE_MARKER|local-fixture|service_tier|max_output_tokens|previous_response_id/);
    const body = JSON.parse(requestBody);
    assert.equal(body.model, testModel);
    assert.equal(body.stream, true);
    assert.equal(body.store, false);
    assert.equal(body.input[0].role, 'user');
    assert.equal(body.text.format.type, 'json_schema');
  }, { withStore, fetchImpl });
});

test('sem evento terminal o bot não responde e uma falha de franquia bloqueia chamadas seguintes', async t => {
  const { session, socket } = await playing(t);
  const { withStore } = signedInVault();
  let attempted = 0;
  const fetchImpl = () => {
    attempted++;
    return attempted === 1 ? stream([{ type: 'response.output_text.delta', delta: JSON.stringify(no) }]) : stream([
      { type: 'response.failed', response: { error: { code: 'subscription_sharing_usage_limit_exceeded', message: 'secret' } } },
    ]);
  };
  await withChatGPTPlanSession(async chat => {
    const access = chat.useProfile(1, { includedUsageOnly: true });
    const bot = createLunaController(session, {
      provider: 'chatgpt-plan', chatgptAccess: access, chatgptModel: testModel, notify: () => {},
    });
    socket.event('GAME_ASK', 3, { gameView: initial, message: 'Mulligan?' });
    assert.equal((await bot.step()).code, 'incomplete');
    assert.deepEqual(await bot.answerManual({ key: bot.intervention.decision.key, ...no }), { accepted: true });
    socket.event('GAME_ASK', 4, { gameView: initial, message: 'Mulligan?' });
    assert.equal((await bot.step()).code, 'quota_exhausted');
    assert.deepEqual(await bot.answerManual({ key: bot.intervention.decision.key, ...no }), { accepted: true });
    socket.event('GAME_ASK', 5, { gameView: initial, message: 'Mulligan?' });
    assert.equal((await bot.step()).code, 'quota_exhausted');
    assert.equal(attempted, 2);
    assert.equal(socket.answers.length, 2);
  }, { withStore, fetchImpl });
});

test('o executor de duelo registra uma decisão do ChatGPT Plan e encerra a partida simulada', async t => {
  const { socket, session: playingSession } = await playing(t);
  const alreadySeated = new Set(['connect', 'findPrivateDuel', 'seat', 'joinGame']);
  const session = new Proxy(playingSession, {
    get(target, name) {
      if (alreadySeated.has(name)) return async () => {};
      const value = Reflect.get(target, name, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  socket.event('GAME_ASK', 3, { gameView: initial, message: 'Mulligan?' });
  socket.answerResult = request => {
    socket.result(request, true);
    socket.event('END_GAME_INFO', 4, { won: true, wins: 1, loses: 0 });
  };
  const { withStore } = signedInVault();
  const fetchImpl = (_, options) => options.method === 'GET' ? Response.json({ models: [
    { slug: testModel, display_name: 'Modelo simulado', visibility: 'list' },
  ] }) : stream([completed(no)]);
  await withChatGPTPlanSession(async chat => {
    const access = chat.useProfile(1, { includedUsageOnly: true });
    const report = await runChatGPTPlanDuel({ access, model: testModel, session, signal: AbortSignal.timeout(5_000) });
    assert.equal(report.status, 'bot_win');
    assert.equal(report.provider, 'chatgpt-plan');
    assert.equal(report.model, testModel);
    assert.equal(report.accepted.model, 1);
    assert.equal(report.chatgptPlan.attempts, 1);
    assert.equal(report.cleanupConfirmed, true);
    assert.doesNotMatch(JSON.stringify(report), /local-fixture|oaiapp_/);
  }, { withStore, fetchImpl });
});

test('dois bots em três jogadores não trocam mãos ou decisões, compartilhando a sessão', async t => {
  const players = [{ playerId: 'a', name: 'Alice' }, { playerId: 'b', name: 'Bob' }, { playerId: 'c', name: 'Human' }];
  const makeView = (id, marker) => ({ myPlayerId: id, players, myHand: { [marker]: { id: marker, name: marker } } });
  const one = await playing(t, makeView('a', 'ONLY_ALICE'), 'Alice');
  const two = await playing(t, makeView('b', 'ONLY_BOB'), 'Bob');
  const bodies = [];
  const fetchImpl = (_, options) => {
    if (options.method === 'GET') return Response.json({ models: [{ slug: testModel, visibility: 'list',
      supported_reasoning_levels: [{effort:'low'}, {effort:'ultra'}] }] });
    bodies.push(JSON.parse(options.body));
    return stream([completed(no)]);
  };
  function setup(item, id, marker) {
    const skipped = new Set(['connect', 'seat', 'joinGame']);
    const proxy = new Proxy(item.session, { get(target, name) {
      if (name === 'findPrivateMultiplayer') return async () => 'table';
      if (skipped.has(name)) return async () => {};
      const value = Reflect.get(target, name, target); return typeof value === 'function' ? value.bind(target) : value;
    } });
    item.socket.event('GAME_ASK', 3, { gameView: makeView(id, marker), message: 'Mulligan?' });
    item.socket.answerResult = request => { item.socket.result(request, true); item.socket.event('END_GAME_INFO', 4, { won: true }); };
    return proxy;
  }
  const sessions = [setup(one, 'a', 'ONLY_ALICE'), setup(two, 'b', 'ONLY_BOB')];
  const { withStore } = signedInVault();
  await withChatGPTPlanSession(async chat => {
    const access = chat.useProfile(1, { includedUsageOnly: true });
    const reports = await Promise.all(sessions.map((session, i) => runChatGPTPlanDuel({ access, model: testModel, session,
      reasoningEffort: i ? 'ultra' : 'low', study: { deck: {}, rows: [], record: { guide: { piloto: 'GUIDE_' + i + ' teste'.repeat(300), mulligan: 'Keep two lands', linhas: [] } } },
      multiplayer: true, deckSource: 'fixture.txt', signal: AbortSignal.timeout(5000) })));
    assert.deepEqual(reports.map(report => report.accepted.model), [1, 1]);
  }, { withStore, fetchImpl });
  assert.equal(bodies.length, 2);
  for (const body of bodies) {
    const plan = JSON.parse(body.input[0].content[0].text).context.deckPlan;
    assert.equal(body.reasoning.effort, plan.startsWith('GUIDE_0') ? 'low' : 'ultra');
    assert.ok(plan.length <= 1200 && plan.endsWith('…'));
  }
  const serialized = bodies.map(body => JSON.stringify(body));
  assert.equal(serialized.filter(b => b.includes('ONLY_ALICE') && b.includes('GUIDE_0') && !b.includes('GUIDE_1')).length, 1);
  assert.equal(serialized.filter(b => b.includes('ONLY_BOB') && b.includes('GUIDE_1') && !b.includes('GUIDE_0')).length, 1);
  assert.equal(serialized.filter(body => body.includes('ONLY_ALICE') && !body.includes('ONLY_BOB')).length, 1);
  assert.equal(serialized.filter(body => body.includes('ONLY_BOB') && !body.includes('ONLY_ALICE')).length, 1);
});

test('ChatGPT, Gemini, Kimi e Claude pilotam assentos independentes na mesma mesa simulada', async t => {
  const players = [
    { playerId: 'a', name: 'Chat' }, { playerId: 'b', name: 'Gemini' }, { playerId: 'c', name: 'Human' },
    { playerId: 'd', name: 'Kimi' }, { playerId: 'e', name: 'Claude' },
  ];
  const seen = {};
  async function seat(id, name, marker) {
    const view = { myPlayerId: id, players, myHand: { [marker]: { id: marker, name: marker } } };
    const { socket, session } = await playing(t, view, name);
    socket.event('GAME_ASK', 3, { gameView: view, message: 'Mulligan?' });
    socket.answerResult = request => {
      socket.result(request, true);
      socket.event('END_GAME_INFO', 4, { won: true });
    };
    return new Proxy(session, { get(target, key) {
      if (['connect', 'findPrivateMultiplayer', 'seat', 'joinGame'].includes(key)) return async () => 'table';
      const value = Reflect.get(target, key, target);
      return typeof value === 'function' ? value.bind(target) : value;
    } });
  }
  const chatSession = await seat('a', 'Chat', 'PRIVATE_CHAT');
  const geminiSession = await seat('b', 'Gemini', 'PRIVATE_GEMINI');
  const kimiSession = await seat('d', 'Kimi', 'PRIVATE_KIMI');
  const claudeSession = await seat('e', 'Claude', 'PRIVATE_CLAUDE');
  const study = { deck: {}, rows: [], record: { guide: { piloto: 'Keep two lands', linhas: [] } } };
  const options = { study, multiplayer: true, deckSource: 'fixture.txt', signal: AbortSignal.timeout(5000) };
  const { withStore } = signedInVault();
  const fetchImpl = (_, request) => {
    if (request.method === 'GET') return Response.json({ models: [{ slug: testModel, visibility: 'list' }] });
    seen.chat = JSON.parse(request.body).input[0].content[0].text;
    return stream([completed(no)]);
  };
  const configuredDuel = (provider, session) => {
    const model = provider + '-test';
    const configuredProvider = createConfiguredProvider({ provider, model, apiKey: 'fake-key' }, (_, request) => {
      seen[provider] = JSON.parse(request.body).messages.at(-1).content;
      const text = JSON.stringify(no);
      return Response.json(provider === 'claude' ? { content: [{ type: 'text', text }] } :
        { choices: [{ message: { content: text } }] });
    });
    return runConfiguredDuel({ ...options, provider, session, model, configuredProvider });
  };
  await withChatGPTPlanSession(async chat => {
    const results = await Promise.all([
      runChatGPTPlanDuel({ ...options, session: chatSession, model: testModel,
        access: chat.useProfile(1, { includedUsageOnly: true }) }),
      runAntigravityDuel({ ...options, session: geminiSession, model: 'gemini-helium-low',
        request: async input => { seen.gemini = input.content; return no; } }),
      configuredDuel('kimi', kimiSession),
      configuredDuel('claude', claudeSession),
    ]);
    assert.deepEqual(results.map(report => [report.provider, report.accepted.model]), [
      ['chatgpt-plan', 1], ['antigravity', 1], ['kimi', 1], ['claude', 1],
    ]);
    for (const provider of ['chat', 'gemini', 'kimi', 'claude']) {
      assert.deepEqual([...new Set(seen[provider].match(/PRIVATE_[A-Z]+/g))], ['PRIVATE_' + provider.toUpperCase()]);
    }
  }, { withStore, fetchImpl });
});

test('erros de admissão e de recurso são sanitizados e catálogo rejeita o modelo ausente antes de entrar na mesa', async () => {
  const { withStore } = signedInVault();
  let sent = 0;
  const fetchImpl = (_, options) => {
    sent++;
    if (options.method === 'GET') return Response.json({ models: [] });
    return Response.json({ error: { code: 'subscription_sharing_unsupported_capability', param: 'text.format',
      message: 'error containing local secret' } }, { status: 400, headers: { 'x-request-id': 'request-test' } });
  };
  await withChatGPTPlanSession(async chat => {
    const access = chat.useProfile(1, { includedUsageOnly: true });
    const client = new ChatGPTPlanDecisionClient({ access, model: testModel, gameId: 'game' });
    await assert.rejects(client.decide({ decision: { answer: 'alternative',
      key: { gameId: 'game', seatId: 'seat', questionId: 1, revision: 1 } } }), error => {
      assert.equal(error.code, 'unsupported_capability');
      assert.equal(error.bodyShape, 'error');
      assert.equal(error.param, 'text.format');
      assert.equal(error.requestId, 'request-test');
      assert.doesNotMatch(JSON.stringify(error) + error.message, /local secret/);
      return true;
    });
    await assert.rejects(runChatGPTPlanDuel({ access, model: testModel,
      session: { connect: () => assert.fail('No Nexus action for unavailable models.') },
    }), { code: 'model_unavailable' });
    assert.equal(sent, 2);
  }, { withStore, fetchImpl });
});

test('DPAPI cifra a configuração fictícia e o bloqueio impede outra gravação simultânea', {
  skip: process.platform !== 'win32',
}, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'nexus-chatgpt-test-'));
  try {
    const fixture = { text: 'dpapi-local-fictitious-data é' };
    await withWindowsChatGPTStore(async store => {
      assert.equal(await store.read(), undefined);
      await store.write(fixture);
      await assert.rejects(withWindowsChatGPTStore(() => assert.fail('Bloqueio inalcançado.'), { directory }),
        { code: 'storage_busy' });
    }, { directory });
    const raw = await readFile(join(directory, 'chatgpt-plan.dpapi'));
    assert.equal(raw.includes(Buffer.from(fixture.text)), false);
    await withWindowsChatGPTStore(async store => {
      assert.deepEqual(await store.read(), fixture);
      await store.write({ replacement: true });
      assert.deepEqual(await store.read(), { replacement: true });
    }, { directory });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('catálogo restringe o esforço ao modelo selecionado', async () => {
  const models = await listChatGPTPlanModels({
    getToken: () => 'fixture', checkUsage() {},
    fetch: () => Response.json({models:[
      {slug:'one', visibility:'list', supported_reasoning_levels:[{effort:'low'}, 'low', {effort:'medium'}]},
      {slug:'two', visibility:'list', supported_reasoning_levels:[{effort:'high'}, {effort:'persistent'}]},
      {slug:'empty', visibility:'list'},
    ]}),
  });
  assert.deepEqual(models[0].efforts,['low','medium']);
  checkPlanModel(models,'two','persistent');
  assert.throws(()=>checkPlanModel(models,'one','persistent'),{code:'effort_unavailable'});
  assert.throws(()=>checkPlanModel(models,'empty','low'),{code:'effort_unavailable'});
});

for (const provider of ['antigravity', 'chatgpt-plan']) {
  test(provider + ' mantém guia e perfil, muda o foco e separa memória da ação', async t => {
    const { session, socket } = await playing(t);
    const trace = [];
    const inputs = [];
    const study = { rows: [{ id: 'c1', cardName: 'Forest', amount: 10, group: 'cards' }],
      record: { date: '2026-12-27', amostras: [], guide: {
        plano: 'Acelere até oito manas.', prioridades: 'Defender enquanto acelera.',
        desenvolvimento: 'Desenvolva mana.', piloto: 'Ramp', papeis: { c1: 'Mana verde.' }, linhas: [],
      } } };
    function reply(text, schema) {
      const { context } = JSON.parse(text);
      inputs.push(context);
      if (!schema.properties.strategy) return no;
      const strategy = { leader: 'P2', behind: 'P1', focus: 'P2', objective: 'Manter defesa.' };
      if (context.match.update === 'opening') strategy.profile = 'Ramp até oito manas.';
      else Object.assign(strategy, { leader: 'P1', behind: 'P2', focus: '?', objective: 'Finalizar.' });
      return { ...no, strategy };
    }
    const { withStore } = signedInVault();
    const fetchImpl = (_, request) => {
      const body = JSON.parse(request.body);
      const event = completed(reply(body.input[0].content[0].text, body.text.format.schema));
      event.response.usage = { input_tokens: 120, output_tokens: 12, total_tokens: 132,
        input_tokens_details: { cached_tokens: 34 } };
      return stream([event]);
    };
    await withChatGPTPlanSession(async chat => {
      const bot = createLunaController(session, { provider, study, trace: e => trace.push(e),
        chatgptAccess: chat.useProfile(1, { includedUsageOnly: true }), chatgptModel: testModel,
        antigravityModel: 'gemini-helium-low', antigravityRequest: async r => reply(r.content, r.schema) });
      study.record.guide.plano = 'Outro deck';
      for (let i = 0; i < 10; i++) {
        socket.event('GAME_ASK', 3 + i, { gameView: { ...initial, turn: i < 8 ? 1 : 2 },
          message: i ? 'Activate ' + i + '?' : 'Mulligan?' });
        assert.equal((await bot.step()).accepted, true);
      }
    }, { withStore, fetchImpl });
    if (provider === 'chatgpt-plan') {
      const usage = trace.filter(e => e.type === 'model_usage');
      assert.equal(usage.length, 10);
      assert.deepEqual(usage[0], { type: 'model_usage', questionId: 3, inputTokens: 120,
        outputTokens: 12, totalTokens: 132, cachedTokens: 34 });
    }
    assert.equal(inputs.length, 10);
    assert.match(inputs[0].match.fullGuide, /Mana verde/);
    assert.equal(inputs[7].history.length, 6);
    assert.equal(inputs[7].match.reviews.at(-1).focus, 'P2');
    assert.equal(inputs[8].match.update, 'review');
    assert.equal(inputs[9].match.reviews.at(-1).leader, 'P1');
    assert.equal(inputs[9].match.profile, 'Ramp até oito manas.');
    assert.equal(inputs[9].match.core.plano, 'Acelere até oito manas.');
    assert.equal(inputs[9].match.fullGuide, undefined);
    assert.equal(trace.filter(e => e.type === 'strategy').length, 2);
    assert.doesNotMatch(JSON.stringify(socket.answers), /strategy|profile|objective/);
  });
}
