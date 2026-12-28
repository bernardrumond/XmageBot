import { readFile } from 'node:fs/promises';

export const GAME_TYPE = 'Commander Two Player Duel';
export const MULTIPLAYER_GAME_TYPE = 'Commander Free For All';
export const DECK_TYPE = 'Variant Magic - Commander';

const sections = /^(?:commander|deck|\[(?:commander|deck)\])$/i;
const printing = /^(.+?)\s+\(([\da-z]+)\)\s+([\da-z*★-]+)$/i;
const xmagePrinting = /^\[([\da-z]+):([\da-z*★-]+)\]\s+(.+)$/i;

export function parseCommanderDeck(text) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).map(line => line.trim());
  const hasSections = lines.some(line => sections.test(line));
  const deck = { cards: [], commanders: [] };
  let section = hasSections ? undefined : 'commanders';

  for (const [index, line] of lines.entries()) {
    if (!line || line.startsWith('#')) continue;
    if (sections.test(line)) {
      section = /commander/i.test(line) ? 'commanders' : 'cards';
      continue;
    }
    const match = /^(\d+)x?\s+(\S.*)$/i.exec(line);
    if (!match || !section) {
      throw new Error(`Linha ${index + 1}: informe a quantidade e o nome da carta.`);
    }
    const [, count, description] = match;
    const amount = Number(count);
    if (!Number.isInteger(amount) || amount < 1 || amount > 100) {
      throw new Error(`Linha ${index + 1}: quantidade inválida para ${description}.`);
    }
    const explicit = printing.exec(description);
    const xmage = xmagePrinting.exec(description);
    const card = explicit ? { cardName: explicit[1], setCode: explicit[2].toUpperCase(), cardNumber: explicit[3] }
      : xmage ? { cardName: xmage[3], setCode: xmage[1].toUpperCase(), cardNumber: xmage[2] }
        : { cardName: description };
    deck[section].push({ ...card, amount });
    if (!hasSections) section = 'cards';
  }
  checkDeckShape(deck);
  return deck;
}

export async function readCommanderDeck(path) {
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(await readFile(path));
  } catch (error) {
    if (error instanceof TypeError) throw new Error('O arquivo do baralho precisa estar em UTF-8.');
    throw new Error(`Não foi possível ler o arquivo do baralho (${error.code ?? 'falha de leitura'}).`);
  }
  return parseCommanderDeck(text);
}

function checkDeckShape(deck) {
  if (!Array.isArray(deck?.cards) || !Array.isArray(deck?.commanders) ||
      deck.commanders.length < 1 || deck.commanders.length > 2) {
    throw new Error('Informe de um a dois comandantes e uma lista de cartas.');
  }
  for (const card of [...deck.commanders, ...deck.cards]) {
    if (typeof card?.cardName !== 'string' || !card.cardName.trim()) {
      throw new Error('Toda entrada do baralho precisa do nome da carta.');
    }
    if (!Number.isInteger(card.amount) || card.amount < 1 || card.amount > 100) {
      throw new Error(`Quantidade inválida para ${card.cardName}.`);
    }
    if ((card.setCode != null || card.cardNumber != null) &&
        (typeof card.setCode !== 'string' || !card.setCode.trim() ||
         typeof card.cardNumber !== 'string' || !card.cardNumber.trim())) {
      throw new Error(`Informe a edição e o número de coleção de ${card.cardName}.`);
    }
  }
  const commanderNames = new Set();
  const nameKey = (card) => card.cardName.normalize('NFC').trim().toLowerCase();
  for (const commander of deck.commanders) {
    const name = nameKey(commander);
    if (commander.amount !== 1 || commanderNames.has(name) || deck.cards.some(card => nameKey(card) === name)) {
      throw new Error(`Informe ${commander.cardName} uma única vez, como comandante.`);
    }
    commanderNames.add(name);
  }
}

function printingError(card) {
  const edition = card.setCode ? ` (${card.setCode} ${card.cardNumber ?? ''})` : '';
  const detail = card.resolvedName ? ` Essa edição corresponde a ${card.resolvedName}.` : '';
  return `Carta incompatível: ${card.cardName}${edition}.${detail}`;
}

function formatError(error) {
  if (error.type === 'DECK_SIZE') {
    const amount = /has (\d+) cards?/i.exec(error.message)?.[1];
    if (amount) return `O formato Commander exige 100 cartas. A lista tem ${amount}.`;
  }
  if (error.type === 'PRIMARY' && error.cardName && /commander invalid/i.test(error.message)) {
    return `Comandante inválido: ${error.cardName}.`;
  }
  const group = error.cardName ?? error.group;
  return [group, error.message].filter(Boolean).join(' — ');
}

export async function validateCommanderDeck(deck, request, gameType = GAME_TYPE) {
  checkDeckShape(deck);
  if (![GAME_TYPE, MULTIPLAYER_GAME_TYPE].includes(gameType)) throw new Error('Tipo de partida Commander não suportado.');
  const args = { deck, gameType, deckType: DECK_TYPE };
  const catalog = await request('validateDeck', args);
  if (catalog?.ready !== true || !Array.isArray(catalog.missing) || !Array.isArray(catalog.mismatches)) {
    throw new Error('O catálogo da ponte Nexus está indisponível para validar o baralho.');
  }
  const mismatches = [...catalog.missing, ...catalog.mismatches];
  if (mismatches.length) throw new Error(mismatches.map(printingError).join('\n'));

  const format = await request('validateDeckFormat', args);
  if (format?.ready !== true || format.supported !== true || !Array.isArray(format.errors)) {
    throw new Error('A ponte Nexus não conseguiu validar o formato Commander.');
  }
  if (format.valid !== true || format.errors.length) {
    const errors = format.errors.map(formatError).filter(Boolean);
    throw new Error(errors.join('\n') || 'Baralho inválido para Commander.');
  }
  const total = [...deck.commanders, ...deck.cards].reduce((sum, card) => sum + card.amount, 0);
  if (total !== 100) throw new Error(`O formato Commander exige 100 cartas. A lista tem ${total}.`);
}
