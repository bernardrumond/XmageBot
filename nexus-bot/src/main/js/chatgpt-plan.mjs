import { listChatGPTPlanModels } from './chatgpt-plan-decision-client.mjs';
import { ChatGPTPlanError } from './chatgpt-plan-errors.mjs';
import { withChatGPTPlanSession } from './chatgpt-plan-session.mjs';

const help = `Nexus Bot · Entrar com ChatGPT

  chatgpt-plan.mjs contas
  chatgpt-plan.mjs entrar [conta]
  chatgpt-plan.mjs autorizar <conta>
  chatgpt-plan.mjs modelos <conta> --included-usage-only
  chatgpt-plan.mjs sair <conta>

Gerencie a franquia e o uso de créditos em https://chatgpt.com/settings/usage.`;

async function main([action, account, flag, ...extra]) {
  if (action === undefined || action === '--help') return console.log(help);
  const id = /^[1-9]\d{0,5}$/.test(account ?? '') ? Number(account) : undefined;
  if (!['contas', 'entrar', 'autorizar', 'modelos', 'sair'].includes(action) || extra.length ||
      (account !== undefined && id === undefined) || (action === 'contas' && id !== undefined) ||
      (!['contas', 'entrar'].includes(action) && id === undefined) ||
      (action !== 'modelos' && flag !== undefined)) throw new ChatGPTPlanError('invalid_request');
  if (action === 'modelos' && flag !== '--included-usage-only') {
    throw new ChatGPTPlanError('confirmation_required');
  }
  const stop = new AbortController();
  const cancel = () => stop.abort();
  process.once('SIGINT', cancel);
  try {
    await withChatGPTPlanSession(async session => {
      if (action === 'contas') {
        const profiles = session.list();
        if (!profiles.length) console.log('Nenhuma conta ChatGPT registrada.');
        for (const profile of profiles) {
          const status = !profile.signedIn ? 'sessão encerrada' : profile.planEnabled
            ? 'uso do plano autorizado' : 'uso do plano pendente';
          console.log(`${profile.label} · ${status}`);
        }
      } else if (action === 'entrar' || action === 'autorizar') {
        console.log('Conclua a autorização no navegador padrão.');
        const profile = await session.signIn({ id, reconsent: action === 'autorizar', signal: stop.signal });
        console.log(`${profile.label} · ${profile.planEnabled ? 'uso do plano autorizado' : 'uso do plano pendente'}.`);
        console.log('Gerencie o uso em https://chatgpt.com/settings/usage.');
      } else if (action === 'modelos') {
        const access = session.useProfile(id, { includedUsageOnly: true });
        const models = await listChatGPTPlanModels(access, { signal: stop.signal });
        console.log(`Catálogo do plano ChatGPT · ${access.account.label}`);
        if (!models.length) console.log('O catálogo não apresentou modelos selecionáveis.');
        for (const model of models) console.log(`${model.slug} · ${model.name}`);
      } else {
        const { revoked } = await session.signOut(id);
        console.log(revoked ? 'Sessão do Nexus Bot encerrada.'
          : 'Sessão local encerrada. Revogação remota pendente. Gerencie a conexão em https://chatgpt.com/settings/security.');
      }
    });
  } finally {
    process.removeListener('SIGINT', cancel);
  }
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof ChatGPTPlanError ? error.message : 'A operação do ChatGPT não foi concluída.');
  process.exitCode = 1;
}
