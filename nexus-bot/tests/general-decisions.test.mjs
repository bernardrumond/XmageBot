import test from 'node:test';
import assert from 'node:assert/strict';
import { chooseMana, paymentOptions, priorityActions, chooseGroupCost } from '../src/main/js/mana-choice.mjs';
import { createProgressGuard } from '../src/main/js/progress-guard.mjs';

function fixture(rules, message = 'Pay {U}') {
  const battlefield = rules.map((lines,i) => ({ id: String(i), name: 'Test piece ' + i, rules: lines }));
  const self = {playerId:1,battlefield,commandList:[],manaPool:{}};
  const view = {turn:8,step:'PRECOMBAT_MAIN',myPlayerId:1,players:[self],myHand:[],stack:[]};
  const prompt = { data: {gameView:view,message} };
  const objects = battlefield.map(c=>({kind:'object',value:c.id,id:'object:'+c.id}));
  const pay = {method:'GAME_PLAY_MANA',alternatives:[...objects,{id:'cancel',kind:'boolean',value:false}]};
  const priority = {method:'GAME_SELECT',alternatives:[...objects,{id:'pass',kind:'boolean',value:false}]};
  return {battlefield,self,view,prompt,pay,priority};
}

test('unknown names: activation costs are not production and mixed abilities stay usable', () => {
  const {prompt,pay,priority} = fixture([
    ['{U}, {T}: Draw a card.'], ['{T}: Add {C}.','{U}: Untap target creature.'],
    ['<b>{T}</b>: Add {U} or {R}.'], ['Sacrifice this artifact: Add one mana of any color.']
  ]);
  assert.deepEqual(paymentOptions(prompt,pay).map(a=>a.value),['2','3']);
  assert.equal(chooseMana(prompt,pay).alternativeId,'object:2');
  assert.deepEqual(priorityActions(prompt,priority).alternatives.map(a=>a.id),['object:0','object:1','pass']);
  prompt.data.message='Pay {C}';
  assert.equal(chooseMana(prompt,pay).alternativeId,'object:1');
});

test('unknown group source and any number of eligible objects', () => {
  const {prompt,pay,battlefield} = fixture([['Tap four untapped artifacts you control: Add {U}{U}.']]);
  battlefield[0].tapped=true;
  assert.equal(chooseMana(prompt,pay).alternativeId,'object:0');
  const targets = [1,2,3,4].map(i=>({id:'target:'+i,kind:'target',value:String(i)}));
  for (const t of targets) battlefield.push({id:t.value,name:'Artifact '+t.value});
  prompt.data.message='Select untapped artifacts you control (selected 1 of 4, min 4)';
  const d={method:'GAME_TARGET',alternatives:targets,selectedTargetIds:['1']};
  assert.equal(chooseGroupCost(prompt,d).alternativeId,'target:2');
});

test('search by name and protection do not depend on known cards', () => {
  const {prompt,priority,battlefield,view}=fixture([
    ['{3}: Search your library for a card named Test piece 0, reveal it, then shuffle.'],
    ['Sacrifice this artifact: Creatures you control gain indestructible until end of turn.']
  ]);
  battlefield[0].cardTypes=['CREATURE'];
  const rows=[{cardName:'Test piece 0',amount:1}];
  assert.deepEqual(priorityActions(prompt,priority,null,rows).alternatives.map(a=>a.id),['pass']);
  rows[0].amount=2;
  view.stack=[{rules:['Destroy all creatures.']}];
  assert.deepEqual(priorityActions(prompt,priority,null,rows).alternatives,priority.alternatives);
});

test('per-seat guard ignores changing callback IDs, respects progress and selected targets', () => {
  const {prompt,pay,priority,self,view}=fixture([['{T}: Add {U}.']]);
  const guard=createProgressGuard();
  assert.equal(guard(prompt,pay),undefined);
  self.manaPool.blue=1;
  assert.equal(guard(prompt,pay),undefined);
  view.revision=99;
  assert.equal(guard(prompt,pay),'cancel');
  assert.equal(createProgressGuard()(prompt,pay),undefined);
  assert.equal(guard(prompt,pay),'pause');
  for(let i=0;i<2;i++) assert.equal(guard(prompt,priority),undefined);
  assert.equal(guard(prompt,priority),'pass');
  view.step='POSTCOMBAT_MAIN';
  assert.equal(guard(prompt,priority),undefined);
  const selection={method:'GAME_TARGET',alternatives:[{id:'done'}]};
  for (let i=1;i<6;i++) assert.equal(guard(prompt,{...selection,selectedTargetIds:[String(i)]}),undefined);
  assert.equal(guard(prompt,selection),undefined);
  assert.equal(guard(prompt,selection),undefined);
  assert.equal(guard(prompt,selection),'done');
});
