import {activationCost,costOf,hasType,manaBook,payableX,rules,sourceOf,spellTax,symbols,visible} from './turn-mana.mjs';
import {createTableMemory,interaction,tableThreats} from './table-memory.mjs';
import {combatForecast,needsBlockers} from './combat-forecast.mjs';

const instant=c=>hasType(c,'INSTANT') || /(?:^|\n)Flash\b/i.test(rules(c));
const land=c=>hasType(c,'LAND');
const safeToModel=c=>!/(additional cost|as an additional cost|instead of paying|\bconvoke\b|\bdelve\b|\bimprovise\b|\baffinity\b)/i.test(rules(c));
const tokenX=c=>/^Create X \d+\/\d+ [^.\n]*creature tokens\.(?: If X is \d+ or more, destroy all other creatures\.)?$/im.test(rules(c));
const sweepAt=c=>Number(/If X is (\d+) or more, destroy all other creatures/i.exec(rules(c))?.[1]) || undefined;
const attackEngine=c=>/Whenever you attack, for each opponent, create/i.test(rules(c));
const creatures=p=>p.battlefield.filter(c=>visible(c) && hasType(c,'CREATURE'));

// The bridge's integer max can be INT_MAX. Only automate a known effect,
// with printed costs and the live bounds. Other X effects stay strategic.
export function chooseTokenX(prompt,decision,identity='') {
  if (decision.method!=='GAME_GET_AMOUNT' || decision.answer!=='integer' ||
      !/^Announce the value for \{X\}/i.test(prompt.data.message)) return;
  const view=prompt.data.gameView;
  const self=view.players.find(p=>p.playerId===view.myPlayerId);
  const spells=view.stack.filter(c=>visible(c) && c.controllerId===view.myPlayerId && !c.isAbility && symbols(c).includes('{X}'));
  if (!self || spells.length!==1) return;
  const card=spells[0];
  if (!tokenX(card) || !safeToModel(card) || card.name && !prompt.data.message.includes(card.name)) return;
  const max=payableX(card,manaBook(self,identity),spellTax(view,card));
  if (max===undefined) return;
  const value=Math.min(max,decision.limits.max);
  // A sweep can destroy our own engine. Leave that trade to the pilot.
  if (value>=sweepAt(card) && creatures(self).length) return;
  if (value>=decision.limits.min) return {key:decision.key,value};
}

function ninjaOptions(view,self,cards,offered,book) {
  if (view.activePlayerId!==self.playerId ||
      !/^(DECLARE_BLOCKERS|FIRST_COMBAT_DAMAGE|COMBAT_DAMAGE|END_COMBAT)$/.test(view.step)) return [];
  const open=new Set(view.combat.filter(g=>!g.isBlocked && !g.blockers.length).flatMap(g=>g.attackers));
  const returning=creatures(self).filter(c=>open.has(c.id)).sort((a,b)=>Number(a.power)-Number(b.power))[0];
  if (!returning) return [];
  return cards.flatMap(({card,commander})=>{
    if (!offered.has(card.id)) return [];
    const match=/^(Commander )?ninjutsu ((?:\{[0-9WUBRGC]+\})+)/im.exec(rules(card));
    if (!match || commander && !match[1]) return [];
    const cost=match[2];
    if (!book.pay(costOf({manaCostLeftStr:[cost]}))) return [];
    return [{id:card.id,cost,returnId:returning.id}];
  });
}

// Conditional on resolving the preferred line and surviving to untap. Do
// not carry floating mana, hypothetical draws or tapped stun counters over.
function nextTurn(self,identity,cards,line) {
  const played=cards.filter(x=>line?.play.includes(x.card.id));
  const sources=[...self.battlefield,...played.map(x=>x.card)].filter(visible).map(c=>
    c.tapped && (c.counters?.some(x=>/^stun$/i.test(x.name) && x.count>0) ||
      /doesn't untap during/i.test(rules(c))) ? c : {...c,tapped:false,summoningSickness:false});
  const left=cards.filter(x=>!played.includes(x));
  const drop=left.find(x=>land(x.card) && sourceOf(x.card,identity,true,sources.filter(land).length));
  if (drop) sources.push(drop.card);
  const book=manaBook({...self,manaPool:{}},identity,sources);
  const ready=left.filter(x=>!land(x.card) && safeToModel(x.card) && x.cost && x.x===undefined && book.pay(x.cost))
    .sort((a,b)=>Number(b.commander)-Number(a.commander) || b.cost.size-a.cost.size)[0];
  const variable=left.find(x=>symbols(x.card).includes('{X}') && safeToModel(x.card));
  const x=variable && payableX(variable.card,book,variable.extra);
  return {mana:book.max,...(drop && {land:drop.card.id}),...(ready && {canPlay:ready.card.id}),
    ...(x!==undefined && {maxX:x,xSource:variable.card.id})};
}

function evaluate(sequence,book,replies,rivals,beforeRamp) {
  const costs=sequence.map(x=>x.cost);
  const paid=book.pay(...costs);
  if (!paid) return;
  const reserve=replies.filter(x=>!sequence.includes(x) && book.pay(...costs,x.cost));
  const line={play:sequence.map(x=>x.card.id),left:paid.left};
  if (sequence[0].x!==undefined) line.x=sequence[0].x;
  const open=reserve.find(x=>x.kind==='counter') ?? reserve[0];
  if (open) line.hold=open.card.id;
  let base=0,downside=0,branches=1;
  const branchLoss=new Map();
  for (const action of sequence) {
    if (land(action.card)) { base+=2; continue; }
    const worth=action.x!==undefined ? Math.max(0,(action.x>=action.sweepAt ? action.sweepValue : 0)+action.x) :
      2+Math.min(6,action.cost.size)+(action.commander?3:0);
    base+=worth;
    if (action.commander && attackEngine(action.card)) base+=2;
    for (const rival of rivals) {
      for (const response of ['counter','removal','protect']) {
        const risk=rival[response];
        if (!risk || response==='counter' && /can't be countered/i.test(rules(action.card)) ||
            response==='removal' && !hasType(action.card,'CREATURE') ||
            response==='protect' && action.kind!=='removal') continue;
        branches++;
        const answer=reserve.find(x=>(x.kind==='counter' || response==='removal' && x.kind==='protect') &&
          (!beforeRamp || action!==sequence[0] || beforeRamp.pay(action.cost,x.cost)));
        const stranded=beforeRamp && action===sequence[0] && !beforeRamp.pay(...costs)
          ? sequence.slice(1).reduce((sum,x)=>sum+x.cost.size,0) : 0;
        const loss=(worth+stranded)*risk/3*(answer?0.3:1);
        branchLoss.set(rival.id,Math.max(loss,branchLoss.get(rival.id) ?? 0));
        if (loss>downside) {
          downside=loss;
          line.risk=[rival.id,response,action.card.id];
          if (answer) line.risk.push(answer.card.id);
        }
      }
    }
  }
  if (line.risk) {
    // Resolve a branch with and without spending a held response. Spent costs stay paid.
    const [,,threat,defense]=line.risk;
    const prevented=sequence.find(x=>x.card.id===threat);
    const residual=[];
    const spent=[prevented.cost];
    for (const x of sequence) {
      if (x===prevented) continue;
      if (beforeRamp && prevented===sequence[0] && !beforeRamp.pay(...spent,x.cost)) continue;
      spent.push(x.cost);
      residual.push(x.card.id);
    }
    line.ifAnswered={survives:residual};
    if (defense) {
      const reply=reserve.find(x=>x.card.id===defense);
      line.ifAnswered.afterDefense=book.pay(...costs,reply.cost).left;
    }
  }
  const secondary=[...branchLoss.values()].reduce((n,x)=>n+x,0)-downside;
  const score=base-downside*0.65-secondary*0.2+(open?3:0);
  return {score,line,branches};
}

function sequences(view,self,decision,memory,rivals) {
  const identity=memory.identity(self.playerId);
  const book=manaBook(self,identity);
  const offered=new Set(decision.alternatives.filter(a=>a.kind==='object').map(a=>a.value));
  const main=view.activePlayerId===self.playerId && /MAIN/.test(view.step) && !view.stack.length;
  const cards=[...view.myHand,...self.commandList].filter(c=>visible(c) && !/^Emblem\b/i.test(c.name)).map(card=>{
    const commander=self.commandList.includes(card);
    const extra=(commander?memory.tax(self.playerId,card.name):0)+spellTax(view,card);
    const maxX=payableX(card,book,extra);
    const x=tokenX(card)?maxX:undefined;
    const threshold=sweepAt(card);
    const sweepValue=threshold && view.players.filter(p=>!p.hasLeft && p.life>0)
      .reduce((n,p)=>n+(p===self?-3:2)*creatures(p).filter(c=>!/^indestructible\b/im.test(rules(c))).length,0);
    return {card,commander,kind:interaction(card),extra,x,maxX,sweepAt:threshold,sweepValue,
      cost:land(card)?{size:0,colored:[],generic:0}:costOf(card,extra,x)};
  });
  const ninjutsu=ninjaOptions(view,self,cards,offered,book);
  const replies=cards.filter(x=>x.kind && instant(x.card) && x.cost && safeToModel(x.card));
  const follow=cards.filter(x=>x.cost && !land(x.card) && !instant(x.card) && !x.kind && safeToModel(x.card)).slice(0,10);
  const lines=[],unverified=[];
  // A land can unlock an unoffered follow-up. Only the first step is ever actionable.
  const needed = (first,ramp) => follow.filter(x=>x!==first && (ramp || land(first.card) || offered.has(x.card.id)));
  let branches=0;
  const add=(seq,resources,beforeRamp)=>{
    const result=evaluate(seq,resources,replies,rivals,beforeRamp);
    if (!result) return false;
    branches+=result.branches;
    lines.push(result);
    return true;
  };
  for (const first of cards.filter(x=>offered.has(x.card.id)).slice(0,18)) {
    if (ninjutsu.some(a=>a.id===first.card.id)) continue;
    if (first.x===0) continue;
    if (!first.cost || !safeToModel(first.card) && !land(first.card)) { unverified.push(first.card.id); continue; }
    const drop=land(first.card);
    const resources=drop && sourceOf(first.card,identity,true,self.battlefield.filter(land).length) ?
      manaBook(self,identity,[...self.battlefield,first.card]) : book;
    if (!add([first],resources)) { unverified.push(first.card.id); continue; }
    if (!main || !safeToModel(first.card)) continue;
    // A resolved colorless mana rock can fund the next spell, never its own cost.
    const source=hasType(first.card,'ARTIFACT') && !hasType(first.card,'CREATURE') &&
      sourceOf(first.card,identity,true);
    const ramp=source && !source.seed && source.outputs.length===1 && /^C+$/.test(source.outputs[0]);
    const next=ramp ? manaBook(self,identity,[...self.battlefield,first.card]) : resources;
    const beforeRamp=ramp ? resources : undefined;
    for (const second of needed(first,ramp)) {
      if (!add([first,second],next,beforeRamp)) continue;
      for (const third of needed(first,ramp)) {
        if (third!==second) add([first,second,third],next,beforeRamp);
        if (lines.length>=120) break;
      }
      if (lines.length>=120) break;
    }
  }
  const best=new Map();
  for (const x of lines.sort((a,b)=>b.score-a.score)) if (!best.has(x.line.play[0])) best.set(x.line.play[0],x.line);
  const options=[...best.values()].slice(0,2);
  const hold=replies.find(x=>book.pay(x.cost));
  if (hold && main) options.push({play:[],hold:hold.card.id});
  const abilities=[];
  for (const c of self.battlefield.filter(c=>visible(c) && offered.has(c.id))) {
    for (const line of rules(c).split('\n')) {
      const activation=activationCost(line);
      if (!activation || activation.tap && c.tapped) continue;
      const {cost,text,tap}=activation;
      const usable=tap?manaBook(self,identity,self.battlefield.filter(x=>x!==c)):book;
      const paid=usable.pay(cost);
      branches++;
      if (!paid) continue;
      const guard=replies.find(x=>usable.pay(cost,x.cost));
      abilities.push([c.id,text,paid.left,guard?.card.id ?? '-']);
    }
  }
  const variable=cards.filter(x=>x.maxX!==undefined && offered.has(x.card.id))
    .map(x=>({id:x.card.id,maxX:x.maxX,...(x.sweepAt && {sweepAt:x.sweepAt})}));
  const commanders=cards.filter(x=>x.commander && x.cost).map(x=>({
    id:x.card.id,tax:memory.tax(self.playerId,x.card.name),cost:x.cost.size,payable:!!book.pay(x.cost)
  }));
  return {branches,options,mana:book.max,...(book.limited && {partial:true}),...(abilities.length && {abilities:abilities.slice(0,3)}),
    ...(main && {nextTurn:nextTurn(self,identity,cards,options[0])}),
    ...(commanders.length && {commanders}),
    ...(variable.length && {variable}),...(ninjutsu.length && {ninjutsu}),
    ...(unverified.length && {unverified:unverified.slice(0,3)})};
}

// Prefer a direct activation that leaves a real, untapped answer for the next window.
// Only break ties among simple sources. The server decides which callbacks follow.
export function preserveResponse(view,decision,payment,answer,identity='') {
  if (!answer || !payment || payment.generic+payment.colored.length!==1) return answer;
  const self=view.players.find(p=>p.playerId===view.myPlayerId);
  const replies=view.myHand.filter(c=>visible(c) && instant(c) && interaction(c) && safeToModel(c))
    .map(c=>costOf(c,spellTax(view,c))).filter(Boolean);
  if (!replies.length) return answer;
  const defending = needsBlockers(view);
  const candidates=decision.alternatives.filter(a=>a.kind==='object').filter(a=>{
    const card = self.battlefield.find(c=>c.id===a.value);
    if (defending && card && hasType(card,'CREATURE')) return false;
    const source=sourceOf(card,identity);
    return source && !source.seed && source.outputs.every(x=>x.length===1) &&
      (!payment.colored.length || source.outputs.includes(payment.colored[0]));
  });
  const chosen=candidates.find(a=>a.id===answer.alternativeId);
  if (!chosen || candidates.length<2) return answer;
  const cache=new Map();
  const score=a=>{
    const outputs=sourceOf(self.battlefield.find(c=>c.id===a.value),identity).outputs.join('/');
    if (!cache.has(outputs)) {
      const after=manaBook({...self,manaPool:{}},identity,self.battlefield.filter(c=>c.id!==a.value));
      cache.set(outputs,replies.filter(cost=>after.pay(cost)).length);
    }
    return cache.get(outputs);
  };
  const best=candidates.reduce((a,b)=>score(b)>score(a)?b:a,chosen);
  return best===chosen?answer:{key:decision.key,alternativeId:best.id};
}

export function createTurnPlanner() {
  const memory=createTableMemory();
  function forecast(view,decision) {
    const self=view.players.find(p=>p.playerId===view.myPlayerId);
    if (!self) return;
    const rivals=memory.assess(view);
    const risk=rivals.map(r=>[r.id,r.mana,r.blue,r.counter,r.removal,r.protect,r.seen,r.style ?? '?',Number(r.free)]);
    const threats=tableThreats(view);
    const combat=combatForecast(view,decision,rivals,memory.identity(self.playerId));
    if (combat) return {risk,threats,combat};
    if (decision.method==='GAME_SELECT' && !decision.combat) return {risk,threats,...sequences(view,self,decision,memory,rivals)};
    if (decision.method==='GAME_TARGET' || view.stack?.length) return {risk,threats};
  }
  return {observe:memory.observe,identity:memory.identity,forecast};
}
