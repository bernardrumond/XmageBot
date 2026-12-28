import { matchesFor, selectedLog, saveList } from './deck-workshop.mjs';
import { reviewMatch, readLearning } from './match-learning.mjs';
import { studyWithPlan } from './chatgpt-plan-decision-client.mjs';
import { deckStats } from './montar-deck.mjs';
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import { withChatGPTPlanSession } from './chatgpt-plan-session.mjs';
import { ChatGPTPlanError } from './chatgpt-plan-errors.mjs';
import { MULTIPLAYER_GAME_TYPE } from './commander-deck.mjs';
import { GuideError, deckSnapshot, teach, preparedDeck, renderGuide } from './deck-guide.mjs';
import { NexusSession } from './nexus-session.mjs';
import { AntigravityDecisionError, AntigravityMatchSession, checkAntigravityAccount } from './antigravity-decision-client.mjs';
import { ConfiguredProviderError, createConfiguredProvider, isConfiguredProvider } from './configured-provider.mjs';
import { englishUI, uiText } from './ui-language.mjs';

const input = createInterface({ input: process.stdin });
const emit = event => console.log(JSON.stringify({ ...event, message: uiText(event.message) }));
const progress = message => emit({ type: 'study', message });
let failure = 'Confira o arquivo e o formato do deck.';
try {
  const config = JSON.parse((await input[Symbol.asyncIterator]().next()).value);
  const { action, path, model, reasoningEffort, confirmed, multiplayer, provider = 'chatgpt-plan' } = config;
  input.close();
  if (action === 'import') {
    failure = 'Não foi possível salvar a lista na pasta de decks.';
    try {
      emit({ type: 'imported', path: await saveList(config.text, config.commander) });
    } catch (error) {
      if (!error.code) failure = error.message;
      throw error;
    }
  } else if (action === 'matches') {
    const snapshot = await deckSnapshot(path);
    const matches = await matchesFor(snapshot, path);
    const saved = await readLearning(snapshot.id);
    for (const match of matches) {
      match.reviewed = saved.some(r => r.logFile === match.file && r.bot === match.bot);
    }
    emit({ type:'matches', matches });
  } else if (action === 'review') {
    const selection = await selectedLog(await deckSnapshot(path), path, config.file, config.bot);
    const text = await reviewMatch({ ...selection, bot:config.bot, progress });
    emit({ type:'guide', review:true, text });
  } else if (action === 'stats') {
    const { deck } = await deckSnapshot(path);
    failure = 'Não foi possível identificar todas as cartas no catálogo local.';
    const s = deckStats(deck);
    const text = englishUI ? [
      deck.commanders.map(c => c.cardName).join(' + '),
      `Front-face lands: ${s.terrenos} · Spells with a modal land on the back: ${s.terrenoNoVerso}`,
      `Creatures with mana value 2 or less: ${s.criaturasAte2}`,
      uiText('Curva sem terrenos ou comandante'),
      ...s.curva0a5e6Mais.map((n,i) => `${i === 6 ? '6+' : i} mana · ${n} cards`),
      uiText('Mão de sete antes de mulligan'),
      `0 or 1 land · ${s.abertura0ou1}%`,
      `2 to 4 lands · ${s.abertura2a4}%`,
      `5 or more lands · ${s.abertura5Mais}%`,
      uiText('Contagem pela face frontal. Cores, terrenos virados, efeitos e aceleração não entram na probabilidade.'),
    ].join('\n') : [
      deck.commanders.map(c => c.cardName).join(' + '),
      'Terrenos na frente — ' + s.terrenos + '. Mágicas com terreno modal no verso — ' + s.terrenoNoVerso,
      'Criaturas de valor de mana até 2 — ' + s.criaturasAte2,
      'Curva sem terrenos ou comandante',
      ...s.curva0a5e6Mais.map((n,i) => (i === 6 ? '6+' : i) + ' mana · ' + n + ' cartas'),
      'Mão de sete antes de mulligan',
      '0 ou 1 terreno · ' + s.abertura0ou1 + '%',
      '2 a 4 terrenos · ' + s.abertura2a4 + '%',
      '5 ou mais terrenos · ' + s.abertura5Mais + '%',
      'Contagem pela face frontal. Cores, terrenos virados, efeitos e aceleração não entram na probabilidade.'
    ].join('\n');
    emit({ type:'guide', stats:true, text });
  } else if (action === 'view') {
    failure = 'Ainda não há guia válido para essa lista. Use Gerar guia na área Aprender um deck.';
    const study = await preparedDeck(path);
    emit({ type: 'guide', text: renderGuide(study), model: study.record.model });
  } else if (['teach','improve'].includes(action) && confirmed === true && model?.trim()) {
    const improve = action === 'improve';
    const snapshot = await deckSnapshot(path);
    failure = 'A partida selecionada não está disponível para esta lista.';
    const selection = improve ? await selectedLog(snapshot, path, config.file, config.bot) : undefined;
    failure = 'Falha ao preparar o provedor de estudo.';
    const configured = isConfiguredProvider(provider) ? createConfiguredProvider(config) : undefined;
    if (provider !== 'chatgpt-plan' && provider !== 'antigravity' && !configured)
      throw new ConfiguredProviderError('invalid_request');
    const study = configured?.study ?? (async options => {
      if (provider === 'chatgpt-plan') {
        return withChatGPTPlanSession(chat => studyWithPlan(chat.useProfile(1, { includedUsageOnly:true }), options));
      }
      await checkAntigravityAccount([model]);
      const { instructions, data, schema } = options;
      const antigravity = new AntigravityMatchSession(model, { instructions });
      try {
        return await antigravity.request({ content: JSON.stringify(data), schema, timeoutMs: 240_000,
          task: improve ? 'Review this Commander game using only the supplied evidence.' :
            'Produce the Commander deck guide from these cards and samples.' });
      } finally { await antigravity.close(); }
    });
    if (improve) {
      failure = 'Não foi possível revisar essa partida.';
      const text = await reviewMatch({ ...selection, bot:config.bot, model, reasoningEffort, study, progress });
      emit({ type:'guide', review:true, text, model });
    } else {
      progress('Validando as 100 cartas no Nexus…');
      failure = 'Confira se o Nexus e o servidor local estão em execução.';
      const session = new NexusSession('Guia' + randomUUID().slice(0, 8));
      try {
        await session.connect();
        try {
          await session.validateDeckFile(snapshot.deck, multiplayer ? MULTIPLAYER_GAME_TYPE : undefined);
        } catch (error) {
          failure = error.message.slice(0, 500);
          throw error;
        }
      } finally { await session.close(); }
      failure = 'Falha ao preparar o guia. Verifique o JDK 17 e a instalação do Nexus.';
      const report = message => {
        if (message.startsWith('Estudando')) failure = 'A comunicação com o provedor foi interrompida durante o estudo.';
        progress(message);
      };
      const record = await teach(snapshot, model, undefined, report, undefined, undefined,
        configured ? null : reasoningEffort, study);
      emit({ type: 'guide', text: renderGuide({ ...snapshot, record }), model });
    }
  } else throw new ChatGPTPlanError('confirmation_required');
} catch (error) {
  emit({ type: 'error', message: error instanceof GuideError || error instanceof ChatGPTPlanError ||
    error instanceof ConfiguredProviderError || error instanceof AntigravityDecisionError ||
    error.message?.startsWith('Sem regras no Nexus') ? error.message : failure });
  process.exitCode = 1;
} finally { input.close(); process.stdin.pause(); }

