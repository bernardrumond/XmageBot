import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { deckSnapshot, preparedDeck, renderGuide, teach } from '../src/main/js/deck-guide.mjs';
import { reviewMatch } from '../src/main/js/match-learning.mjs';
import { createMatchMemory } from '../src/main/js/match-memory.mjs';

async function temporary(t) {
  const dir = await mkdtemp(join(tmpdir(), 'nexus-learning-'));
  t.after(() => rm(dir, { recursive:true, force:true }));
  return dir;
}

function example({ data }) {
  const lesson = { id:data.amostra[0].id, tipo:'acerto', fase:'abertura', adversario:data.adversarios[0],
    evidencia:'Há fontes de mana disponíveis.', dica:'Verificar o custo das respostas.' };
  return { resumo:'Revisão simulada.', licoes:[lesson, lesson,
    { ...lesson, tipo:'erro', adversario:'geral', dica:'Conferir a curva da mão.' }] };
}

test('aprende por lista e partida, preserva a privacidade e reaplica só no confronto correto', async t => {
  const directory = await temporary(t);
  const path = join(directory,'deck.txt');
  await writeFile(path,'1 Ezuri\n1 Llanowar Elves\n98 Forest');
  const deck = await deckSnapshot(path);
  const log = join(directory, 'match.jsonl');
  const run = (model, study = example) => reviewMatch({ directory, log, deck, bot:1, model, study });
  async function write(gameId, deckId = deck.id, status = 'opponent_win') {
    const key = { gameId, questionId:12, seatId:'self' };
    const gameView = { myPlayerId:'self', myHand:[{ name:'Forest' }], players:[
      { playerId:'self', commandList:[{name:'Ezuri'}] },
      { playerId:'opp', name:'segredo', hand:[{name:'segredo'}], commandList:[{name:'Meren'}],
        battlefield:[{ name:'segredo', hideInfo:true },{ name:'segredo', faceDown:true }] }
    ] };
    const events = [
      {type:'setup',deckId,deck:'outro.txt'},
      {type:'bridge_event',event:{data:{gameView}}},
      {type:'bridge_event',bot:2,event:{data:{gameView:{myHand:[{name:'segredo'}]}}}},
      {type:'question',turn:1,message:'Mulligan?',decision:{key,alternatives:[{id:'no',kind:'boolean',value:false}]}},
      {type:'selection',source:'model'},
      {type:'answer',response:{key,alternativeId:'no'},accepted:true},
      {type:'bot_summary',status,failures:{timeout:2}},
    ];
    const sameDeck = events.filter(e => !e.bot).map(e => JSON.stringify({bot:3,...e}).replaceAll('self','third'));
    await writeFile(log,[...events.map(e => JSON.stringify({bot:1,...e})), ...sameDeck].join('\n'));
  }
  await write('g0','wrong');
  await assert.rejects(run('teacher'), /não corresponde/);
  await write('g0',deck.id,'incomplete');
  await assert.rejects(run('teacher'), /concluída/);
  await write('g1');
  const text = await run('teacher', options => {
    assert.doesNotMatch(JSON.stringify(options), /segredo|timeout/);
    assert.equal(options.data.amostra[0].mao[0],'Forest');
    return example(options);
  });
  assert.match(text,/timeout × 2/);
  assert.match(text,/baixa \(1×\)/);
  assert.match(await run('other', () => assert.fail()), /já analisada/);
  const otherSeat = await reviewMatch({ directory, log, deck, bot:3, model:'other', study:options => {
    assert.deepEqual(options.data.anteriores,[]);
    return example(options);
  }});
  assert.doesNotMatch(otherSeat,/já analisada/);
  assert.match(otherSeat,/baixa \(1×\)/);
  await write('g2');
  await assert.rejects(run('teacher', () => ({ resumo:'abc', licoes:[{}] })), /inválida/);
  assert.match(await run('other'),/média \(2×\)/);
  await write('g3');
  await run('other');
  await teach(deck,'third',null,()=>{},directory,rows => ({version:'test',faces:rows.map(()=>[{}])}),null,
    ({schema}) => ({ ...Object.fromEntries(schema.required.map(k=>[k,k])), testes:['a','b','c'],
      papeis:{c1:'a',c2:'b',c3:'c'}, linhas:deck.rows.map(c => ({pecas:[c.cardName],preparo:'a',execucao:'b',resultado:'c',interrupcao:'d'})) }));
  const prepared = await preparedDeck(path,directory);
  assert.match(renderGuide(prepared),/alta \(3×\)/);
  assert.equal(prepared.learning.licoes.length,2);
  const memory = createMatchMemory(prepared);
  const opponent = {playerId:'opp',battlefield:[],commandList:[{name:'Meren'}]};
  const context = { question:{message:'Mulligan?'}, state:{turn:1,myHand:[],stack:[],players:[{playerId:'self',battlefield:[]},opponent]} };
  const decision = {key:{seatId:'self'}};
  memory.prepare(context,decision);
  assert.equal(context.guia.licoes.length,2);
  opponent.commandList = [];
  memory.prepare(context,decision);
  assert.equal(context.guia.licoes.length,2);
  opponent.hasLeft = true;
  memory.prepare(context,decision);
  assert.equal(context.guia.licoes.length,1);
  assert.doesNotMatch(JSON.stringify(context), /Verificar o custo/);
});

const log = new URL('../logs/2026-12-28T02-30-34.098Z-9812.jsonl', import.meta.url);
const path = new URL('../build/xmage-decks/25492d06-e1bc-4415-a709-220c15bed047.txt', import.meta.url);
test('revisão simulada do log 9812, sem rede nem alteração dos guias existentes',
  {skip:!existsSync(log) || !existsSync(path)}, async t => {
    const directory = await temporary(t);
    const deck = await deckSnapshot(path);
    const report = await reviewMatch({ directory, log, deck, bot:1, model:'mock', study:options => {
      assert.deepEqual(options.data.adversarios,['Meren of Clan Nel Toth','Adeline, Resplendent Cathar']);
      assert.equal(options.data.amostra.at(-1).turno,23);
      const block = options.data.amostra.find(a => a.id === '1082');
      assert.equal(block.origem,'local (sem cota)');
      assert.equal(block.defesaCritica.poderSemBloqueio,29);
      assert.match(JSON.stringify(block.combate),/\d+\/\d+/);
      assert.ok(block.danoComandante.length);
      assert.ok(options.data.amostra.some(a => a.pergunta.includes('unblocked attacker')));
      assert.doesNotMatch(JSON.stringify(options),/Pholux|Luna1_|quota_exhausted/);
      return example(options);
    }});
    assert.match(report,/quota_exhausted × 76/);
    assert.match(report,/Derrota/);
  });
