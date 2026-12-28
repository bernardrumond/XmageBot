import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { matchesFor, pastedDeck, saveList } from '../src/main/js/deck-workshop.mjs';
import { deckSnapshot } from '../src/main/js/deck-guide.mjs';

test('paste supports common export forms and explicit commander', () => {
  for (const text of ['1x Adeline\n99 Plains', 'Commander\nAdeline\nDeck\n99 Plains\nSideboard\nSol Ring',
    '99 Plains\n1 Adeline (MID) 1 *CMDR*', '99 Plains\n1 [MID:1] Adeline']) {
    const {deck} = pastedDeck(text, 'Adeline');
    assert.equal(deck.commanders[0].cardName, 'Adeline');
    assert.equal(deck.cards[0].amount, 99);
  }
  assert.equal(pastedDeck('[Commander]\nA\nB\n[Deck]\n98 Forest').deck.commanders.length, 2);
  assert.equal(pastedDeck('Adeline\n' + 'Plains\n'.repeat(99)).deck.cards.length,99);
  assert.throws(() => pastedDeck('Adeline\n98 Plains'), /99 cartas/);
  assert.throws(() => pastedDeck('Adeline\n99 Plains','Other'), /comandante/);
});

test('saved lists are reusable, never overwrite changed files and keep guide identity',async t => {
  const dir = await mkdtemp(join(tmpdir(),'workshop-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const original = new URL('../decks/adeline-humanos.txt',import.meta.url);
  const source = await readFile(original,'utf8');
  const file = await saveList(source,'',dir);
  assert.equal(await saveList(source,'',dir),file);
  assert.equal((await deckSnapshot(original)).id,(await deckSnapshot(file)).id);
  await writeFile(file,'edited');
  await assert.rejects(saveList(source,'',dir));
  assert.equal(await readFile(file,'utf8'),'edited');
});

test('match list filters by deck identity, completed seat and legacy filename',async t => {
  const dir = await mkdtemp(join(tmpdir(),'workshop-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const setup = { type:'setup', bot:2, deck:'deck.txt' };
  const finished = { type:'finished', bot:2, status:'bot_win' };
  for (const [file,s,f] of [['a',setup,finished],['b',{...setup,deckId:'different'},finished],
    ['c',{...setup,deckId:'id',deck:'old.txt'},finished],['d',setup,{...finished,status:'incomplete'}]]) {
    await writeFile(join(dir,file+'.jsonl'), [s,{text:'x'.repeat(300000)},f].map(e=>JSON.stringify(e)).join('\n'));
  }
  assert.deepEqual((await matchesFor({id:'id'},'deck.txt',dir)).map(m=>[m.file,m.bot,m.legacy]),
    [['c.jsonl',2,false],['a.jsonl',2,true]]);
});
