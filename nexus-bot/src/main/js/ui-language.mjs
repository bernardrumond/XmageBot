import { readFileSync } from 'node:fs';

export const englishUI = process.env.NEXUS_BOT_LANGUAGE === 'en';
const translations = englishUI
  ? JSON.parse(readFileSync(new URL('./ui-translations.json', import.meta.url), 'utf8'))
  : {};
const patterns = [
  [/^Falta o guia do deck da partida para os bots (.+)\. Em Aprender um deck, selecione a mesma lista e use Gerar guia\. As vagas continuam livres\.$/,
    'Bots $1 need a guide for their match deck. Select the same deck under Study a deck and choose Generate guide. The table seats are still available.'],
  [/^(.+) respondeu ao teste de conexão\.$/, '$1 passed the connection test.'],
  [/^Ensaio interrompido na etapa (.+)\.$/, 'Match interrupted at stage $1.'],
  [/^Linha (\d+): informe a quantidade e o nome da carta\.$/, 'Line $1 needs a quantity and card name.'],
  [/^Linha (\d+): quantidade inválida para (.+)\.$/, 'Line $1 has an invalid quantity for $2.'],
  [/^Quantidade inválida para (.+)\.$/, 'Invalid quantity for $1.'],
  [/^Informe a edição e o número de coleção de (.+)\.$/, 'Enter the set and collector number for $1.'],
  [/^Informe (.+) uma única vez, como comandante\.$/, 'List $1 once as a commander.'],
  [/^A lista tem (\d+) cartas\. Inclua exatamente 100 com o comandante\.$/, 'The list has $1 cards. Include exactly 100 cards, counting the commander.'],
  [/^O formato Commander exige 100 cartas\. A lista tem (\d+)\.$/, 'Commander requires 100 cards. This list has $1.'],
  [/^Carta incompatível: (.+)\. Essa edição corresponde a (.+)\.$/, 'Incompatible card: $1. That printing belongs to $2.'],
  [/^Carta incompatível: (.+)\.$/, 'Incompatible card: $1.'],
  [/^Comandante inválido: (.+)\.$/, 'Invalid commander: $1.'],
  [/^Não foi possível ler o arquivo do baralho \((.+)\)\.$/, 'Could not read the deck file ($1).'],
  [/^Sem regras no Nexus para (.+)$/, 'No Nexus rules found for $1'],
  [/^Seção ausente ou vazia — (.+)$/, 'Missing or empty section: $1'],
  [/^Falta a função de (.+)\.$/, 'Missing card role for $1.'],
  [/^São necessárias três análises de mãos\. Recebidas — (.+)\.$/, 'Three opening-hand analyses are required. Received: $1.'],
  [/^Jogada (\d+) sem peças ou com carta fora da lista\.$/, 'Play $1 has missing pieces or uses a card outside the deck.'],
  [/^Jogada (\d+) sem (.+)\.$/, 'Play $1 is missing $2.'],
];

export function uiText(message) {
  if (!englishUI || typeof message !== 'string') return message;
  if (Object.hasOwn(translations, message)) return translations[message];
  for (const [pattern, replacement] of patterns) {
    if (pattern.test(message)) return message.replace(pattern, replacement);
  }
  const draft = ' Rascunho salvo em nexus-bot/guides. O guia anterior foi preservado.';
  if (message.endsWith(draft)) return uiText(message.slice(0, -draft.length)) + ' ' + uiText(draft.trim());
  const incomplete = 'Guia incompleto. ';
  if (message.startsWith(incomplete)) return 'The guide is incomplete. ' + uiText(message.slice(incomplete.length));
  const provider = /^(Kimi|Claude|API compatível|Provedor) · (.+)$/.exec(message);
  if (provider) return uiText(provider[1]) + ' · ' + uiText(provider[2]);
  if (message.includes('\n')) return message.split('\n').map(uiText).join('\n');
  return message;
}
