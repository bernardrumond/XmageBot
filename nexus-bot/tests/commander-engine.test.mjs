import assert from 'node:assert/strict';
import test from 'node:test';
import {createReadStream,existsSync} from 'node:fs';
import {createInterface} from 'node:readline';
import {SeatView} from '../src/main/js/seat-view.mjs';
import {seatPrompt} from '../src/main/js/seat-prompt.mjs';
import {decisionFromPrompt} from '../src/main/js/decision-contract.mjs';
import {decisionCommand} from '../src/main/js/decision-answer.mjs';
import {createLunaController} from '../src/main/js/luna-controller.mjs';
import {MatchDecisionBudget} from '../src/main/js/match-decision-budget.mjs';
import {createTurnPlanner,chooseTokenX} from '../src/main/js/turn-planner.mjs';
import {createBlockGuard} from '../src/main/js/block-guard.mjs';
import {chooseMana,paymentOptions,priorityActions} from '../src/main/js/mana-choice.mjs';
import {manaBook,payableX,sourceOf} from '../src/main/js/turn-mana.mjs';
import {initial,playing} from './local-session.mjs';

const unit=(id,power,toughness,...rules)=>({id,power,toughness,rules,cardTypes:['CREATURE']});
const player=(playerId,...battlefield)=>({playerId,battlefield,life:40,commandList:[],manaPool:{}});
const table=(...players)=>({players,myPlayerId:'a',activePlayerId:'a',step:'PRECOMBAT_MAIN',myHand:[],combat:[],stack:[]});
const select=(...ids)=>({method:'GAME_SELECT',key:{questionId:3},alternatives:ids.map(value=>({id:'object:'+value,kind:'object',value}))});
const land=id=>({id,name:'Plains',cardTypes:['LAND'],rules:['{T}: Add {W}.']});

test('cota esgotada entrega simulação ao piloto local e habilidade única de Delve avança sem pedido',async t=>{
  const {session,socket}=await playing(t);
  const id='00000000-0000-4000-8000-000000000011';
  const gameView={...initial,turn:4,step:'PRECOMBAT_MAIN',activePlayerId:'a',
    priorityPlayerName:'Alice',special:false,myHand:{[id]:land(id)},canPlayObjects:{objects:{[id]:{}}}};
  let calls=0, reason;
  const bot=createLunaController(session,{
    budget:new MatchDecisionBudget({gameId:session.gameId,limitUsd:'1'}),maxOutputTokens:256,
    transport(){calls++; return {status:429,headers:new Headers(),json:async()=>({error:{code:'insufficient_quota'}})};},
    failurePolicy:'local',observeSelection:(_who,code)=>{reason=code;},
    fallbackStrategy:(_prompt,d,_history,f)=>({key:d.key,alternativeId:'object:'+f.options[0].play[0]})
  });
  t.after(()=>bot.close());
  socket.event('GAME_SELECT',3,{gameView,message:'Play spells and abilities'});
  assert.equal((await bot.step()).accepted,true);
  assert.equal(reason,'quota_exhausted');
  socket.event('GAME_CHOOSE_ABILITY',4,{gameView,message:'Alice',choices:{[id]:'1. Exile up to two cards from your graveyard: Delve'}});
  assert.equal((await bot.step()).accepted,true);
  assert.deepEqual(socket.answers.map(a=>a.args.value),[id,id]);
  assert.equal(calls,1);
});

test('não oferece a compra da pedra sem mana independente e considera mana já flutuando',()=>{
  const effect='{1}, {T}, Sacrifice {this}: Draw a card.';
  const rock={id:'rock',cardTypes:['ARTIFACT'],rules:['{T}: Add {C}.',effect]};
  const v=table(player('a',rock));
  const prompt={data:{gameView:v,priorityAbilities:{rock:{other:[effect],mana:true}}}};
  const d=select('rock');
  d.alternatives.push({id:'pass'});
  assert.deepEqual(priorityActions(prompt,d).alternatives,[{id:'pass'}]);
  v.players[0].manaPool.colorless=1;
  assert.equal(priorityActions(prompt,d).alternatives.length,2);
  assert.deepEqual(createTurnPlanner().forecast(v,d).abilities,[['rock','{1}',0,'-']]);
});

test('bloqueia sem letal, conserva a criatura contra iniciativa, respeita evasão e o estado bloqueado',()=>{
  const defender=unit('guard',3,4);
  const attacker=unit('swing',3,3);
  const v=table(player('a',defender),player('b',attacker));
  v.combat=[{attackers:['swing'],defenderId:'a',blockers:[]}];
  v.step='DECLARE_BLOCKERS';
  const d={...select('guard'),combat:'blockers'};
  const forecast=()=>createTurnPlanner().forecast(v,d).combat;
  const block=()=>createBlockGuard()(v,d,undefined,forecast());
  assert.equal(block().alternativeId,'object:guard');
  attacker.rules=['First strike','Deathtouch'];
  assert.equal(block(),undefined);
  attacker.rules=['Flying'];
  assert.deepEqual(forecast().pairs,[]);
  defender.rules=['Reach'];
  assert.equal(block().alternativeId,'object:guard');
  attacker.rules=['Intimidate'];
  assert.deepEqual(forecast().pairs,[]);
  defender.cardTypes.push('ARTIFACT');
  assert.equal(block().alternativeId,'object:guard');
  v.combat[0].isBlocked=true;
  defender.tapped=true;
  assert.equal(forecast().damage,0);
  attacker.rules=['Trample'];
  assert.equal(forecast().damage,3);
});

test('não impõe freio em evasão nem omite gatilho de quem ficou fora do combate',()=>{
  const v=table(player('a',unit('scout',1,1,"{this} can't be blocked."),
    {...unit('leader',2,4,"{this}'s power is equal to the number of creatures you control.",
      'Whenever you attack, for each opponent, create a 1/1 token.'),summoningSickness:true}),
    player('b',unit('b1',1,1)),player('c'));
  const d={...select('scout'),combat:'attackers'};
  const f=createTurnPlanner().forecast(v,d).combat;
  assert.deepEqual(f.attack,['scout']);
  assert.equal(f.tokens,2);
  assert.equal(f.stayBack,undefined);
});

test('custo variável respeita X repetido, impostos, cor e máximo real do callback',()=>{
  const v=table(player('a',...Array.from({length:8},(_,i)=>land(String(i)))),
    player('b',unit('tax',2,1,'Noncreature spells cost {1} more to cast.')));
  const double={id:'double',manaCostLeftStr:['{X}{X}{W}'],cardTypes:['ARTIFACT']};
  const book=manaBook(v.players[0]);
  assert.equal(payableX(double,book,1),3);
  assert.equal(payableX({manaCostLeftStr:['{X}{U}']},book),undefined);
  v.myHand=[double];
  const forecast=createTurnPlanner().forecast(v,select('double'));
  assert.deepEqual(forecast.variable,[{id:'double',maxX:3}]);
  v.stack=[{controllerId:'a',cardTypes:['SORCERY'],manaCostLeftStr:['{X}{W}{W}'],
    rules:['Create X 1/1 white Soldier creature tokens. If X is 5 or more, destroy all other creatures.']}];
  const prompt={data:{gameView:v,message:'Announce the value for {X}'}};
  const d={method:'GAME_GET_AMOUNT',answer:'integer',limits:{min:0,max:100}};
  assert.equal(chooseTokenX(prompt,d).value,5);
  d.limits.max=3;
  assert.equal(chooseTokenX(prompt,d).value,3);
  d.limits.max=100;
  v.players[0].battlefield.push(unit('keep',3,4));
  assert.equal(chooseTokenX(prompt,d),undefined);
});

test('a mesma pedra não paga duas vezes, mas pode ser virada por Urza e preserva a fonte restrita',()=>{
  const urza=unit('u',1,4,'Tap an untapped artifact you control: Add {U}.');
  const rock={id:'rock',cardTypes:['ARTIFACT'],rules:['{T}: Add {C}.','{1}, {T}, Sacrifice {this}: Draw a card.']};
  const v=table(player('a',urza,rock));
  assert.equal(manaBook(v.players[0]).max,1);
  assert.equal(manaBook(v.players[0]).available[1],1);
  const path={id:'path',rules:["{T}: Add one mana of any color in your commander's color identity. When that mana is spent to cast a creature spell that shares a creature type with your commander, scry 1."]};
  const cavern={id:'cavern',rules:['{T}: Add {C}.','{T}: Add one mana of any color. Spend this mana only to cast a creature spell of the chosen type.']};
  assert.deepEqual(sourceOf(cavern,'UB').outputs,['C']);
  v.players[0].battlefield.push(path,cavern);
  assert.equal(chooseMana({data:{gameView:v,message:'Pay {U}'}},{...select('cavern','path'),method:'GAME_PLAY_MANA'},
    '',undefined,'UB').alternativeId,'object:path');
});

const log=new URL('../logs/2026-12-28T02-30-34.098Z-9812.jsonl',import.meta.url);
test('replay 9812 • mana, X, Adeline, ninjutsu, Delve e Monumento sem provedor externo',
  {skip:!existsSync(log) && 'log local indisponível'},async t=>{
    const ids=new Map([[235,2],[237,2],[320,2],[321,2],[375,2],[488,2],[535,1],[542,1],[816,1],[979,1]]);
    const frames=new Map(),seats=new Map();
    for await (const line of createInterface({input:createReadStream(log)})) {
      if (!line.slice(0,100).includes('"type":"bridge_event"')) continue;
      const {event,bot}=JSON.parse(line);
      if (ids.get(event.messageId)!==bot || !event.data?.gameView) continue;
      if (!seats.has(bot)) seats.set(bot,new SeatView(event.objectId));
      const seat=seats.get(bot);
      if (!seat.update(event)) continue;
      const view=seat.snapshot;
      const prompt=seatPrompt(event,view);
      prompt.data.gameView={...view,canPlayObjects:prompt.canPlayObjects};
      frames.set(event.messageId,prompt);
      if (frames.size===ids.size) break;
    }
    assert.equal(frames.size,ids.size);
    const observed=[];
    let submitted;
    const session={
      gameId:frames.get(320).objectId,
      get seatView(){return this.pendingPrompt.data.gameView;},
      async waitForPrompt(){return this.pendingPrompt;},
      async answerDecision(answer){
        decisionCommand(decisionFromPrompt(this.pendingPrompt),answer);
        submitted=answer;
        return {accepted:true};
      }
    };
    const makeController=()=>createLunaController(session,{
      allowPartialPriority:true,provider:'openai',failurePolicy:'local',
      budget:new MatchDecisionBudget({gameId:session.gameId,limitUsd:'1'}),maxOutputTokens:256,
      transport(){throw new Error('Consulta inesperada');},
      preferLocal:()=>true,
      fallbackStrategy(prompt,d,history,f){
        observed.push(prompt.messageId);
        if (d.combat==='blockers') return {key:d.key,alternativeId:'done'};
        const id=f.combat?.attack[0] ?? f.options?.[0].play[0];
        return {key:d.key,alternativeId:'object:'+id};
      }
    });
    const controllers=new Map([[1,makeController()],[2,makeController()]]);
    t.after(()=>controllers.forEach(controller=>controller.close()));
    const play=async id=>{
      const prompt=frames.get(id);
      session.pendingPrompt=prompt;
      assert.deepEqual(await controllers.get(ids.get(id)).step(),{accepted:true},'pergunta '+id);
      return submitted;
    };
    const forecast=id=>{
      const p=frames.get(id),v=p.data.gameView;
      const plan=createTurnPlanner();
      plan.observe(v);
      return plan.forecast(v,priorityActions(p,decisionFromPrompt(p)));
    };
    assert.equal((await play(235)).alternativeId,'pass');
    assert.deepEqual(paymentOptions(frames.get(237),decisionFromPrompt(frames.get(237))),[]);
    const f=forecast(320);
    const leader=frames.get(320).data.gameView.players.flatMap(p=>p.commandList).find(c=>c.name.startsWith('Adeline'));
    assert.equal(f.options[0].play[0],leader.id);
    assert.equal(f.variable[0].maxX,2);
    assert.equal(f.variable[0].sweepAt,5);
    assert.equal(f.nextTurn.maxX,3);
    assert.equal((await play(320)).alternativeId,'object:'+leader.id);
    assert.equal((await play(321)).value,2);
    assert.equal((await play(375)).alternativeId,'object:'+forecast(375).combat.pairs[0][0]);
    assert.equal(forecast(488).combat.tokens,2);
    assert.equal((await play(488)).alternativeId,'object:'+forecast(488).combat.attack[0]);
    assert.deepEqual(observed,[320,375,488]);
    assert.equal(forecast(535).combat.stayBack,undefined);
    assert.equal(forecast(535).combat.ninjutsu,true);
    const open=frames.get(542).data.gameView.combat[0].attackers[0];
    assert.ok(forecast(542).ninjutsu.some(n=>n.returnId===open && n.cost==='{2}{U}{B}'));
    const detail=forecast(979);
    const monument=frames.get(979).data.gameView.players.flatMap(p=>p.battlefield).find(c=>c.name==='Eldrazi Monument');
    assert.equal(detail.threats[0].source,monument.id);
    assert.equal(detail.combat.killed,0);
    assert.equal((await play(816)).alternativeId,decisionFromPrompt(frames.get(816)).alternatives[0].id);
  });
