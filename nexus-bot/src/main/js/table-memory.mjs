import {hasType,manaBook,visible,rules,symbols} from './turn-mana.mjs';
import {commanderColors} from './deck-strategy.mjs';

export function interaction(card) {
  const text=rules(card);
  if (/counter target (?:[\w -]+ )?spell\b/i.test(text)) return 'counter';
  if (/destroy target|exile target|return target .* to .*hand|deals? \d+ damage to (?:any|target)/i.test(text)) return 'removal';
  if (/hexproof|indestructible|phase out|protection from|prevent all combat damage/i.test(text)) return 'protect';
  if (/(destroy|exile) all (?:other )?(creatures|nonland|permanents)/i.test(text)) return 'wipe';
}

// Public board pressure. A global evasion/indestructibility effect scales
// with the army it protects, including threats with zero printed power.
export function tableThreats(view) {
  const threats=[];
  for (const p of view.players) {
    if (p.playerId===view.myPlayerId || p.hasLeft || p.life<=0) continue;
    const board=p.battlefield.filter(visible);
    const army=board.filter(c=>hasType(c,'CREATURE')).length;
    let power=0, top=0, source;
    for (const c of board) {
      const text=rules(c);
      const hit=hasType(c,'CREATURE') ? Math.max(0,Number(c.power)||0) * (/^Double strike\b/im.test(text)?2:1) : 0;
      power+=hit;
      const commander=view.commanderDamage?.find(row=>row.commanderId===c.id);
      const dealt=commander?.byPlayer?.[view.myPlayerId]??0;
      let weight=hit;
      if (commander) weight+=2+dealt+(dealt+hit>=21 ? 30:0);
      if (/^Creatures you control .*?(?:flying|indestructible|double strike|trample)/im.test(text))
        weight+=3*army;
      if (/^(?:whenever|at the beginning).*?(?:create|draw|put .*? into your hand|each opponent loses|return .*?battlefield)/im.test(text))
        weight+=4;
      if (weight>top) { top=weight; source=c.id; }
    }
    threats.push({id:p.playerId,score:power+top,source,power});
  }
  return threats.sort((a,b)=>b.score-a.score);
}

const archetypes=new Map([
  ["Yuriko, the Tiger's Shadow",'tempo'],['Adeline, Resplendent Cathar','tokens'],
  ['Urza, Lord High Artificer','artifacts'],['Ezuri, Renegade Leader','elves'],
  ['Meren of Clan Nel Toth','recursion']
]);

// Evidence is per seat and per game. No opponent hand, library, private look or deck file.
export function createTableMemory() {
  const profiles=new Map();
  function forSeat(id) {
    if (!profiles.has(id)) profiles.set(id,{seen:new Set(),colors:new Set(),counts:{},cast:new Set(),tax:new Map()});
    return profiles.get(id);
  }
  function observe(view) {
    for (const p of view.players) {
      const memory=forSeat(p.playerId);
      const commanders=(p.commandList ?? []).filter(c=>visible(c) && !/^Emblem\b/i.test(c.name));
      const marked=(p.battlefield??[]).filter(c=>visible(c) && /^Commander(?:$| \d+ times? played)/im.test(rules(c)));
      for (const c of [...commanders,...marked]) {
        const count=Number(rules(c).match(/Commander\s+(\d+) times? played from the command zone/i)?.[1]);
        if (count>0) memory.tax.set(c.name,Math.max(2*count,memory.tax.get(c.name)??0));
        if (!c.name || memory.seen.has('cmd:'+c.name)) continue;
        memory.seen.add('cmd:'+c.name);
        memory.archetype ??= archetypes.get(c.name);
        for (const color of commanderColors(c) ?? symbols(c).match(/[WUBRG]/g) ?? []) memory.colors.add(color);
      }
      function record(c) {
        if (!visible(c) || !c.name || c.isAbility || c.isToken || memory.seen.has(c.name)) return;
        memory.seen.add(c.name);
        const type=interaction(c);
        if (type) memory.counts[type]=(memory.counts[type] ?? 0)+1;
        if (['Force of Will','Force of Negation','Fierce Guardianship','Pact of Negation'].includes(c.name))
          memory.free=true;
      }
      for (const zone of [p.battlefield,p.graveyard,p.exile,commanders]) for (const card of zone ?? []) record(card);
      for (const c of view.stack ?? []) {
        if (!visible(c) || c.controllerId!==p.playerId || c.isAbility) continue;
        record(c);
        // Count a cast only if the commander moved from its zone to the stack.
        if (memory.previous?.has(c.name) && !commanders.some(x=>x.name===c.name) && !memory.cast.has(c.id)) {
          memory.cast.add(c.id);
          memory.tax.set(c.name,(memory.tax.get(c.name) ?? 0)+2);
        }
      }
      memory.previous=new Set(commanders.map(c=>c.name));
    }
  }
  function assess(view) {
    const rivals=[];
    for (const p of view.players) {
      if (p.playerId===view.myPlayerId || p.hasLeft || p.life<=0) continue;
      const m=forSeat(p.playerId);
      const book=manaBook(p,[...m.colors].join(''));
      const [w,u,b,r,g]=book.available;
      const cards=p.handCount>0, deep=p.handCount>=4;
      const known=m.counts;
      const ready=p.battlefield.filter(c=>visible(c) && !c.tapped).map(rules);
      const ability=pattern=>ready.some(text=>text.split('\n').some(line=>
        /^(?:\{T\}|Sacrifice [^:]+):/i.test(line) && pattern.test(line)));
      // Ordinal scenarios, not probabilities. Tapped-out blue can still interact.
      const counter=!cards ? 0 : u>=2 && (deep || known.counter) ? 3 :
        u>=2 || u && (deep || known.counter) || m.free ? 2 : u || m.colors.has('U') || known.counter ? 1 : 0;
      const removal=!cards ? 0 : (w||b||r) && (deep||known.removal) && book.max>=2 ? 3 :
        w||b||r||u||g && book.max>=2 ? 2 : known.removal ? 1 : 0;
      const protect=!cards ? 0 : (g||w||u) && (known.protect||deep) ? 2 : g||w||u||known.protect ? 1 : 0;
      rivals.push({id:p.playerId,style:m.archetype ?? (known.counter>=2?'control':undefined),
        mana:book.max,blue:u,
        counter:ability(/counter target .*spell/i)?3:counter,
        removal:ability(/destroy target|exile target|return target .*hand/i)?3:removal,
        protect:ability(/indestructible|hexproof|prevent all combat damage/i)?3:protect,
        seen:known.counter ?? 0,free:!!m.free});
    }
    return rivals;
  }
  return {observe,assess,identity:id=>[...forSeat(id).colors].join(''),
    tax:(id,name)=>forSeat(id).tax.get(name) ?? 0};
}
