import { createHash, createPublicKey, randomBytes, verify } from 'node:crypto';
import { createServer } from 'node:http';
import { ChatGPTPlanError } from './chatgpt-plan-errors.mjs';
import { englishUI } from './ui-language.mjs';

export const issuer = 'https://auth.openai.com';
export const resource = 'https://api.openai.com/v1';
const authorizeUrl = `${issuer}/api/accounts/authorize`;
const tokenUrl = `${issuer}/api/accounts/oauth/token`;
const discoveryUrl = `${issuer}/.well-known/openid-configuration`;
const jwksUrl = `${issuer}/.well-known/jwks.json`;
const dynamicClient = 'dynamic_agent_client';
const loopback = '127.0.0.1';
const callbackPath = '/auth/callback';
const scopes = 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct';
const terminalRefreshErrors = new Set([
  'invalid_grant', 'invalid_refresh_token', 'token_expired', 'refresh_token_expired',
  'refresh_token_invalidated', 'refresh_token_reused',
]);
const opaque = value => typeof value === 'string' && /^[!-~]{1,32768}$/.test(value);
export const isClientId = value => typeof value === 'string' && /^oaiapp_[A-Za-z0-9_-]{1,256}$/.test(value);
export const grantsPlan = values => Array.isArray(values) && values.includes('resource.invoke') &&
  values.includes('chatgpt.tokens.use.direct');

function callbackResult(request, redirectUri, state, existingClient) {
  const url = new URL(redirectUri);
  if (request.method !== 'GET' || request.headers.host !== url.host ||
      typeof request.url !== 'string' || !request.url.startsWith(`${callbackPath}?`)) return;
  const params = new URL(request.url, url).searchParams;
  if (params.getAll('state').length !== 1 || params.get('state') !== state) return;
  for (const key of ['code', 'error', 'client_id', 'iss']) {
    if (params.getAll(key).length > 1) throw new ChatGPTPlanError('sign_in_failed');
  }
  if (params.has('error') || (params.has('iss') && params.get('iss') !== issuer)) {
    throw new ChatGPTPlanError('sign_in_failed');
  }
  const issued = params.get('client_id');
  const clientId = existingClient ?? issued;
  const code = params.get('code');
  if (!isClientId(clientId) || (issued !== null && issued !== clientId) || !opaque(code)) {
    throw new ChatGPTPlanError('sign_in_failed');
  }
  return { code, clientId };
}

async function authorize({ hostId, clientId, idToken, reconsent, openBrowser, signal }) {
  const state = randomBytes(32).toString('base64url');
  const nonce = randomBytes(32).toString('base64url');
  const verifier = randomBytes(32).toString('base64url');
  let redirectUri;
  let consumed = false;
  const result = Promise.withResolvers();
  const listener = createServer({ maxHeaderSize: 16_384 }, (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('Connection', 'close');
    response.setHeader('Content-Type', 'text/plain; charset=utf-8');
    if (consumed || !redirectUri) return response.writeHead(404).end();
    try {
      const callback = callbackResult(request, redirectUri, state, clientId);
      if (!callback) return response.writeHead(404).end();
      consumed = true;
      response.end(englishUI ? 'Return to Nexus Bot to see the authorization result.'
        : 'Retorne ao Nexus Bot para conferir o resultado da autorização.', () => result.resolve(callback));
    } catch (error) {
      consumed = true;
      response.writeHead(400).end(englishUI ? 'Authorization was interrupted. Return to Nexus Bot.'
        : 'A autorização foi interrompida. Retorne ao Nexus Bot.', () => result.reject(error));
    }
  });
  try {
    await new Promise((resolve, reject) => {
      listener.once('error', reject);
      listener.listen(0, loopback, resolve);
    });
    redirectUri = `http://${loopback}:${listener.address().port}${callbackPath}`;
    const url = new URL(authorizeUrl);
    url.search = new URLSearchParams({
      client_id: clientId ?? dynamicClient, ext_agent_host_id: hostId, response_type: 'code',
      scope: scopes, resource, redirect_uri: redirectUri, state, nonce, code_challenge_method: 'S256',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    });
    if (!clientId) url.searchParams.set('agent_name_hint', 'Nexus Bot');
    if (idToken) url.searchParams.set('id_token_hint', idToken);
    if (reconsent) url.searchParams.set('prompt', 'consent');
    const cancel = () => result.reject(new ChatGPTPlanError('cancelled'));
    const timeout = setTimeout(() => result.reject(new ChatGPTPlanError('sign_in_timeout')), 300_000);
    signal?.addEventListener('abort', cancel, { once: true });
    try {
      if (signal?.aborted) cancel();
      else void Promise.resolve().then(() => openBrowser(url)).catch(() => {
        result.reject(new ChatGPTPlanError('sign_in_failed'));
      });
      return { ...await result.promise, redirectUri, nonce, verifier };
    } finally {
      clearTimeout(timeout);
      signal?.removeEventListener('abort', cancel);
    }
  } catch (error) {
    if (error instanceof ChatGPTPlanError) throw error;
    throw new ChatGPTPlanError('sign_in_failed');
  } finally {
    listener.close();
    listener.closeAllConnections();
  }
}

async function request(fetchImpl, url, params, signal) {
  const timeout = AbortSignal.timeout(15_000);
  try {
    return await fetchImpl(url, {
      redirect: 'error', signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      ...(params && { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(params) }),
    });
  } catch {
    throw new ChatGPTPlanError(signal?.aborted ? 'cancelled' : 'unavailable');
  }
}

async function fetchTokens(fetchImpl, params, signal) {
  const response = await request(fetchImpl, tokenUrl, { ...params, resource }, signal);
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) {
    const code = data?.error;
    const refresh = params.grant_type === 'refresh_token';
    const status = response.status;
    throw new ChatGPTPlanError(refresh && terminalRefreshErrors.has(code) ? 'invalid_key'
      : status >= 500 || status === 429 ? 'unavailable' : refresh ? 'request_rejected' : 'sign_in_failed', { status });
  }
  return data;
}

function tokenSet(data) {
  const scopes = typeof data.scope === 'string' ? data.scope.trim().split(/\s+/u).filter(Boolean) : [];
  if (!grantsPlan(scopes)) return { scopes };
  if (!opaque(data.access_token) || !opaque(data.refresh_token) ||
      typeof data.token_type !== 'string' || data.token_type.toLowerCase() !== 'bearer' ||
      !Number.isSafeInteger(data.expires_in) || data.expires_in < 1 || data.expires_in > 86_400) {
    throw new ChatGPTPlanError('invalid_response');
  }
  const refreshAt = data.earliest_refresh_at;
  const earliestRefresh = typeof refreshAt === 'number' ? refreshAt * 1_000
    : typeof refreshAt === 'string' ? Date.parse(refreshAt) : NaN;
  return { scopes, accessToken: data.access_token, refreshToken: data.refresh_token,
    expiresAt: Date.now() + data.expires_in * 1_000,
    ...(Number.isFinite(earliestRefresh) && { earliestRefresh }),
  };
}

async function verifyIdentity(fetchImpl, token, clientId, nonce, signal) {
  try {
    if (!opaque(token) || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)) throw new Error();
    const [header, payload, signature] = token.split('.');
    const claims = JSON.parse(Buffer.from(payload, 'base64url'));
    const { alg, kid, crit } = JSON.parse(Buffer.from(header, 'base64url'));
    const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (alg !== 'RS256' || !opaque(kid) || crit !== undefined || claims.iss !== issuer ||
        !audience.includes(clientId) || (audience.length > 1 || claims.azp !== undefined) && claims.azp !== clientId ||
        !Number.isSafeInteger(claims.exp) || claims.exp <= Date.now() / 1_000 || claims.nonce !== nonce ||
        !opaque(claims.sub)) throw new Error();
    const response = await request(fetchImpl, jwksUrl, null, signal);
    if (!response.ok) throw new Error();
    const { keys } = await response.json();
    const candidates = keys.filter(key => key.kid === kid && key.kty === 'RSA' &&
      (key.use === undefined || key.use === 'sig') && (key.alg === undefined || key.alg === 'RS256'));
    if (candidates.length !== 1) throw new Error();
    const key = createPublicKey({ key: candidates[0], format: 'jwk' });
    if (!verify('RSA-SHA256', Buffer.from(`${header}.${payload}`), key, Buffer.from(signature, 'base64url'))) {
      throw new Error();
    }
    return { subject: claims.sub, ...(typeof claims.email === 'string' && { email: claims.email }) };
  } catch (error) {
    if (error instanceof ChatGPTPlanError) throw error;
    throw new ChatGPTPlanError('identity_invalid');
  }
}

export async function signInWithChatGPT({ hostId, profile, pendingClientId, reconsent, openBrowser, saveRegistration,
  fetchImpl, signal }) {
  const callback = await authorize({ hostId, clientId: profile?.clientId ?? pendingClientId,
    idToken: profile?.idToken, reconsent, openBrowser, signal });
  const { clientId, code, verifier, nonce, redirectUri } = callback;
  await saveRegistration(clientId);
  const data = await fetchTokens(fetchImpl, {
    grant_type: 'authorization_code', client_id: clientId, code, code_verifier: verifier, redirect_uri: redirectUri,
  }, signal);
  const identity = await verifyIdentity(fetchImpl, data.id_token, clientId, nonce, signal);
  if (profile && identity.subject !== profile.subject) throw new ChatGPTPlanError('identity_invalid');
  return { ...identity, clientId, idToken: data.id_token, ...tokenSet(data) };
}

export async function refreshChatGPTTokens(fetchImpl, profile, signal) {
  const data = await fetchTokens(fetchImpl, {
    grant_type: 'refresh_token', client_id: profile.clientId, refresh_token: profile.refreshToken,
  }, signal);
  return tokenSet(data);
}

export async function revokeChatGPTSession(fetchImpl, profile) {
  if (!profile.refreshToken) return true;
  for (const delay of [0, 250]) {
    if (delay) await new Promise(resolve => setTimeout(resolve, delay));
    try {
      const discovery = await request(fetchImpl, discoveryUrl);
      if (discovery.status >= 500) {
        await discovery.body?.cancel().catch(() => {});
        continue;
      }
      if (!discovery.ok) {
        await discovery.body?.cancel().catch(() => {});
        return false;
      }
      const document = await discovery.json();
      const revocationUrl = new URL(document.revocation_endpoint);
      if (document.issuer !== issuer || revocationUrl.origin !== issuer || revocationUrl.username ||
          revocationUrl.password || revocationUrl.search || revocationUrl.hash) return false;
      const response = await request(fetchImpl, revocationUrl, {
        token: profile.refreshToken, token_type_hint: 'refresh_token', client_id: profile.clientId,
      });
      await response.body?.cancel().catch(() => {});
      if (response.status === 200) return true;
      if (response.status < 500) return false;
    } catch (error) {
      if (error.code !== 'unavailable') return false;
    }
  }
  return false;
}
