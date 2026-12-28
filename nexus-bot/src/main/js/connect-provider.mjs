import { createInterface } from 'node:readline';
import { checkAntigravityAccount, AntigravityDecisionError } from './antigravity-decision-client.mjs';
import { ChatGPTPlanError } from './chatgpt-plan-errors.mjs';
import { withChatGPTPlanSession } from './chatgpt-plan-session.mjs';
import { ConfiguredProviderError, createConfiguredProvider } from './configured-provider.mjs';
import { uiText } from './ui-language.mjs';

const input = createInterface({ input: process.stdin });
const emit = event => console.log(JSON.stringify({ ...event, message: uiText(event.message) }));
try {
  const config = JSON.parse((await input[Symbol.asyncIterator]().next()).value);
  input.close();
  if (config.provider === 'chatgpt-plan') {
    await withChatGPTPlanSession(async session => {
      const existing = session.list().find(item => item.id === 1);
      const profile = await session.signIn({ id: existing?.id, reconsent: !!existing && !existing.planEnabled,
        signal: AbortSignal.timeout(300_000) });
      emit({ type: 'provider_ready', provider: config.provider, planEnabled: profile.planEnabled, message: profile.planEnabled
        ? 'ChatGPT autorizado. Confirme a franquia incluída antes de usar.'
        : 'A autorização do plano está pendente. Use Entrar com ChatGPT para conceder o acesso.' });
    });
  } else if (config.provider === 'antigravity') {
    await checkAntigravityAccount([config.model]);
    emit({ type: 'provider_ready', message: 'Conta do Antigravity conectada.' });
  } else if (config.confirmed === true) {
    const client = createConfiguredProvider(config);
    await client.check();
    emit({ type: 'provider_ready', message: client.label + ' respondeu ao teste de conexão.' });
  } else throw new ConfiguredProviderError('invalid_request');
} catch (error) {
  emit({ type: 'error', message: error instanceof ConfiguredProviderError || error instanceof AntigravityDecisionError ||
    error instanceof ChatGPTPlanError ? error.message : 'Falha ao conectar o provedor.' });
  process.exitCode = 1;
} finally {
  input.close();
  process.stdin.pause();
}
