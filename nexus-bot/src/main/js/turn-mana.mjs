const colors = 'WUBRGC';
const fields = ['white','blue','black','red','green','colorless'];
const basics = new Map(['Plains','Island','Swamp','Mountain','Forest','Wastes'].map((name,i)=>[name,colors[i]]));
export const visible = c => c && !c.hideInfo && !c.faceDown && c.phasedIn !== false;
export const hasType = (c,t) => c.cardTypes?.includes(t);
export const rules = c => visible(c) ? (c.rules ?? []).join('\n').replace(/<br\s*\/?>/gi,'\n').replace(/<[^>]*>/g,'').replaceAll('’',"'") : '';
export const symbols = c => (c.manaCostLeftStr ?? []).join('');
export function costOf(c,extra=0,x) {
  const text=Number.isSafeInteger(x) && x>=0 ? symbols(c).replaceAll('{X}','{'+x+'}') : symbols(c);
  if (!text && c.manaValue !== 0 || !/^(?:\{(?:\d+|[WUBRGC])\})*$/.test(text)) return;
  const colored=text.match(/[WUBRGC]/g) ?? [];
  const generic=(text.match(/\d+/g) ?? []).reduce((n,x)=>n+Number(x),extra);
  return {colored,generic,size:generic+colored.length};
}

// A single X value pays each printed X, after fixed and colored requirements.
export function payableX(card,book,extra=0) {
  const count=symbols(card).match(/\{X\}/g)?.length;
  if (!count) return;
  const paid=book.pay(costOf(card,extra,0));
  if (paid) return Math.floor(paid.left/count);
}

export function activationCost(line) {
  const m=/^((?:\{(?:[WUBRGC]|\d+)\})+)(, \{T\})?(?:, (?:Sacrifice|Discard) [^:]+)?: (?!Add )/i.exec(line);
  if (m) return {text:m[1],cost:costOf({manaCostLeftStr:[m[1]]}),tap:!!m[2]};
}

export function spellTax(view,card) {
  if (hasType(card,'CREATURE')) return 0;
  return view.players.flatMap(p=>p.battlefield).filter(c=>visible(c) &&
    /(?:^|\n)Noncreature spells cost \{1\} more to cast/i.test(rules(c))).length;
}

// A source offers mutually exclusive outputs. A string such as UB is simultaneous.
export function sourceOf(c,identity='',drop=false,landCount=Infinity) {
  if (!visible(c) || c.tapped || hasType(c,'CREATURE') && c.summoningSickness && !/^(?:[^.:\n]+, )?haste\b/im.test(rules(c))) return;
  const text=rules(c);
  if (drop && /enters (?:the battlefield )?tapped/i.test(text) &&
      !(landCount<=2 && /enters tapped unless you control two or fewer other lands/i.test(text))) return;
  const basic=basics.get(c.name?.replace(/^Snow-Covered /,''));
  if (basic && !text.includes(':')) return {id:c.id,outputs:[basic],seed:0};
  let outputs=[],seed=0;
  for (const line of text.split('\n')) {
    const m=/^\s*\(?(?:(\{1\}),\s*)?\{T\}: Add ([^.]+)\.?\)?\s*(?:When that mana is spent to cast .*)?$/i.exec(line);
    if (!m) continue;
    const effect=m[2];
    let produced=[];
    if (/^(?:\{[WUBRGC]\})+$/.test(effect)) produced=[effect.replace(/[{}]/g,'')];
    else if (/^(?:\{[WUBRGC]\},? )+(?:or )?\{[WUBRGC]\}$/.test(effect) && / or /.test(effect))
      produced=effect.match(/[WUBRGC]/g);
    else if (/^one mana of any color$/i.test(effect)) produced=[...'WUBRG'];
    else if (/^one mana of any color in your commander's color identity$/i.test(effect)) produced=[...identity];
    if (!produced.length) continue;
    if (outputs.length && seed!==Number(!!m[1])) {
      // A filter alongside a free tap never removes the direct source.
      if (!seed) continue;
      outputs=[];
    }
    seed=Number(!!m[1]);
    outputs.push(...produced);
  }
  if (outputs.length) return {id:c.id,outputs:[...new Set(outputs)],seed};
}

const zero=()=>[0,0,0,0,0,0];
const sum=a=>a.reduce((n,x)=>n+x,0);
function add(pool,out) {
  const next=pool.slice();
  for (const c of out) next[colors.indexOf(c)]++;
  return next;
}

// Dynamic programming over pools, not permutations of lands. Keep one witness for
// each pool and cap the frontier on very wide boards. Unknown mana is never spent.
export function manaBook(player,identity='',sources=player.battlefield) {
  const base=fields.map(k=>Math.max(0,player.manaPool?.[k] ?? 0));
  // Urza-like tap effects can use even a new artifact creature. A rock has
  // mutually exclusive tap choices, never both its own output and the grant.
  const grants=sources.flatMap(c=>[...rules(c).matchAll(/^Tap an untapped artifact you control: Add \{([WUBRGC])\}\.?$/gim)].map(m=>m[1]));
  const known=sources.map(c=>{
    const direct=sourceOf(c,identity);
    if (!grants.length || !visible(c) || c.tapped || !hasType(c,'ARTIFACT')) return direct;
    return {id:c.id,outputs:[...new Set([...grants,...(direct && !direct.seed?direct.outputs:[])])],seed:0};
  }).filter(Boolean);
  const initial={pool:base,used:[]};
  let frontier=[initial],limited=false;
  const records=[initial];
  for (const source of known.sort((a,b)=>a.seed-b.seed).slice(0,48)) {
    const next=new Map();
    for (const state of frontier) {
      if (source.seed) next.set(state.pool.join(','),state);
      const seeds=source.seed ? state.pool.flatMap((v,i)=>v?[i]:[]) : [-1];
      for (const i of seeds) for (const out of source.outputs) {
        const pool=add(state.pool,out);
        if (i>=0) pool[i]--;
        const key=pool.join(',');
        if (!next.has(key)) next.set(key,{pool,used:[...state.used,source.id]});
      }
      if (next.size>=128) { limited=true; break; }
    }
    if (next.size) {
      frontier=[...next.values()];
      records.push(...frontier);
    }
  }
  const max=Math.max(...records.map(s=>sum(s.pool)));
  const available=colors.split('').map((_,i)=>Math.max(...records.map(s=>s.pool[i])));
  const memo=new Map();
  function pay(...costs) {
    if (costs.some(c=>!c)) return;
    const need=zero();
    for (const c of costs) for (const symbol of c.colored) need[colors.indexOf(symbol)]++;
    const total=costs.reduce((n,c)=>n+c.size,0);
    const key=need.join(',')+'/'+total;
    if (!memo.has(key)) {
      const fit=records.reduce((best,s)=>sum(s.pool)>=total && (!best || sum(s.pool)>sum(best.pool)) &&
        need.every((n,i)=>s.pool[i]>=n) ? s : best,undefined);
      memo.set(key,fit && {left:sum(fit.pool)-total,used:fit.used});
    }
    return memo.get(key);
  }
  return {max,available,pay,known,limited:limited || known.length>48};
}
