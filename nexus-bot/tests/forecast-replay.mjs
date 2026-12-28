import assert from 'node:assert/strict';
import {createReadStream,readdirSync} from 'node:fs';
import {createInterface} from 'node:readline';
import {SeatView} from '../src/main/js/seat-view.mjs';
import {seatPrompt} from '../src/main/js/seat-prompt.mjs';
import {buildDecisionContext,DecisionHistory} from '../src/main/js/decision-context.mjs';
import {preparedDeck,renderGuide} from '../src/main/js/deck-guide.mjs';
import {analyzeDeck} from '../src/main/js/deck-strategy.mjs';
import {createMatchMemory} from '../src/main/js/match-memory.mjs';
import {createPilotEncoder,pilotInput} from '../src/main/js/pilot-encoder.mjs';
import {createTurnPlanner} from '../src/main/js/turn-planner.mjs';
import {priorityActions} from '../src/main/js/mana-choice.mjs';

const logs=new URL('../logs/',import.meta.url);
const decks=new URL('../build/xmage-decks/',import.meta.url);
const studies=[null,await preparedDeck(new URL('../decks/adeline-humanos.txt',import.meta.url)),
  await preparedDeck(new URL(readdirSync(decks).find(f=>f.startsWith('25492d06')),decks))];
await analyzeDeck(studies[1].deck);
for (const suffix of ['26352','10576']) {
  const seats=studies.map(s=>s && {plan:createTurnPlanner(),memory:createMatchMemory(s),encode:createPilotEncoder(),
    history:new DecisionHistory(),guide:renderGuide(s)});
  const file=readdirSync(logs).find(f=>f.endsWith('-'+suffix+'.jsonl'));
  const totals={questions:0,before:0,after:0,lines:0,combat:0};
  const times=[];
  for await (const line of createInterface({input:createReadStream(new URL(file,logs))})) {
    const e=JSON.parse(line);
    const s=seats[e.bot];
    if (!s) continue;
    if (e.type==='bridge_event') {
      const evt=e.event;
      if (!evt.data?.gameView || !evt.method.startsWith('GAME_')) continue;
      s.seat ??= new SeatView(evt.objectId);
      if (!s.seat.update(evt)) continue;
      const view=s.seat.snapshot;
      s.plan.observe(view);
      const prompt=seatPrompt(evt,view);
      prompt.data.gameView={...view,canPlayObjects:prompt.canPlayObjects};
      s.prompt=prompt;
    }
    if (e.type==='question') {
      s.decision=e.decision;
      s.question=s.prompt;
    }
    if (e.type==='answer' && e.accepted) s.history.record(s.decision,e.response);
    if (e.type==='strategy') s.memory.accepted({key:s.decision.key},e);
    if (e.type!=='model_usage') continue;
    const p=s.question;
    assert.equal(p.messageId,e.questionId);
    const {context,decision}=buildDecisionContext(p,{history:s.history});
    const d=priorityActions(p,decision,undefined,studies[e.bot].rows);
    s.memory.prepare(context,d);
    const begin=performance.now();
    if (['GAME_SELECT','GAME_TARGET'].includes(d.method) || context.state.stack.length)
      context.forecast=s.plan.forecast(p.data.gameView,d);
    times.push(performance.now()-begin);
    const w=s.encode(d,context);
    const {key,sequence,...choice}=w.decision;
    const {forecast,...old}=structuredClone(w.context);
    if (old.match.update==='opening') {
      delete old.guia;
      delete old.match.core;
      delete old.match.opening;
      old.match.fullGuide=s.guide;
    }
    const input=pilotInput(w.decision,w.context);
    const legacy=JSON.stringify({decision:{...choice,questionId:key.questionId},context:old});
    totals.before+=legacy.length;
    totals.after+=input.length;
    totals.questions++;
    totals.lines+=forecast?.branches ?? 0;
    if (forecast?.combat) totals.combat++;
    if (forecast && /[0-9a-f]{8}-[0-9a-f]{4}-/i.test(JSON.stringify(forecast))) throw new Error('Alias ausente');
    if (e.bot===1 && suffix==='26352' && e.questionId===1622) {
      console.log('T27',forecast.combat);
      assert.equal(forecast.combat.damage-forecast.combat.lifeGain,4);
    }
    if (e.bot===2 && suffix==='10576' && [17,709].includes(e.questionId)) console.log(e.questionId,JSON.stringify(forecast));
  }
  assert.equal(totals.questions,suffix==='26352'?229:220);
  assert.ok(totals.after<totals.before);
  console.log(suffix,totals,'p95 ms',times.sort((a,b)=>a-b)[Math.ceil(times.length*.95)-1]);
}

