import { readFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { readCommanderDeck } from './commander-deck.mjs';

const normalize = name => name.toLowerCase().replaceAll('’', "'").trim();
let catalog;
function lookup(name) {
  if (!catalog) {
    catalog = new Map();
    for (const line of readFileSync(new URL('../../../../data/cards.jsonl', import.meta.url),'utf8').split('\n')) {
      if (!line.trim()) continue;
      const c = JSON.parse(line);
      if (['art_series','token','double_faced_token','emblem'].includes(c.layout)) continue;
      const [front, back] = c.type_line.split(' // ');
      const entry = {name:c.name, colors:c.color_identity, legal:c.legalities?.commander,
        basic:/\bBasic\b/.test(front), land:/\bLand\b/.test(front), creature:/\bCreature\b/.test(front),
        reverseLand:!(/\bLand\b/.test(front)) && c.layout === 'modal_dfc' && /\bLand\b/.test(back ?? ''), mv:c.cmc};
      catalog.set(normalize(c.name),entry);
      if (c.card_faces?.[0]?.name && !catalog.has(normalize(c.card_faces[0].name))) catalog.set(normalize(c.card_faces[0].name),entry);
    }
  }
  const card = catalog.get(normalize(name));
  if (!card) throw new Error('Carta ausente no catálogo local — ' + name);
  return card;
}

function combinations(n,k) {
  let result = 1;
  for (let i=1;i<=k;i++) result *= (n-i+1)/i;
  return result;
}

export function deckStats(deck) {
  const cards = deck.cards.flatMap(r => Array(r.amount).fill(lookup(r.cardName)));
  const n = cards.length;
  if (n + deck.commanders.reduce((a,c) => a+c.amount,0) !== 100) throw new Error('Esperadas 100 cartas.');
  const lands = cards.filter(c => c.land).length;
  const probability = k => combinations(lands,k)*combinations(n-lands,7-k)/combinations(n,7);
  const pct = (...counts) => +(100*counts.reduce((sum,k) => sum+probability(k),0)).toFixed(2);
  const spells = cards.filter(c => !c.land);
  return { terrenos:lands, terrenoNoVerso:cards.filter(c => c.reverseLand).length,
    criaturasAte2:spells.filter(c => c.creature && c.mv <= 2).length,
    curva0a5e6Mais:Array.from({length:7},(_,i) => spells.filter(c => Math.min(c.mv,6) === i).length),
    abertura0ou1:pct(0,1), abertura2a4:pct(2,3,4), abertura5Mais:pct(5,6,7) };
}

export function variant(original, swaps) {
  const deck = structuredClone(original);
  const colors = new Set(deck.commanders.flatMap(c => lookup(c.cardName).colors));
  for (const [out,into] of swaps) {
    const row = deck.cards.find(c => normalize(c.cardName) === normalize(out));
    if (!row) throw new Error('Carta indisponível para corte — ' + out);
    const card = lookup(into);
    if (card.legal !== 'legal' || card.colors.some(c => !colors.has(c)))
      throw new Error('Adição incompatível com Commander ou identidade de cor — ' + into);
    if (!card.basic && [...deck.cards,...deck.commanders].some(c => lookup(c.cardName) === card))
      throw new Error('Adição duplicada — ' + into);
    if (--row.amount === 0) deck.cards.splice(deck.cards.indexOf(row),1);
    const existing = deck.cards.find(c => normalize(c.cardName) === normalize(card.name) && !c.setCode);
    if (existing) existing.amount++;
    else deck.cards.push({amount:1,cardName:card.name});
  }
  return deck;
}

export function serializeDeck(deck) {
  const rows = list => list.map(c => c.amount+' '+c.cardName+(c.setCode ? ' ('+c.setCode+') '+c.cardNumber : ''));
  return ['Commander',...rows(deck.commanders),'Deck',...rows(deck.cards),''].join('\n');
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [, ,source,destination,...args] = process.argv;
  if (!source || (destination && (!args.length || args.length%2)))
    throw new Error('Uso — node montar-deck.mjs lista.txt [nova.txt sai entra ...]');
  const deck = await readCommanderDeck(source);
  console.log('Original',deckStats(deck));
  if (destination) {
    const next = variant(deck,Array.from({length:args.length/2},(_,i) => args.slice(2*i,2*i+2)));
    console.log('Variante',deckStats(next));
    await writeFile(destination,serializeDeck(next),{flag:'wx'});
  }
}


