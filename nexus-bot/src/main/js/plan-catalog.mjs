import { withChatGPTPlanSession } from './chatgpt-plan-session.mjs';
import { listChatGPTPlanModels } from './chatgpt-plan-decision-client.mjs';
import { ChatGPTPlanError } from './chatgpt-plan-errors.mjs';
import { uiText } from './ui-language.mjs';

try {
  const models = await withChatGPTPlanSession(chat =>
    listChatGPTPlanModels(chat.useProfile(1, { includedUsageOnly: true })));
  console.log(JSON.stringify({ models: models.filter(m => m.efforts?.length) }));
} catch (error) {
  console.log(JSON.stringify({ error: uiText(error instanceof ChatGPTPlanError ? error.message : 'Catálogo indisponível.') }));
}
