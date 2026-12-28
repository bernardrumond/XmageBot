import test from 'node:test';
import assert from 'node:assert/strict';
import { chooseMana, paymentOptions } from '../src/main/js/mana-choice.mjs';

function pay(cost, names, hand = [], plan = '') {
  const battlefield = names.map(name => ({ name, id: name }));
  const gameView = { myPlayerId: 1, myHand: hand, players: [{ playerId: 1, battlefield, commandList: [] }] };
  const decision = { method: 'GAME_PLAY_MANA', alternatives: names.map(id => ({ id, value: id })) };
  return chooseMana({ data: { gameView, message: 'Pay ' + cost } }, decision, plan)?.alternativeId;
}
test('mana verde e aceleradores', () => {
  assert.equal(pay('{G}', ['Boreal Druid','Arcane Signet']), 'Arcane Signet');
  assert.equal(pay('{2}', ['Forest','Sol Ring']), 'Sol Ring');
  assert.equal(pay('{G}', ['Boreal Druid']), undefined);
});
test('reserva cores para combo e anulação', () => {
  const hand = [{ name: 'Combo', manaCostLeftStr: ['{G}'] }, { name: 'Other', manaCostLeftStr: ['{U}'] }];
  assert.equal(pay('{1}', ['Forest','Island'], hand, 'Combo'), 'Island');
  hand[1].cardTypes = ['INSTANT'];
  assert.equal(pay('{1}', ['Island','Forest'], hand), 'Forest');
});

import { priorityActions } from '../src/main/js/mana-choice.mjs';
test('prioridade preserva fontes até o pagamento e mantém terrenos da mão e habilidades úteis', () => {
  const battlefield = ['Forest', 'Plains', 'Sol Ring', 'Mind Stone'].map((name,id) => ({name,id}));
  const prompt = { data: { gameView: { myPlayerId: 1, players: [{ playerId: 1, battlefield }] } } };
  const alternatives = [0,1,2,3,4].map(value => ({kind:'object', value, id:'object:'+value}));
  alternatives.push({id:'pass', kind:'boolean'});
  const d = {method:'GAME_SELECT', alternatives};
  assert.deepEqual(priorityActions(prompt,d).alternatives, alternatives.slice(3));
  assert.deepEqual(priorityActions(prompt,{...d, alternatives:[alternatives[0],alternatives[5]]}).alternatives, [alternatives[5]]);
  for (const method of ['GAME_PLAY_MANA','GAME_PLAY_XMANA','GAME_TARGET'])
    assert.equal(priorityActions(prompt,{...d,method}).alternatives,alternatives);
  assert.equal(priorityActions(prompt,{...d,combat:true}).alternatives,alternatives);
});
test('Elvish Harbinger paga a última mana genérica', () => assert.equal(pay('{1}', ['Elvish Harbinger']), 'Elvish Harbinger'));

test('Birchlore no pós-combate e fontes coletivas só entram no pagamento', () => {
  const battlefield = [
    {id:'birch', name:'Birchlore Rangers', rules:['Morph {G}', '<span style="color:green">Tap two untapped Elves you control: Add one mana of any color.</span>']},
    {id:'druid', name:'Heritage Druid'},
    {id:'other', name:'Outra fonte', rules:['Tap three untapped creatures you control: Add {G}{G}{G}.']},
    {id:'mixed', name:'Mind Stone', rules:['{T}: Add {C}.<br>{1}, {T}, Sacrifice this artifact: Draw a card.']},
  ];
  const prompt = {data:{gameView:{myPlayerId:1,myHand:[],players:[{playerId:1,commandList:[],battlefield}]}}};
  const alternatives = [...battlefield.map(c=>c.id),'hand'].map(value=>({kind:'object',id:value,value}));
  alternatives.push({id:'pass',kind:'boolean',value:false});
  const decision = {method:'GAME_SELECT',alternatives};
  assert.deepEqual(priorityActions(prompt,decision).alternatives.map(a=>a.id),['mixed','hand','pass']);
  for (const method of ['GAME_PLAY_MANA','GAME_TARGET'])
    assert.equal(priorityActions(prompt,{...decision,method}).alternatives,alternatives);
});
test('Fyndhorn Elder: paga com duas Florestas antes de usar Birchlore Rangers', () => {
  const sources = ['Birchlore Rangers','Forest'];
  assert.equal(pay('{2}{G}', sources), 'Forest');
  assert.equal(pay('{2}', sources), 'Forest');
  assert.equal(pay('{1}', ['Birchlore Rangers']), 'Birchlore Rangers');
  assert.equal(pay('{G}', ['Heritage Druid']), 'Heritage Druid');
  assert.equal(pay('{C}', ['Birchlore Rangers']), undefined);
});

import { chooseGroupCost } from '../src/main/js/mana-choice.mjs';
test('custo coletivo com fonte virada e Elfos escolhidos um a um', () => {
  const battlefield = ['Birchlore Rangers','Token','Beast Whisperer','Priest of Titania'].map((name,id) =>
    ({id,name,tapped:id===0,rules:id===3 ? ['{T}: Add {G}'] : []}));
  const prompt = {data:{gameView:{myPlayerId:1,myHand:[],players:[{playerId:1,commandList:[],battlefield}]},
    message:'Select untapped Elves you control (selected 0 of 2, min 2)'}};
  const d = {method:'GAME_TARGET', alternatives:battlefield.map(({id})=>({kind:'target',id,value:id}))};
  assert.equal(chooseGroupCost(prompt,d,'Beast Whisperer').alternativeId,1);
  d.selectedTargetIds=[1];
  prompt.data.message='Select untapped Elves you control (selected 1 of 2, min 2)';
  assert.equal(chooseGroupCost(prompt,d,'Beast Whisperer').alternativeId,2);
  prompt.data.message='Choose a creature';
  assert.equal(chooseGroupCost(prompt,d),undefined);
  assert.equal(chooseMana({data:{...prompt.data,message:'Pay {2}{G}Beast Within'}},
    {method:'GAME_PLAY_MANA', alternatives:[{id:'birch',value:0}]}).alternativeId,'birch');
});


test('Selfless Spirit espera uma ameaça e continua disponível antes do dano ou em resposta a destruição', () => {
  const spirit = { id:'s', name:'Selfless Spirit', cardTypes:['CREATURE'],
    rules:['Flying', 'Sacrifice {this}: Creatures you control gain indestructible until end of turn.'] };
  const ally = { id:'a', cardTypes:['CREATURE'] };
  const battlefield = [spirit, ally];
  const view = {myPlayerId:1,players:[{playerId:1,battlefield}],step:'POSTCOMBAT_MAIN',stack:[]};
  const decision = {method:'GAME_SELECT',alternatives:[{kind:'object',value:'s',id:'object:s'},{kind:'boolean',id:'pass'}]};
  const options = () => priorityActions({data:{gameView:view}},decision).alternatives.map(a=>a.id);
  assert.deepEqual(options(),['pass']);
  view.stack=[{rules:['Exile target creature.']}];
  assert.deepEqual(options(),['pass']);
  view.stack=[{rules:['Destroy all creatures.']}];
  assert.deepEqual(options(),['object:s','pass']);
  view.stack=[];
  view.step='DECLARE_BLOCKERS';
  view.combat=[{attackers:['enemy'],blockers:['a']}];
  assert.deepEqual(options(),['object:s','pass']);
  battlefield.pop();
  assert.deepEqual(options(),['pass']);
});

test('T17 paga Snap e Mana Drain sem consumir primeiro a única fonte independente', () => {
  const dual = {id:'dual',rules:['{T}: Add {U}.','{T}: Add {B}.']};
  const filter = {id:'signet',rules:['{1}, {T}: Add {U}{B}.']};
  const self = {playerId:1,commandList:[],battlefield:[dual,filter,{...filter,id:'catacombs'}]};
  const prompt = {data:{gameView:{myPlayerId:1,myHand:[],players:[self]},message:'Pay {1}{U}Snap'}};
  const d = {method:'GAME_PLAY_MANA',alternatives:self.battlefield.map(({id})=>({id,value:id,kind:'object'}))};
  assert.equal(chooseMana(prompt,d).alternativeId,'catacombs');
  prompt.data.message='Pay {U}{U}Mana Drain';
  assert.equal(chooseMana(prompt,d).alternativeId,'catacombs');
  prompt.data.message='Pay {1}Darkwater Catacombs';
  assert.equal(chooseMana(prompt,d).alternativeId,'dual');
  d.alternatives.shift();
  assert.deepEqual(paymentOptions(prompt,d),[]);
  self.manaPool={black:1};
  assert.equal(paymentOptions(prompt,d).length,2);
});

