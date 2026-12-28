import { createHash } from 'node:crypto';
import { mkdir, open, readFile, readdir, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deckSnapshot } from './deck-guide.mjs';
import { parseCommanderDeck } from './commander-deck.mjs';

const decks = fileURLToPath(new URL('../../../decks/', import.meta.url));
const logs = fileURLToPath(new URL('../../../logs/', import.meta.url));
const key = name => name.trim().normalize('NFC').toLowerCase().replaceAll('’', "'");

export function pastedDeck(text, commander = '') {
  const rows = [];
  const marked = [];
  let section;
  for (let line of text.split(/\r?\n/)) {
    line = line.trim();
    if (!line || /^(#|\/\/\s*$)/.test(line)) continue;
    const heading = line.replace(/^\/\/\s*/, '').replace(/^\[|\]$|:$/g, '').replace(/\s*\(\d+\)$/, '');
    if (/^(commanders?|comandantes?|deck|main(?:board|deck)?|baralho|sideboard|maybeboard|companions?|tokens?)$/i.test(heading)) {
      section = /^(commander|comandante)/i.test(heading) ? 'commander' :
        /^(side|maybe|companion|token)/i.test(heading) ? 'ignore' : 'deck';
      continue;
    }
    if (section === 'ignore' || line.startsWith('//')) continue;
    const tag = /\s+(?:\*CMDR\*|#commander|\[commander\])\s*$/i;
    const leader = section === 'commander' || tag.test(line);
    line = line.replace(tag, '').replace(/\s+\*(?:F|E)\*$/i, '').replace(/\s+\([a-z0-9]{2,6}\)$/i, '');
    if (!/^\d+x?\s+/i.test(line)) line = '1 ' + line;
    (leader ? marked : rows).push(line);
  }
  if (!marked.length && commander.trim()) {
    const name = key(commander);
    const index = rows.findIndex(line => key(line.replace(/^\d+x?\s+(?:\[[^\]]+\]\s+)?/i,'')
      .replace(/\s+\(\w+\)\s+\S+$/, '')) === name);
    if (index < 0) throw new Error('O comandante informado precisa estar entre as 100 cartas.');
    marked.push(...rows.splice(index, 1));
  }
  if (!marked.length && rows.length) marked.push(rows.shift());
  const content = ['Commander', ...marked, '', 'Deck', ...rows, ''].join('\n');
  const deck = parseCommanderDeck(content);
  const count = [...deck.commanders, ...deck.cards].reduce((n,c) => n + c.amount, 0);
  if (count !== 100) throw new Error('A lista tem ' + count + ' cartas. Inclua exatamente 100 com o comandante.');
  if (commander.trim() && !deck.commanders.some(c => key(c.cardName) === key(commander))) {
    throw new Error('O comandante informado diverge da seção Commander.');
  }
  return { content, deck };
}

export async function saveList(text, commander, directory = decks) {
  const { content, deck } = pastedDeck(text, commander);
  const name = deck.commanders.map(c => c.cardName).join(' + ').replace(/[^\p{L}\p{N} +'-]/gu,'').slice(0,60);
  const suffix = createHash('sha256').update(content).digest('hex').slice(0,12);
  const path = join(directory, name + ' - ' + suffix + '.txt');
  await mkdir(directory, { recursive:true });
  try { await writeFile(path, content, { flag:'wx' }); }
  catch (error) {
    if (error.code !== 'EEXIST' || await readFile(path, 'utf8') !== content) throw error;
  }
  return path;
}

// Read only the edges of large game logs. Earlier eliminations may precede the tail.
async function events(file, start, size, type) {
  const buffer = Buffer.alloc(size);
  const { bytesRead } = await file.read(buffer, 0, size, start);
  const result = [];
  for (const line of buffer.toString('utf8', 0, bytesRead).split('\n')) {
    if (line.length > 4096 || !line.includes(type)) continue;
    try {
      const event = JSON.parse(line);
      if (event?.type === type) result.push(event);
    } catch { /* partial line */ }
  }
  return result;
}

export async function matchesFor(snapshot, path, directory = logs) {
  const matches = [];
  const known = new Map([[basename(path),snapshot]]);
  async function resolveDeck(name) {
    if (typeof name !== 'string' || basename(name) !== name || !/^[^:\\/]+\.txt$/i.test(name)) return;
    if (!known.has(name)) {
      const local = [];
      for (const dir of [decks, join(decks,'../../decks'), join(decks,'../build/xmage-decks')]) {
        try { local.push(await deckSnapshot(join(dir,name))); }
        catch { /* Legacy decks may no longer exist. */ }
      }
      known.set(name, new Set(local.map(s => s.id)).size === 1 ? local[0] : undefined);
    }
    return known.get(name);
  }
  const files = await readdir(directory, {withFileTypes:true}).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  for (const entry of files.filter(e => e.isFile() && e.name.endsWith('.jsonl'))) {
    const file = await open(join(directory, entry.name));
    try {
      const setups = await events(file, 0, 32768, 'setup');
      const seats = [];
      for (const seat of setups) {
        const legacy = !seat.deckId && await resolveDeck(seat.deck);
        seat.label = seat.commanders?.join(' + ') || legacy?.deck?.commanders.map(c => c.cardName).join(' + ') || seat.deck;
        if (Number.isInteger(seat.bot) && (seat.deckId || legacy?.id) === snapshot.id) seats.push(seat);
      }
      if (!seats.length) continue;
      const { size } = await file.stat();
      const end = await events(file, Math.max(0, size-262144), 262144, 'finished');
      if (!end.some(e => ['bot_win','opponent_win'].includes(e.status))) continue;
      for (const seat of seats) {
        const status = end.find(e => e.bot === seat.bot)?.status;
        if (status && !['bot_win','opponent_win'].includes(status)) continue;
        matches.push({ file:entry.name, at:seat.at, bot:seat.bot, model:seat.model, status,
          legacy:!seat.deckId, filename:seat.deck, opponents:setups.filter(s => s !== seat)
            .map(s => s.label).join(', ') });
      }
    } finally { await file.close(); }
  }
  return matches.sort((a,b) => b.file.localeCompare(a.file));
}

export async function selectedLog(snapshot, path, file, bot) {
  const matches = await matchesFor(snapshot, path);
  const seat = matches.find(m => m.file === file && m.bot === bot);
  if (!seat) throw new Error('Partida indisponível para este deck.');
  return { log:join(logs, file), deck:seat.legacy ? {...snapshot,filename:seat.filename} : snapshot };
}
