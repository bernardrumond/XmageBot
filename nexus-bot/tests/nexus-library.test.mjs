import test from 'node:test';
import assert from 'node:assert/strict';
import {serialize} from 'node:v8';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {convertDeck,discover} from '../src/main/js/nexus-library.mjs';
import {parseCommanderDeck} from '../src/main/js/commander-deck.mjs';

const id='12345678-1111-2222-3333-123456789abc';
const commanderCard={cardName:'Ezuri, Renegade Leader',amount:1,setCode:'SOM',cardNumber:'119'};
const deck={id,name:'Elfos · ação',format:'Commander',commanderCard,
  cards:[{cardName:'Forest',amount:99},commanderCard]};

test('Nexus: move o comandante sem duplicar, preserva impressão e ignora rascunhos',()=>{
  const out=parseCommanderDeck(convertDeck(deck).text);
  assert.deepEqual(out.commanders,[commanderCard]);
  assert.equal(out.cards[0].amount,99);
  assert.equal(convertDeck({...deck,format:'Freeform'}),undefined);
  assert.equal(convertDeck({...deck,cards:[]}),undefined);
  assert.equal(deck.cards.length,2);
});

test('Nexus: atualização e exclusão pelo diário local sem ressuscitar versões antigas',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'bot-library-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const key=Buffer.concat([Buffer.from([0,2,1,1,1,41]),Buffer.from('deck:'+id,'utf16le').swap16()]);
  const field=b=>Buffer.concat([Buffer.from(b.length<128?[b.length]:[(b.length&127)|128,b.length>>7]),b]);
  async function save(n,data) {
    const header=Buffer.alloc(12);
    header.writeBigUInt64LE(BigInt(n));
    header.writeUInt32LE(1,8);
    const value=data ? field(Buffer.concat([Buffer.from([1,255,21,254]),Buffer.alloc(12),serialize(data)])) : Buffer.alloc(0);
    const batch=Buffer.concat([header,Buffer.from([data?1:0]),field(key),value]);
    const frame=Buffer.alloc(7);
    frame.writeUInt16LE(batch.length,4);
    frame[6]=1;
    await writeFile(join(dir,n+'.log'),Buffer.concat([frame,batch]));
  }
  await save(1,deck);
  assert.match((await discover(dir)).decks[0].label,/ação/);
  await save(2,{...deck,name:'Atualizado'});
  assert.match((await discover(dir)).decks[0].label,/Atualizado/);
  await save(3,null);
  assert.deepEqual((await discover(dir)).decks,[]);
});
