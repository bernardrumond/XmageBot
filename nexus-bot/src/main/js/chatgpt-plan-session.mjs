import { randomUUID } from 'node:crypto';
import { grantsPlan, isClientId, refreshChatGPTTokens, revokeChatGPTSession, signInWithChatGPT } from './chatgpt-plan-auth.mjs';
import { ChatGPTPlanError } from './chatgpt-plan-errors.mjs';
import { openChatGPTBrowser, withWindowsChatGPTStore } from './chatgpt-plan-store.mjs';

const fiveMinutes = 5 * 60_000;
const opaque = value => typeof value === 'string' && /^[!-~]{1,32768}$/.test(value);
const accountLabel = profile => {
  const email = profile.email?.replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, 254);
  return email ? `Conta ${profile.id} (${email})` : `Conta ${profile.id}`;
};

function accountSummary(profile) {
  return { id: profile.id, label: accountLabel(profile), signedIn: Boolean(profile.idToken),
    planEnabled: grantsPlan(profile.scopes) && Boolean(profile.refreshToken) };
}

function registration(profile) {
  const { id, clientId, subject, email, idToken } = profile;
  return { id, clientId, subject, email, idToken, scopes: [] };
}

function validateVault(state) {
  if (state?.version !== 1 || !/^urn:uuid:[0-9a-f-]{36}$/.test(state.hostId) ||
      (state.pendingClientId !== undefined && !isClientId(state.pendingClientId)) || !Array.isArray(state.profiles) ||
      state.profiles.some((profile, index) => profile?.id !== index + 1 || !isClientId(profile.clientId) ||
        !opaque(profile.subject) || (profile.email !== undefined && typeof profile.email !== 'string') ||
        (profile.idToken !== undefined && !opaque(profile.idToken)) ||
        !Array.isArray(profile.scopes) || !profile.scopes.every(scope => typeof scope === 'string') ||
        (grantsPlan(profile.scopes) && (!opaque(profile.idToken) || !opaque(profile.accessToken) ||
          !opaque(profile.refreshToken) || !Number.isFinite(profile.expiresAt) ||
          (profile.earliestRefresh !== undefined && !Number.isFinite(profile.earliestRefresh)))) ||
        (!grantsPlan(profile.scopes) && (profile.accessToken !== undefined || profile.refreshToken !== undefined))) ||
      new Set(state.profiles.map(profile => profile.clientId)).size !== state.profiles.length ||
      state.profiles.some(profile => profile.clientId === state.pendingClientId)) {
    throw new ChatGPTPlanError('storage_failed');
  }
  return state;
}

async function createSession(store, fetchImpl, openBrowser) {
  let state = await store.read();
  if (state === undefined) state = { version: 1, hostId: `urn:uuid:${randomUUID()}`, profiles: [] };
  else validateVault(state);

  let queue = Promise.resolve();
  let failure;
  let closed = false;
  const usageBlocks = new Map();

  function enqueue(action) {
    if (closed) return Promise.reject(new ChatGPTPlanError('storage_failed'));
    const result = queue.then(() => {
      if (failure) throw failure;
      return action();
    });
    queue = result.catch(() => {});
    return result;
  }

  async function save(replacement) {
    try {
      await store.write(replacement);
      state = replacement;
    } catch {
      failure = new ChatGPTPlanError('storage_failed');
      throw failure;
    }
  }

  function selected(id) {
    const profile = state.profiles.find(profile => profile.id === id);
    if (!profile) throw new ChatGPTPlanError('profile_not_found');
    return profile;
  }

  function replace(profile, clearPending = false) {
    const profiles = state.profiles.slice();
    profiles[profile.id - 1] = profile;
    return save({ ...state, profiles, ...(clearPending && { pendingClientId: undefined }) });
  }

  async function accessToken(id, signal) {
    if (signal?.aborted) throw new ChatGPTPlanError('cancelled');
    const profile = selected(id);
    if (!profile.idToken) throw new ChatGPTPlanError('invalid_key');
    if (!grantsPlan(profile.scopes)) throw new ChatGPTPlanError('plan_disabled');
    const now = Date.now();
    const allowedAt = profile.earliestRefresh ?? 0;
    if (now < profile.expiresAt && (profile.expiresAt - now > fiveMinutes || now < allowedAt)) {
      return profile.accessToken;
    }
    if (now < allowedAt) throw new ChatGPTPlanError('unavailable');
    let renewed;
    try {
      // Hold the lock through credential rotation even if the waiting game question expires.
      renewed = await refreshChatGPTTokens(fetchImpl, profile);
    } catch (error) {
      if (error.code === 'invalid_key') await replace({ ...registration(profile), idToken: undefined });
      throw error;
    }
    await replace({ ...registration(profile), ...renewed });
    if (!grantsPlan(renewed.scopes)) throw new ChatGPTPlanError('plan_disabled');
    return renewed.accessToken;
  }

  return {
    list: () => state.profiles.map(accountSummary),

    signIn({ id, reconsent = false, signal } = {}) {
      return enqueue(async () => {
        const profile = id === undefined ? undefined : selected(id);
        if (reconsent && !profile) throw new ChatGPTPlanError('invalid_request');
        await save(state);
        const authorized = await signInWithChatGPT({
          hostId: state.hostId, profile, pendingClientId: state.pendingClientId, reconsent, openBrowser, fetchImpl, signal,
          saveRegistration(clientId) {
            if (profile || state.pendingClientId === clientId) return;
            if (state.profiles.some(saved => saved.clientId === clientId)) throw new ChatGPTPlanError('identity_invalid');
            return save({ ...state, pendingClientId: clientId });
          },
        });
        const verified = { ...authorized, id: profile?.id ?? state.profiles.length + 1 };
        await replace(verified, !profile);
        return accountSummary(verified);
      });
    },

    signOut(id) {
      return enqueue(async () => {
        const profile = selected(id);
        const revoked = await revokeChatGPTSession(fetchImpl, profile);
        await replace({ ...registration(profile), idToken: undefined });
        return { revoked };
      });
    },

    useProfile(id, { includedUsageOnly } = {}) {
      if (includedUsageOnly !== true) throw new ChatGPTPlanError('confirmation_required');
      const profile = selected(id);
      if (!profile.idToken) throw new ChatGPTPlanError('invalid_key');
      if (!grantsPlan(profile.scopes)) throw new ChatGPTPlanError('plan_disabled');
      return {
        account: accountSummary(profile),
        getToken: signal => enqueue(() => accessToken(id, signal)),
        fetch: fetchImpl,
        checkUsage() {
          const block = usageBlocks.get(id);
          if (block && Date.now() < block.until) throw new ChatGPTPlanError(block.code);
        },
        blockUsage(code, duration) {
          const until = duration === undefined ? Infinity : Date.now() + duration;
          if ((usageBlocks.get(id)?.until ?? 0) < until) usageBlocks.set(id, { code, until });
        },
      };
    },

    close() {
      closed = true;
      return queue;
    },
  };
}

export async function withChatGPTPlanSession(run, {
  withStore = withWindowsChatGPTStore, fetchImpl = globalThis.fetch, openBrowser = openChatGPTBrowser,
} = {}) {
  return withStore(async store => {
    const session = await createSession(store, fetchImpl, openBrowser);
    try {
      return await run(session);
    } finally {
      await session.close();
    }
  });
}
