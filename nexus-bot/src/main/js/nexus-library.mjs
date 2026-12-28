import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';

// Read-only LevelDB snapshot. Never open the database as a writer or take its lock.
function cursor(buf, pos = 0) {
  return {
    get pos() { return pos; },
    take(n) {
      if (!Number.isSafeInteger(n) || n < 0 || pos+n > buf.length) throw Error('Invalid length');
      pos += n;
      return buf.subarray(pos-n,pos);
    },
    num() {
      let n = 0;
      for (let k=0; k<49; k+=7) {
        const b = this.take(1)[0];
        n += (b & 127) * 2**k;
        if (b < 128) return n;
      }
      throw Error('Invalid integer');
    },
    field() { return this.take(this.num()); },
  };
}

function decompress(bytes) {
  const c = cursor(bytes);
  const size = c.num();
  if (size > 16*1024*1024) throw Error('Oversized block');
  const out = Buffer.alloc(size);
  let i=0;
  while (i<size) {
    const tag = c.take(1)[0], kind = tag & 3, count = tag >> 2;
    if (!kind) {
      const n = 1 + (count < 60 ? count : c.take(count-59).readUIntLE(0,count-59));
      out.set(c.take(n),i);
      i+=n;
    } else {
      const length = kind === 1 ? 4+(count&7) : count+1;
      const width = 2**(kind-1);
      const delta = c.take(width).readUIntLE(0,width) + (kind===1 ? (tag&224)*8 : 0);
      if (!delta || delta>i || i+length>size) throw Error('Invalid copy');
      for (let j=0;j<length;j++,i++) out[i]=out[i-delta];
    }
  }
  return out;
}

function* block(file, offset, size) {
  const data = cursor(file,offset).take(size);
  const type = file[offset+size];
  if (type!==0 && type!==1) throw Error('Unsupported compression');
  const raw = type ? decompress(data) : data;
  const end = raw.length - 4*(1+raw.readUInt32LE(raw.length-4));
  const c = cursor(raw);
  let key = Buffer.alloc(0);
  while (c.pos<end) {
    const prefix=c.num(), extra=c.num(), n=c.num();
    if (prefix>key.length) throw Error('Invalid key');
    key = Buffer.concat([key.subarray(0,prefix),c.take(extra)]);
    yield [key,c.take(n)];
  }
}

function* table(file) {
  const footer = cursor(file,file.length-48);
  footer.num(); footer.num();
  for (const [,handle] of block(file,footer.num(),footer.num())) {
    const c=cursor(handle);
    for (const [key,value] of block(file,c.num(),c.num())) {
      const tag=key.readBigUInt64LE(key.length-8);
      yield [key.subarray(0,-8),tag>>8n,tag&1n ? value : null];
    }
  }
}

function* journal(file) {
  let parts=[];
  for (let start=0; start<file.length; start+=32768) {
    const end = Math.min(start+32768,file.length);
    for (let i=start; i+7<=end;) {
      const n=file.readUInt16LE(i+4), type=file[i+6];
      if (!type || i+7+n>end) break;
      if (type===1 || type===2) parts=[];
      parts.push(file.subarray(i+7,i+7+n));
      i+=7+n;
      if (type!==1 && type!==4) continue;
      const batch=Buffer.concat(parts);
      parts=[];
      let seq=batch.readBigUInt64LE(0);
      const c=cursor(batch,12);
      for (let left=batch.readUInt32LE(8);left>0;left--,seq++) {
        const put=c.take(1)[0];
        yield [c.field(),seq,put ? c.field() : null];
      }
    }
  }
}

export async function deckRecords(dir) {
  const latest=new Map();
  for (const name of await readdir(dir)) {
    if (!/^\d+\.(ldb|log)$/.test(name)) continue;
    const file=await readFile(join(dir,name));
    for (const [key,seq,value] of name.endsWith('.ldb') ? table(file) : journal(file)) {
      // IndexedDB user keys of type string are encoded in UTF-16BE.
      if (key[0]!==0 || key[3]!==1 || key[4]!==1 || key[5]!==41 || key.length!==88) continue;
      const id=Buffer.from(key.subarray(6)).swap16().toString('utf16le');
      if (!/^deck:[a-f0-9-]{36}$/i.test(id)) continue;
      const k=key.toString('hex');
      if (!latest.has(k) || latest.get(k).seq<seq) latest.set(k,{id,seq,value});
    }
  }
  return [...latest.values()].filter(r=>r.value);
}

// Blink wraps plain structured-clone data. Decode only the primitive, array and
// object tags used by the deck editor. Unsupported values skip just this deck.
export function decodeDeck(bytes) {
  const c=cursor(bytes), refs=[];
  c.num(); // IndexedDB record version
  if (c.take(1)[0]!==255) throw Error('Missing Blink header');
  const version=c.num();
  if (version>=21) c.take(13);
  if (c.take(1)[0]!==255) throw Error('Missing V8 header');
  c.num();
  function read(depth=0) {
    if (depth>32) throw Error('Nested data');
    let tag=c.take(1)[0];
    while (!tag) tag=c.take(1)[0];
    switch (String.fromCharCode(tag)) {
      case '"': return c.field().toString('latin1');
      case 'S': return c.field().toString('utf8');
      case 'c': return c.field().toString('utf16le');
      case 'I': { const n=c.num(); return (n>>>1)^-(n&1); }
      case 'U': return c.num();
      case 'N': return c.take(8).readDoubleLE();
      case 'T': return true;
      case 'F': return false;
      case '0': return null;
      case '_': case '-': return undefined;
      case '^': return refs[c.num()];
      case 'o': case 'a': case 'A': {
        const array=tag!==111;
        const count=array ? c.num() : 0;
        if (count>10000) throw Error('Array too large');
        const out=array ? [] : Object.create(null);
        refs.push(out);
        if (tag===65) for (let i=0;i<count;i++) out.push(read(depth+1));
        const end=tag===65 ? 36 : array ? 64 : 123;
        while (bytes[c.pos]!==end) {
          const k=read(depth+1);
          if (array ? !Number.isInteger(k) || k<0 || k>=count : typeof k!=='string') throw Error('Bad property');
          out[k]=read(depth+1);
        }
        c.take(1); c.num();
        if (array && c.num()!==count) throw Error('Bad array');
        return out;
      }
      default: throw Error('Unsupported data');
    }
  }
  return read();
}

import { parseCommanderDeck } from './commander-deck.mjs';
import { pathToFileURL } from 'node:url';

function entry(card) {
  const {cardName,amount,setCode,cardNumber}=card;
  if (typeof cardName!=='string' || !cardName.trim() || /[\r\n\0]/.test(cardName) ||
      !Number.isInteger(amount) || amount<1 || amount>100) throw Error('Invalid card');
  const edition=setCode && cardNumber ? ' ('+setCode+') '+cardNumber : '';
  if (edition && !/^ \([a-z0-9]+\) [a-z0-9*★-]+$/i.test(edition)) throw Error('Invalid printing');
  return amount+' '+cardName.trim()+edition;
}

export function convertDeck(deck) {
  if (deck.format!=='Commander' || !Array.isArray(deck.cards)) return;
  const leaders=deck.commanders?.length ? deck.commanders : [deck.commanderCard,deck.partnerCard].filter(Boolean);
  if (!leaders.length || leaders.length>2) return;
  const main=[...deck.cards];
  const commanders=leaders.map(leader=>{
    const name=typeof leader==='string' ? leader : leader.cardName;
    const index=main.findIndex(c=>c.cardName===name);
    const card=index>=0 ? main.splice(index,1)[0] : leader;
    if (typeof card!=='object' || card.amount!==1) throw Error('Invalid commander');
    return card;
  });
  const text=['Commander',...commanders.map(entry),'Deck',...main.map(entry),''].join('\n');
  const parsed=parseCommanderDeck(text);
  if (parsed.cards.reduce((n,c)=>n+c.amount,parsed.commanders.length)!==100) return;
  const name=String(deck.name || 'Deck').replace(/[\p{Cc}\p{Cf}]/gu,' ').trim();
  return {id:deck.id,label:'XMage · '+name+' — '+commanders.map(c=>c.cardName).join(' + '),text};
}

export async function discover(dir) {
  const decks=[];
  let skipped=0;
  for (const {id,value} of await deckRecords(dir)) {
    try {
      const deck=decodeDeck(value);
      if (id!=='deck:'+deck.id) throw Error('Record mismatch');
      const result=convertDeck(deck);
      if (result) decks.push(result);
      else skipped++;
    } catch { skipped++; }
  }
  return {decks:decks.sort((a,b)=>a.label.localeCompare(b.label,'pt-BR')),skipped};
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  const dir=join(process.env.LOCALAPPDATA,'today.xmage.nexus','EBWebView','Default','IndexedDB','http_tauri.localhost_0.indexeddb.leveldb');
  try { console.log(JSON.stringify(await discover(dir))); }
  catch (error) {
    if (error.code==='ENOENT' && error.path===dir) console.log(JSON.stringify({decks:[],skipped:0}));
    else process.exitCode=1;
  }
}
