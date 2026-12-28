import { readFileSync } from 'node:fs';

const key = name => name.toLowerCase().replaceAll('’', "'").trim();
let catalog;
function loadCatalog() {
  const data = readFileSync(new URL('../../../../data/cards.jsonl', import.meta.url), 'utf8');
  const index = new Map();
  for (const line of data.split('\n')) {
    if (!line.trim()) continue;
    const { name, oracle_text, type_line, mana_cost, color_identity, card_faces, layout } = JSON.parse(line);
    if (['art_series','token','double_faced_token','emblem'].includes(layout)) continue;
    const card = { name, colors:color_identity, type: type_line ?? '', cost: mana_cost ?? card_faces?.[0]?.mana_cost,
      text: oracle_text || card_faces?.map(face => face.oracle_text).join('\n') || '' };
    index.set(key(name), card);
    // A front-face alias must never replace a separately indexed card.
    for (const face of card_faces ?? []) {
      if (!face.name || !face.oracle_text || index.has(key(face.name))) continue;
      index.set(key(face.name), {name:face.name, type:face.type_line ?? '', cost:face.mana_cost, text:face.oracle_text});
    }
  }
  return index;
}

// Shared with the deck analysis performed before seating. Never look up hidden objects.
export function commanderColors(card) {
  if (!card?.name || card.hideInfo || card.faceDown) return;
  return catalog?.get(key(card.name))?.colors;
}

export function visibleRules(card) {
  if (!card || card.faceDown || card.hideInfo) return [];
  if (card.rules?.some(line => line.trim())) return card.rules;
  if (!card.name) return [];
  if (!catalog) {
    try { catalog = loadCatalog(); }
    catch { catalog = new Map(); }
  }
  const text = catalog.get(key(card.name))?.text;
  return text ? [text] : [];
}

const combos = [
  ['Thassa\'s Oracle', 'Demonic Consultation', 'Oracle trigger on stack: name absent card to empty library'],
  ['Exquisite Blood', 'Sanguine Bond', 'start with life gain or opposing life loss'],
  ['Heliod, Sun-Crowned', 'Walking Ballista', '2+ counters: grant lifelink, ping, replenish, repeat'],
  ['Isochron Scepter', 'Dramatic Reversal', 'imprint; loop with nonland mana >2, need outlet'],
  ['Heritage Druid', 'Nettle Sentinel', 'tap 3 Elves for GGG; green casts untap Sentinel'],
  ['Adeline, Resplendent Cathar', 'Anointed Procession', 'double attack tokens; Adeline can stay back'],
  ['Ezuri, Renegade Leader', 'Priest of Titania', 'build Elves, tap Priest for repeatable 2GGG pumps'],
];

export async function analyzeDeck(deck) {
  const index = catalog ??= loadCatalog();
  const cards = [...new Set([...deck.commanders, ...deck.cards].map(c => index.get(key(c.cardName))).filter(Boolean))];
  const names = new Set(cards.map(c => c.name));
  const find = pattern => cards.find(c => pattern.test(c.text))?.name;
  const lines = [];
  for (const [a, b, play] of combos) {
    if (names.has(a) && names.has(b)) lines.push(a + ' + ' + b + ': ' + play);
  }
  const win = find(/you win the game/i);
  if (win) lines.push('Check win condition: ' + win);
  const tokens = find(/create [^.\n]*creature tokens?/i);
  const boost = find(/(?:creatures|elves|tokens) you control get \+[X1-9]/i);
  const drain = find(/whenever [^.\n]*dies[^.\n]*(?:loses? [^.]*life|deals? [^.]*damage)/i);
  const sac = find(/sacrifice (?:another |a )creature:/i);
  if (sac && drain) lines.push('Sacrifice via ' + sac + ' for death triggers: ' + drain);
  if (tokens && boost) lines.push('Build tokens (' + tokens + '), pump (' + boost + ')');
  const tutor = find(/search your library for a card/i);
  if (tutor) lines.push('Find missing piece: ' + tutor);
  const spells = find(/whenever you cast (?:an instant or sorcery|a noncreature)/i);
  if (spells) lines.push('Deploy ' + spells + ' before chaining spells');
  const landfall = find(/landfall|whenever a land you control enters/i);
  if (landfall) lines.push('Play ' + landfall + ' before land drops');
  const revive = find(/return target creature card from your graveyard to the battlefield/i);
  const discard = find(/discard a card:|mill (?:two|three|four|five) cards/i);
  if (revive && discard) lines.push('Stock graveyard with ' + discard + ', revive via ' + revive);
  const counters = cards.filter(c => /counter target .*spell/i.test(c.text));
  if (counters.length >= 4) lines.push('Hold counters for win attempts; spend spare mana at end step');
  const creatures = cards.filter(c => /Creature/.test(c.type));
  const ramp = creatures.find(c => /add \{.\}/i.test(c.text));
  if (creatures.length >= 10) lines.push((ramp ? 'Ramp with ' + ramp.name + ', ' : '') + 'curve into combat');
  const commander = index.get(key(deck.commanders[0]?.cardName ?? ''));
  if (commander) lines.push('Assess lines around ' + commander.name);
  const answers = new Map();
  for (const c of cards) {
    if (!/Instant/.test(c.type) && !/\bflash\b/i.test(c.text)) continue;
    if (/counter target|destroy target|exile target|hexproof|indestructible|protection from|phase out|return target|prevent all combat damage/i.test(c.text))
      answers.set(key(c.name), c.cost);
  }
  const plan = [];
  for (const line of lines) if ([...plan, line].join('; ').length <= 210) plan.push(line);
  return (hand = []) => {
    const ready = new Set();
    for (const card of hand) {
      if (!card.name || card.faceDown || card.hideInfo) continue;
      const cost = answers.get(key(card.name));
      if (cost && cost.length <= 18) ready.add(card.name.slice(0, 32) + cost);
      if (ready.size === 2) break;
    }
    return [...plan, ...(ready.size ? ['In hand: ' + [...ready].join(', ')] : [])].join('; ');
  };
}

