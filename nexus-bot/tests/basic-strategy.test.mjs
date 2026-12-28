import test from 'node:test';
import assert from 'node:assert/strict';
import { basicStrategy } from '../src/main/js/basic-strategy.mjs';

const decide = basicStrategy({ record: { guide: { piloto: 'Proteja Adeline', linhas: [{ pecas: ['Adeline'] }] } } });
const self = { playerId: 'me', battlefield: [], manaPool: {}, commandList: [] };
const rivals = [{ playerId: 'one', life: 30, battlefield: [{id:'a',power:'1'}] },
  { playerId: 'two', life: 12, battlefield: [{id:'b',power:'4'}] }];
function pick(message, ids, method = 'GAME_TARGET', extra = {}) {
  const gameView = { myPlayerId:'me', players:[self,...rivals], myHand:[], stack:[], ...extra };
  const alternatives = ids.map(id => ({id,kind:method==='GAME_TARGET'?'target':'object',value:id}));
  return decide({data:{message,gameView}}, {answer:'alternative',method,alternatives})?.alternativeId;
}
test('falha do modelo em combate escolhe ameaça maior e oponente elegível com menor vida', () => {
  assert.equal(pick('Select attacker to block',['a','b']), 'b');
  assert.equal(pick('Select a player, planeswalker, or battle to attack',['one','two']), 'two');
  assert.equal(pick('Select a player, planeswalker, or battle to attack',['one']), 'one');
});
test('reserva peças do guia no mulligan e joga um terreno oferecido', () => {
  const myHand = [{id:'c',name:'Adeline',manaValue:3},{id:'d',name:'Other',manaValue:5},
    {id:'e',name:'Plains',cardTypes:['LAND']}];
  assert.equal(pick('bottom of your library',['c','d','e'],'GAME_TARGET',{myHand}), 'd');
  assert.equal(pick('Play spells and abilities',['e','pass'],'GAME_SELECT',
    {myHand,activePlayerId:'me',step:'PRECOMBAT_MAIN'}),'e');
});
