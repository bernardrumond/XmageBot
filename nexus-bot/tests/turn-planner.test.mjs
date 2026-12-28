import test from 'node:test';
import assert from 'node:assert/strict';
import {costOf,manaBook} from '../src/main/js/turn-mana.mjs';
import {createTableMemory} from '../src/main/js/table-memory.mjs';
import {createTurnPlanner,preserveResponse} from '../src/main/js/turn-planner.mjs';
import {combatForecast} from '../src/main/js/combat-forecast.mjs';
import {createPilotEncoder,pilotInput} from '../src/main/js/pilot-encoder.mjs';

const land=(id,name='Island',...rules)=>({id,name,rules,cardTypes:['LAND']});
const unit=(id,p,t,...rules)=>({id,name:id,power:p,toughness:t,cardTypes:['CREATURE'],rules});
const seat=(playerId,...battlefield)=>({playerId,battlefield,life:20,handCount:5,commandList:[],graveyard:[],exile:[],manaPool:{}});
const table=(...players)=>({players,turn:5,step:'PRECOMBAT_MAIN',activePlayerId:'a',myPlayerId:'a',combat:[],myHand:[],stack:[]});
const decision=(...ids)=>({method:'GAME_SELECT',alternatives:ids.map(value=>({kind:'object',id:'object:'+value,value}))});
const cost=s=>costOf({manaCostLeftStr:[s]});
const counter={id:'reply',name:'Counterspell',cardTypes:['INSTANT'],manaCostLeftStr:['{U}','{U}'],rules:['Counter target spell.']};

test('mana distingue escolha de produção conjunta, filtros, criatura nova e custo colorido',()=>{
  const dual=land('d','Dual','{T}: Add {U} or {B}.');
  const f=land('f','Filter','{1}, {T}: Add {U}{B}.');
  const other={...f,id:'g'};
  assert.equal(manaBook(seat('a',dual)).pay(cost('{U}{B}')),undefined);
  assert.equal(manaBook(seat('a',f,other)).max,0);
  assert.equal(manaBook(seat('a',dual,f)).pay(cost('{1}{U}')).left,0);
  assert.equal(manaBook(seat('a',dual,f)).pay(cost('{U}{U}')),undefined);
  assert.ok(manaBook(seat('a',dual,f,other)).pay(cost('{U}{U}')));
  assert.equal(manaBook(seat('a',{...unit('x',1,1,'{T}: Add {G}.'),summoningSickness:true})).max,0);
  assert.equal(cost('{X}{B}'),undefined);
  assert.equal(manaBook(seat('a',land('ring','Ring','{T}: Add {C}{C}.'))).pay(cost('{2}')).left,0);
});

test('preserva as duas ilhas na última mana genérica quando há resposta UU',()=>{
  const v=table(seat('a',land('i1'),land('i2'),land('f','Forest')));
  v.myHand=[counter];
  const answer=preserveResponse(v,decision('i1','i2','f'),cost('{1}'),{alternativeId:'object:i1'});
  assert.equal(answer.alternativeId,'object:f');
});

test('memória separa jogadores, ignora cartas privadas e não conta duas vezes a mesma anulação',()=>{
  const mem=createTableMemory(), foe=seat('b',land('i1'),land('i2'));
  const v=table(seat('a'),foe,seat('c'));
  foe.hand=[counter]; foe.library=[counter]; foe.exile=[{...counter,faceDown:true}];
  mem.observe(v);
  assert.equal(mem.assess(v)[0].seen,0);
  v.stack=[{...counter,controllerId:'b'}]; mem.observe(v);
  foe.graveyard=[counter]; v.stack=[]; mem.observe(v);
  foe.graveyard=[]; mem.observe(v);
  const [b,c]=mem.assess(v);
  assert.equal(b.seen,1);
  assert.equal(b.counter,3);
  assert.equal(c.seen,0);
  assert.equal(createTableMemory().assess(v)[0].seen,0);
  foe.handCount=0;
  assert.equal(mem.assess(v)[0].counter,0);
});

test('perfil guarda possibilidade de resposta grátis mesmo sem mana e observa imposto incremental',()=>{
  const mem=createTableMemory(),foe=seat('b');
  foe.graveyard=[{...counter,name:'Force of Will'}];
  const v=table(seat('a'),foe);
  const chief={...unit('cmd',3,3),name:'Captain',controllerId:'a'};
  v.players[0].commandList=[chief];mem.observe(v);
  v.players[0].commandList=[];v.stack=[chief];mem.observe(v);mem.observe(v);
  assert.equal(mem.tax('a','Captain'),2);
  assert.equal(mem.assess(v)[0].free,true);
  assert.ok(mem.assess(v)[0].counter>0);
});

test('simula terreno, mágicas futuras, anulação e mana da resposta sem alterar a mesa',()=>{
  const plan=createTurnPlanner(),v=table(seat('a',land('i1'),land('i2')),seat('b',land('u'),land('uu')));
  v.myHand=[land('f','Forest'),{...unit('bear',1,1),manaCostLeftStr:['{G}']},counter];
  const original=structuredClone(v);
  plan.observe(v);
  const f=plan.forecast(v,decision('f'));
  assert.equal(f.options[0].hold,'reply');
  assert.deepEqual(f.options[0].play,['f','bear']);
  assert.deepEqual(f.options[0].risk,['b','counter','bear','reply']);
  assert.equal(f.options[0].ifAnswered.afterDefense,0);
  assert.deepEqual(f.options[0].ifAnswered.survives,['f']);
  assert.deepEqual(v,original);
});

test('reconhece imposto de Thalia, habilidade com custo e não usa a própria fonte duas vezes',()=>{
  const plan=createTurnPlanner();
  const v=table(seat('a',land('l','Util','{T}: Add {C}.','{1}, {T}: Draw a card.')),seat('b',unit('t',2,1,'Noncreature spells cost {1} more to cast.')));
  v.myHand=[{id:'spell',manaCostLeftStr:['{1}'],cardTypes:['ARTIFACT']}];
  plan.observe(v);
  const f=plan.forecast(v,decision('spell','l'));
  assert.deepEqual(f.unverified,['spell']);
  assert.equal(f.abilities,undefined);
  v.players[0].battlefield.push(land('i'));
  assert.equal(plan.forecast(v,decision('spell','l')).abilities[0][2],0);
});

test('bloqueio escolhe voador com vínculo, trata atropelar, iniciativa e ameaça',()=>{
  const b=unit('angel',3,3,'Flying','Lifelink');
  const a=unit('dragon',6,6,'Flying','Trample');
  const v=table(seat('a',b,unit('ground',7,7)),seat('b',a));
  v.players[0].life=3;
  v.combat=[{defenderId:'a',attackers:['dragon'],blockers:[]}];
  const get=()=>combatForecast(v,{...decision('angel','ground'),combat:'blockers'},[{id:'b'}]);
  assert.equal(get().damage,3);
  assert.equal(get().lifeGain,3);
  assert.deepEqual(get().pairs,[['angel','dragon']]);
  a.rules.push('First strike');
  assert.equal(get().lifeGain,0);
  a.rules=['Flying','Menace'];
  assert.equal(get().damage,6);
  v.players[0].battlefield[1].rules=['Reach'];
  assert.equal(get().damage,0);
});

test('ataque compara defesa inimiga, remoção e contra-ataque de um terceiro jogador',()=>{
  const v=table(seat('a',unit('x',5,5,'Vigilance')),seat('b'),seat('c',unit('y',8,8,'Flying')));
  const f=combatForecast(v,{...decision('x'),combat:'attackers'},[{id:'b',removal:3},{id:'c',removal:0}]);
  assert.equal(f.to,'b');
  assert.equal(f.damage,5);
  assert.equal(f.ifRemoved,0);
  assert.equal(f.crack,8);
  assert.ok(f.scenarios>=4);
});

test('compressão conserva IDs de cópias, referências da simulação e contrato de restauração',()=>{
  const uuid=i=>'00000000-0000-0000-0000-00000000000'+i;
  const p={...seat(uuid(1),land(uuid(2)),land(uuid(3))),seat:'P1'};
  const state={...table(p),revealed:[],exiles:[],commanderDamage:[],cardText:[]};
  const w=createPilotEncoder()({...decision(uuid(2)),key:{questionId:7},answer:'alternative'},
    {state,question:{},history:[],match:{reviews:[]},forecast:{options:[{play:[uuid(2)]}]}});
  const wire=JSON.parse(pilotInput(w.decision,w.context));
  const ids=wire.context.state.players[0].battlefield[0].ids;
  assert.equal(ids.length,2);
  assert.equal(wire.context.forecast.options[0].play[0],ids[0]);
  assert.equal(w.restore({alternativeId:wire.decision.alternatives[0]}).alternativeId,'object:'+uuid(2));
});

test('Sol Ring só gera mana depois de resolver e a anulação corta a continuação',()=>{
  const plan=createTurnPlanner(),v=table(seat('a',land('p','Plains')),seat('b',land('x'),land('y')));
  v.myHand=[{id:'ring',cardTypes:['ARTIFACT'],manaCostLeftStr:['{1}'],rules:['{T}: Add {C}{C}.']},
    {...unit('bot',2,2),manaCostLeftStr:['{2}']}];
  plan.observe(v);
  const options=plan.forecast(v,decision('ring')).options;
  assert.deepEqual(options[0].play,['ring','bot']);
  assert.deepEqual(options[0].risk,['b','counter','ring']);
  assert.deepEqual(options[0].ifAnswered.survives,[]);
  v.players[0].battlefield=[];
  assert.deepEqual(plan.forecast(v,decision('ring')).options,[]);
});

test('dano de comandante exige bloqueio mesmo com 40 de vida',()=>{
  const v=table(seat('a',unit('def',1,1)),seat('b',unit('general',4,4)));
  v.players[0].life=40;
  v.commanderDamage=[{commanderId:'general',byPlayer:{a:17}}];
  v.combat=[{defenderId:'a',attackers:['general'],blockers:[]}];
  const f=combatForecast(v,{...decision('def'),combat:'blockers'},[{id:'b'}]);
  assert.deepEqual(f.pairs,[['def','general']]);
  assert.deepEqual(f.commanderThreat,['general']);
});
