import {visible,hasType,rules,costOf,manaBook,symbols} from './turn-mana.mjs';

function units(p) {
  const board=p.battlefield.filter(visible);
  const anthem=board.map(rules).join('\n').match(/^creatures you control (?:get |have |gain )[^.\n]+/gim)?.join(' ') ?? '';
  const ninjas=board.some(c=>/Whenever a Ninja you control deals combat damage to a player/i.test(rules(c)));
  return board.filter(c=>hasType(c,'CREATURE')).map(c=>{
    const text=rules(c);
    // Ignore keywords that only occur in costs, targets or triggered effects.
    const keywords=text.split('\n').filter(line=>!line.includes(':') &&
      !/^(?:when|whenever|at |if |as long|other |target |creatures? )/i.test(line)).join('\n')+'\n'+anthem;
    const ability=k=>new RegExp('(?:^|[, ]|\\n)'+k+'(?:$|[,. ]|\\n)','i').test(keywords);
    const attackGrowth = /power is equal to the number of creatures you control/i.test(text) &&
      /whenever you attack, for each opponent, create/i.test(text);
    return {id:c.id,p:Math.max(0,Number(c.power)||0),t:Math.max(0,(Number(c.toughness)||0)-(c.damage||0)),
      attackGrowth, attackTrigger:/Whenever (?:\{this\}|this creature) attacks/i.test(text),
      connect:/Whenever (?:\{this\}|this creature) deals combat damage to a player/i.test(text) ||
        ninjas && /ninjutsu\b|\bNinja creature\b/i.test(text),
      token:c.isToken, commander:/^Commander(?:$| (?:\d+ times? played|did \d+))/im.test(text),
      ownTurnOnly:/During your turn, .*?creature/i.test(text),
      artifact:hasType(c,'ARTIFACT'),colors:symbols(c).match(/[WUBRG]/g)??[],
      intimidate:ability('intimidate'),fear:ability('fear'),
      uncertain:/protection from|whenever .*?(?:blocks|becomes blocked|dies)|can't be blocked (?:by|except)/i.test(text),
      tapped:c.tapped, sick:c.summoningSickness, fly:ability('flying'), reach:ability('reach'), menace:ability('menace'),
      unblocked:/^(?:(?:\{this\}|this creature) )?can't be blocked(?: this turn)?\.?$/im.test(text),
      noBlock:/^(?:(?:\{this\}|this creature) )?can't block\.?$/im.test(text),
      trample:ability('trample'),lifelink:ability('lifelink'),safe:ability('indestructible'),
      vigilance:ability('vigilance'),first:ability('first strike'),double:ability('double strike'),
      death:ability('deathtouch'),defender:ability('defender')};
  });
}
const power=c=>c.p*(c.double?2:1);
const value=c=>power(c)+c.t+(c.commander?3:0)+(c.connect?2:0)+(c.death?2:0);
const canBlock=(a,b)=>!b.tapped && !b.noBlock && !a.unblocked && (!a.fly || b.fly || b.reach) &&
  (!a.intimidate || b.artifact || a.colors.some(color=>b.colors.includes(color))) &&
  (!a.fear || b.artifact || b.colors.includes('B'));
const dies=(c,hit,touch)=>!c.safe && hit>0 && (touch || hit>=c.t);

function commanderRisk(view, unit, defenderId) {
  const record = view.commanderDamage?.find(row => row.commanderId === unit.id);
  if (!record || !power(unit)) return unit;
  const remaining = 21 - (record.byPlayer?.[defenderId] ?? 0);
  return { ...unit, commanderDanger: remaining, commanderPressure: power(unit) * 2 + 1 >= remaining };
}

// On our turn opponents will untap before attacking. During their turn, use
// declared attackers when available and honor tapped creatures before combat.
function counterattack(view, opponent, self) {
  const ourTurn = view.activePlayerId === self.playerId;
  const groups = (view.combat ?? []).filter(g => g.defenderId === self.playerId);
  const declared = new Set(groups.flatMap(g => g.attackers));
  if (!ourTurn && view.activePlayerId !== opponent.playerId) return [];
  const beforeAttack = !declared.size;
  const seats = view.players.filter(p => !p.hasLeft && p.life>0 && p !== opponent).length;
  const team=units(opponent);
  const incoming=team.filter(c => beforeAttack ? !c.defender && (ourTurn || !c.tapped && !c.sick)
    : declared.has(c.id)).map(c => commanderRisk(view,
    beforeAttack && c.attackGrowth ? { ...c, p: c.p + seats } : c, self.playerId));
  if (beforeAttack && incoming.length && team.some(c=>c.attackGrowth)) incoming.push(attackToken());
  return incoming;
}

// Internal only. A forecast token never appears in the engine's offered IDs.
const attackToken=()=>({id:Symbol(),token:true,p:1,t:1,first:false});

export function needsBlockers(view) {
  const self = view.players.find(p => p.playerId === view.myPlayerId);
  if (!self || !units(self).some(c => !c.tapped && !c.noBlock)) return false;
  if (view.activePlayerId !== self.playerId &&
      !/^(UNTAP|UPKEEP|DRAW|PRECOMBAT_MAIN|BEGIN_COMBAT|DECLARE_ATTACKERS)$/.test(view.step)) return false;
  return view.players.filter(opponent => opponent !== self && !opponent.hasLeft).some(opponent => {
    const incoming = counterattack(view, opponent, self);
    return incoming.some(c => c.commanderPressure) ||
      incoming.reduce((sum, c) => sum + power(c), 0) >= Math.min(8, Math.ceil(self.life / 2));
  });
}

function exchange(a,blockers) {
  if (!blockers.length) {
    const damage=a.blocked && !a.trample ? 0 : power(a);
    return {damage,gain:0,lost:0,killed:0,drain:a.lifelink?damage:0,
      early:a.first || a.double ? Math.min(damage,a.p):0};
  }
  let attacker={...a}, team=blockers.map(c=>({...c}));
  let damage=0,gain=0,lost=0,killed=0,drain=0,early=0;
  for (const first of [true,false]) {
    const strikes=c=>c.double || first===c.first;
    let hit=strikes(attacker)?a.p:0;
    if (a.lifelink && (team.length || a.trample)) drain+=hit;
    const back=team.filter(strikes);
    const retaliation=back.reduce((n,c)=>n+c.p,0);
    gain+=back.reduce((n,c)=>n+(c.lifelink?c.p:0),0);
    const survivors=[];
    for (const b of team) {
      const amount=!a.trample && b===team.at(-1)?hit:Math.min(hit,a.death?1:Math.max(0,b.t));
      hit-=amount;
      if (dies(b,amount,a.death)) lost+=value(blockers.find(c=>c.id===b.id));
      else survivors.push({...b,t:b.t-amount});
    }
    if (a.trample) damage+=hit;
    if (first) early=damage-gain;
    if (dies(attacker,retaliation,back.some(c=>c.death && c.p>0))) { killed=value(a); break; }
    attacker.t-=retaliation;
    team=survivors;
  }
  return {damage,gain,lost,killed,drain,early};
}

// Beam of alternative assignments. Menace consumes two distinct blockers.
// Already assigned creatures stay assigned. The next Nexus callback is authoritative.
export function blocks(attackers,defenders,life,fixed=new Map(),width=14) {
  let beam=[{damage:0,gain:0,lost:0,killed:0,pairs:[],used:new Set(),score:0}];
  if (attackers.length>24) width=2;
  // Later lifelink cannot undo a loss in the first-strike damage step.
  const rank=s=> (Math.max(s.early,s.damage-s.gain)>=life?10000:0)+(s.damage-s.gain)*(life<=8?10:life>=25?1:2)+s.lost-s.killed+
    (s.commanderHit?10000:0)+(s.commanderDamage ?? 0)*3+(s.connections ?? 0)*4;
  for (const a of [...attackers].sort((a,b)=>power(b)-power(a))) {
    const next=[];
    for (const state of beam) {
      const free=defenders.filter(b=>!state.used.has(b.id) && canBlock(a,b));
      const choices=[[]];
      if (fixed.has(a.id)) {
        const assigned = fixed.get(a.id);
        const support = free.filter(b => !assigned.some(c => c.id === b.id));
        choices.splice(0,1,assigned);
        if (a.menace && assigned.length === 1 && support.length) choices.length=0;
        if (a.menace && assigned.length === 1 || a.trample && (a.commanderPressure || power(a)>=life)) {
          for (const b of support.slice(0,6)) choices.push([...assigned,b]);
        }
      }
      else {
        if (!a.menace) for (const b of free.slice(0,16)) choices.push([b]);
        if (a.menace || a.commanderPressure || (attackers.length<=12 && !a.safe && a.t>1 &&
            !free.some(b=>power(b)>=a.t || b.death && b.p))) {
          for (let i=0;i<Math.min(4,free.length);i++) for (const b of free.slice(i+1,6)) choices.push([free[i],b]);
        }
      }
      for (const group of choices) {
        const fight=exchange(a,group);
        const s={commanderHit:state.commanderHit || a.commanderDanger && fight.damage>=a.commanderDanger,damage:state.damage+fight.damage,gain:state.gain+fight.gain,lost:state.lost+fight.lost,
          killed:state.killed+fight.killed,pairs:state.pairs,used:state.used,
          drain:(state.drain ?? 0)+fight.drain,
          early:(state.early ?? 0)+fight.early,
          connections:(state.connections ?? 0)+Number(!!a.connect && fight.damage>0),
          commanderDamage:(state.commanderDamage ?? 0)+(a.commanderPressure ? fight.damage : 0)};
        if (group.length) {
          s.used=new Set(state.used);
          s.pairs=state.pairs.slice();
          for (const b of group) { s.used.add(b.id); s.pairs.push([b.id,a.id]); }
        }
        s.score=rank(s);
        next.push(s);
      }
    }
    beam=next.sort((a,b)=>a.score-b.score).slice(0,width);
  }
  return beam[0];
}

export function combatForecast(view,decision,rivals,identity='') {
  const self=view.players.find(p=>p.playerId===view.myPlayerId);
  if (!decision.combat && !(view.step==='DECLARE_BLOCKERS' && decision.method==='GAME_TARGET')) return;
  const own=units(self), others=rivals.map(r=>({...r,player:view.players.find(p=>p.playerId===r.id)}));
  for (const r of others) r.units=units(r.player);
  const offered=new Set(decision.alternatives.map(a=>a.value));
  const groups=view.combat ?? [];
  if (decision.combat==='blockers' || view.step==='DECLARE_BLOCKERS' && decision.method==='GAME_TARGET') {
    const incoming=groups.filter(g=>g.defenderId===self.playerId);
    const ids=new Set(incoming.flatMap(g=>g.attackers));
    const fixed=new Map();
    const taken=new Set(groups.flatMap(g=>g.blockers));
    for (const g of incoming) if (g.blockers.length)
      fixed.set(g.attackers[0],own.filter(c=>g.blockers.includes(c.id)));
    const attackers=others.flatMap(r=>r.units).filter(c=>ids.has(c.id)).map(c=>commanderRisk(view,
      {...c,blocked:incoming.some(g=>g.isBlocked && g.attackers.includes(c.id))},self.playerId));
    const lethalCommanders=attackers.filter(c=>exchange(c,fixed.get(c.id) ?? []).damage>=c.commanderDanger);
    const urgent=new Set(lethalCommanders.map(c=>c.id));
    const pressured = attackers.filter(c=>c.commanderPressure && !fixed.has(c.id)).map(c=>c.id);
    const free=own.filter(c=>!taken.has(c.id) && (!decision.combat || offered.has(c.id)));
    const result=blocks(attackers,free,self.life,fixed);
    const pairs=result.pairs.filter(([b,a])=>!taken.has(b) && (decision.combat || offered.has(a)));
    const favorable=pairs.filter(([id,target])=>{
      const a=attackers.find(c=>c.id===target), b=free.find(c=>c.id===id);
      if (!a || !b || a.uncertain || b.uncertain || fixed.has(target) || a.menace ||
          pairs.some(([other,t])=>other!==id && t===target)) return false;
      const fight=exchange(a,[b]);
      return (!fight.lost || b.token && (fight.killed>fight.lost || a.connect && !fight.damage)) &&
        (fight.killed>fight.lost || fight.damage-fight.gain<power(a));
    });
    return {incoming:attackers.reduce((n,c)=>n+power(c),0),damage:result.damage,lifeGain:result.gain,
      pairs:pairs.sort((a,b)=>Number(urgent.has(b[1]))-Number(urgent.has(a[1])) ||
        Number(pressured.includes(b[1]))-Number(pressured.includes(a[1]))).slice(0,5),
      loss:result.lost,killed:result.killed,...(result.early>=self.life && {firstStrikeLethal:true}),
      ...(favorable.length && {favorable:favorable.slice(0,5)}),
      ...(urgent.size && {commanderThreat:[...urgent]}),
      ...(pressured.length && {commanderPressure:pressured})};
  }
  if (decision.combat!=='attackers') return;
  const assigned=new Set(groups.flatMap(g=>g.attackers));
  const available=own.filter(c=>!assigned.has(c.id) && offered.has(c.id) && !c.tapped && !c.defender);
  const sorted=[...available].sort((a,b)=>power(b)-power(a));
  const trigger=own.some(c=>c.attackGrowth);
  const setup=[...(view.myHand??[]),...(self.commandList??[])].filter(visible)
    .map(c=>rules(c).match(/^(?:Commander )?ninjutsu ((?:\{[0-9WUBRGC]+\})+)/im)?.[1]).filter(Boolean);
  const book=setup.length && manaBook(self,identity);
  const ninjutsu=setup.some(cost=>book.pay(costOf({manaCostLeftStr:[cost]})));
  const rewards=trigger || ninjutsu || own.some(c=>c.attackTrigger || c.connect) ||
    self.battlefield.some(c=>/Whenever [^.\n,]*\battacks?\b/i.test(rules(c)));
  const lines=[[],sorted,sorted.filter(c=>c.vigilance||c.fly||c.unblocked),sorted.slice(0,1),
    sorted.slice(0,Math.ceil(sorted.length/2)),sorted.filter(c=>c.connect || c.attackTrigger),
    ...sorted.slice(-4).map(c=>[c])];
  const seen=new Set(), plans=[];
  const fog=others.some(enemy=>enemy.player.battlefield.some(c=>visible(c) &&
    /sacrifice [^:]+: prevent all combat damage/i.test(rules(c))));
  const counters=others.map(enemy=>{
    const incoming=counterattack(view,enemy.player,self);
    const held=blocks(incoming,own.filter(c=>!c.ownTurnOnly),self.life,new Map(),3);
    return {enemy,incoming,held};
  });
  for (const r of others) for (const line of lines) {
    const signature=r.id+':'+line.map(c=>c.id).join(',');
    if (seen.has(signature)) continue;
    seen.add(signature);
    const already=new Set(groups.filter(g=>g.defenderId===r.id).flatMap(g=>g.attackers));
    const tokens=trigger && (line.length || assigned.size) ? others.length : 0;
    const attack=[...own.filter(c=>already.has(c.id)),...line].map(c=>commanderRisk(view,
      c.attackGrowth ? {...c,p:c.p+tokens}:c,r.id));
    if (tokens) attack.push(attackToken());
    const defense=blocks(attack,r.units,r.player.life,new Map(),4);
    const strongest=attack.reduce((best,c)=>!best || power(c)>power(best)?c:best,null);
    const afterRemoval=r.removal>=2 && attack.length ?
      blocks(attack.filter(c=>c!==strongest),r.units,r.player.life,new Map(),3).damage : defense.damage;
    const guard=own.filter(c=>!c.ownTurnOnly && !c.tapped && (!line.includes(c)||c.vigilance));
    let crack=0, defenseCost=0;
    for (const {enemy,incoming,held} of counters) {
      if (enemy===r && !fog && afterRemoval-defense.gain>=r.player.life) continue;
      const hit=blocks(incoming,guard,self.life,new Map(),3);
      crack+=Math.max(0,hit.early>=self.life ? hit.early : hit.damage-hit.gain);
      defenseCost=Math.max(defenseCost, (hit.commanderHit && !held.commanderHit ? 150 : 0) +
        Math.max(0,(hit.commanderDamage ?? 0)-(held.commanderDamage ?? 0))*3 +
        Math.max(0,hit.lost-held.lost)*0.5 +
        Math.max(0,hit.damage-hit.gain-held.damage+held.gain));
    }
    const lethal=defense.damage-defense.gain>=r.player.life || defense.early>=r.player.life || defense.commanderHit;
    const window=ninjutsu && attack.some(c=>!defense.pairs.some(([,target])=>target===c.id));
    const benefit=tokens*3 + (window?4:0) + (defense.connections??0)*4 +
      line.filter(c=>c.attackTrigger).length*2;
    const score=(lethal && !fog?100:0)+(afterRemoval+defense.damage)/2-defense.gain+defense.lost-defense.killed+
      benefit+(defense.drain??0)*0.5-
      (crack>=self.life?150:crack*0.5)-defenseCost;
    plans.push({score,attack:line.map(c=>c.id),to:r.id,damage:defense.damage,ifRemoved:afterRemoval,crack,
      defenseCost,...(tokens && {tokens}),...(window && {ninjutsu:true}),...(fog && {ifFog:0})});
  }
  const best=plans.sort((a,b)=>b.score-a.score)[0];
  if (best) return {...best,attack:best.attack.slice(0,5),count:best.attack.length,scenarios:plans.length,
    ...(!assigned.size && !rewards && !available.some(c=>c.unblocked || c.uncertain) &&
      best.attack.length === 0 && plans.some(plan => plan.attack.length && plan.defenseCost > 0) &&
      plans.every(plan => !plan.attack.length || plan.score < best.score) && { stayBack: true })};
}
