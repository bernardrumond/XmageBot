import test from 'node:test';
import assert from 'node:assert/strict';
import {deckStats,serializeDeck,variant} from '../src/main/js/montar-deck.mjs';
import {parseCommanderDeck,readCommanderDeck} from '../src/main/js/commander-deck.mjs';

test('calcula mãos sem reposição e preserva edição e lista original',async()=>{
  const deck=await readCommanderDeck(new URL('../decks/ezuri-elfos.txt',import.meta.url));
  assert.equal(deckStats(deck).terrenos,39);
  assert.equal(deckStats(deck).abertura0ou1,15.71);
  assert.throws(()=>variant(deck,[['Forest','Island']]),/identidade/);
  assert.throws(()=>variant(deck,[['Forest','Elvish Mystic']]),/duplicada/);
  assert.throws(()=>variant(deck,[['Ezuri, Renegade Leader','Forest']]),/indisponível/);
  assert.equal(deckStats(variant(deck,[['Forest','Quirion Ranger']])).terrenos,38);
  assert.equal(deckStats(deck).terrenos,39);
  for(const name of ['adeline','ezuri','yuriko','meren','urza']){
    const list=await readCommanderDeck(new URL('../docs/variantes/'+name+'.txt',import.meta.url));
    assert.deepEqual(parseCommanderDeck(serializeDeck(list)),list);
    const s=deckStats(list);
    assert.equal(s.terrenos+s.curva0a5e6Mais.reduce((a,b)=>a+b),99);
    if(name==='yuriko') assert.equal(s.terrenoNoVerso,1);
  }
});
