import assert from 'node:assert/strict';
import test from 'node:test';
import { createLunaController } from '../src/main/js/luna-controller.mjs';
import { MatchDecisionBudget } from '../src/main/js/match-decision-budget.mjs';
import { initial, playing } from './local-session.mjs';

const targetId = '00000000-0000-0000-0000-000000000001';
const answerId = '00000000-0000-0000-0000-000000000002';
const priority = { ...initial, priorityPlayerName: 'Alice', special: false, canPlayObjects: { objects: {} } };
const priorityMessage = 'Play instants and activated abilities';
const choice = { required: true, choices: ['Blue'] };
const forcedAmount = { min: 2, max: 2 };

async function setup(t, answer = () => assert.fail('Consulta inesperada ao modelo.'), options) {
  const { socket, session } = await playing(t);
  const budget = new MatchDecisionBudget({ gameId: session.gameId, limitUsd: '1' });
  const requests = [];
  const bot = createLunaController(session, {
    budget, maxOutputTokens: 256, notify() {},
    transport(body) {
      const request = JSON.parse(body.input[0].content[0].text);
      requests.push(request);
      const text = JSON.stringify(answer(request));
      return { status: 200, json: async () => ({
        status: 'completed', output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }],
      }) };
    },
    ...options,
  });
  return { bot, budget, requests, session, socket };
}

test('resolve alvos, escolhas, quantidades, distribuições e passos forçados sem reservar orçamento', async t => {
  const { bot, socket, requests, budget, session } = await setup(t);
  const cases = [
    ['GAME_TARGET', { flag: true, targets: [targetId] }, 'sendPlayerUUID', targetId],
    ['GAME_CHOOSE_CHOICE', { choice }, 'sendPlayerString', 'Blue'],
    ['GAME_GET_AMOUNT', forcedAmount, 'sendPlayerInteger', 2],
    ['GAME_GET_MULTI_AMOUNT', {
      min: 3, max: 3, messages: [{ min: 0, max: 5 }, { min: 1, max: 1 }],
    }, 'sendPlayerString', '2 1'],
    ['GAME_GET_MULTI_AMOUNT', {
      min: 3, max: 4, messages: [{ min: 2, max: 2 }, { min: 2, max: 4 }],
    }, 'sendPlayerString', '2 2'],
    ['GAME_SELECT', { gameView: priority, message: priorityMessage }, 'sendPlayerBoolean', false],
    ['GAME_SELECT', {
      gameView: { ...initial, step: 'DECLARE_ATTACKERS' },
      message: 'Select attackers', options: { possibleAttackers: [] },
    }, 'sendPlayerBoolean', false],
  ];
  for (const [index, [method, data]] of cases.entries()) {
    const question = socket.event(method, index + 3, { gameView: initial, ...data });
    assert.deepEqual(await bot.step(), { accepted: true });
    socket.receive({ ...question, seq: 100 + index });
    assert.equal(session.pendingPrompt, undefined);
  }
  assert.deepEqual(socket.answers.map(({ action, args }) => [action, args.value]),
    cases.map(([, , action, value]) => [action, value]));
  assert.equal(requests.length, 0);
  assert.equal(budget.snapshot().attempts, 0);
  assert.equal(budget.snapshot().reservedUsd, '0');
});

test('consulta para responder à pilha após um passe local e distingue as duas oportunidades', async t => {
  const { bot, socket, requests, budget } = await setup(t,
    () => ({ alternativeId: `object:${answerId}` }));
  const gameView = {
    ...priority,
    stack: { [targetId]: { id: targetId, name: 'Rival spell' } },
    myHand: { [answerId]: { id: answerId, name: 'Counterspell' } },
  };
  socket.event('GAME_SELECT', 3, { gameView, message: priorityMessage });
  assert.deepEqual(await bot.step(), { accepted: true });
  assert.equal(requests.length, 0);
  socket.event('GAME_SELECT', 4, {
    gameView: { ...gameView, canPlayObjects: { objects: { [answerId]: {} } } },
    message: priorityMessage,
  });
  assert.deepEqual(await bot.step(), { accepted: true });
  const [request] = requests;
  assert.equal(requests.length, 1);
  assert.equal(budget.snapshot().attempts, 1);
  assert.deepEqual(request.decision.alternatives.map(({ id }) => id), [`object:${answerId}`, 'pass']);
  assert.equal(request.context.state.stack[0].id, targetId);
  assert.deepEqual(request.context.history, [
    { questionId: 3, method: 'GAME_SELECT', answer: { kind: 'boolean', value: false } },
  ]);
  assert.deepEqual(socket.answers.map(({ action, args }) => [action, args.value]),
    [['sendPlayerBoolean', false], ['sendPlayerUUID', answerId]]);
});

test('pausa a prioridade incompleta antes de enviar um passe ou chamar o modelo', async t => {
  for (const gameView of [
    { ...priority, canPlayObjects: undefined },
    { ...priority, canPlayObjects: { objects: [] } },
    { ...priority, canPlayObjects: { objects: { [answerId]: {} } } },
    { ...priority, special: true },
    { ...priority, special: undefined },
    { ...priority, priorityPlayerName: undefined },
  ]) {
    const { bot, socket, requests, budget } = await setup(t);
    socket.event('GAME_SELECT', 3, { gameView, message: priorityMessage });
    const pause = await bot.step();
    assert.equal(pause.code, 'incomplete_priority');
    assert.deepEqual(await bot.step(), pause);
    assert.equal(socket.answers.length, 0);
    assert.equal(requests.length, 0);
    assert.equal(budget.snapshot().attempts, 0);
  }
});

test('mesa de bots usa somente ações visíveis quando a lista de prioridade é parcial', async t => {
  const { bot, socket, requests } = await setup(t, () => ({ alternativeId: 'pass' }),
    { allowPartialPriority: true });
  const hiddenOnly = { objects: { [answerId]: {} } };
  socket.event('GAME_SELECT', 3, { gameView: { ...priority, canPlayObjects: hiddenOnly }, message: priorityMessage });
  assert.deepEqual(await bot.step(), { accepted: true });
  assert.equal(requests.length, 0);
  assert.equal(socket.answers[0].args.value, false);

  const offered = { objects: { [targetId]: {}, [answerId]: {} } };
  const myHand = { [targetId]: { id: targetId, name: 'Forest', cardTypes: ['LAND'] } };
  socket.event('GAME_SELECT', 4, { gameView: { ...priority, canPlayObjects: offered, myHand }, message: priorityMessage });
  assert.deepEqual(await bot.step(), { accepted: true });
  assert.equal(requests[0].context.priorityOptionsIncomplete, true);
  assert.deepEqual(requests[0].decision.alternatives.map(a => a.id), [`object:${targetId}`, 'pass']);
});

test('mantém no modelo a escolha entre o único alvo oferecido e Done, e a distribuição com múltiplas soluções', async t => {
  const { bot, socket, requests } = await setup(t, ({ decision }) => decision.answer === 'alternative'
    ? { alternativeId: 'done' } : { values: [1, 2] });
  socket.event('GAME_TARGET', 3, {
    gameView: initial, flag: true, targets: [targetId], options: { 'UI.right.btn.text': 'Done' },
  });
  assert.deepEqual(await bot.step(), { accepted: true });
  socket.event('GAME_GET_MULTI_AMOUNT', 4, {
    gameView: initial, min: 3, max: 3, messages: [{ min: 0, max: 5 }, { min: 1, max: 2 }],
  });
  assert.deepEqual(await bot.step(), { accepted: true });
  assert.deepEqual(requests[0].decision.alternatives.map(({ id }) => id), [`target:${targetId}`, 'done']);
  assert.equal(requests.length, 2);
  assert.deepEqual(socket.answers.map(({ args }) => args.value), [false, '1 2']);
});

test('cancela o bloqueador sem alvos e ainda permite o bloqueio com outra criatura', async t => {
  const unable = '00000000-0000-0000-0000-000000000003';
  const able = '00000000-0000-0000-0000-000000000004';
  const otherAttacker = '00000000-0000-0000-0000-000000000005';
  const gameView = {
    ...initial, turn: 7, phase: 'COMBAT', step: 'DECLARE_BLOCKERS', activePlayerId: 'b',
    players: [
      { ...initial.players[0], battlefield: { [unable]: { id: unable }, [able]: { id: able } } },
      { ...initial.players[1], battlefield: { [targetId]: { id: targetId }, [otherAttacker]: { id: otherAttacker } } },
    ],
    combat: [targetId, otherAttacker].map(id => ({ defenderId: 'a', attackers: { [id]: { id } }, blockers: {} })),
  };
  const { bot, socket, requests, session } = await setup(t,
    ({ decision }) => ({ alternativeId: decision.alternatives[0].id }));
  const select = { gameView, message: 'Select blockers', options: { possibleBlockers: [unable, able] } };
  const target = { gameView, message: 'Select attacker to block', flag: false, options: { targetZone: 'BATTLEFIELD' } };
  socket.event('GAME_SELECT', 3, select);
  socket.answerResult = request => {
    if (request.args.value === unable) socket.event('GAME_TARGET', 4, { ...target, targets: [] });
    if (request.args.value === false) socket.event('GAME_SELECT', 5, select);
    if (request.args.value === able) socket.event('GAME_TARGET', 6, { ...target, targets: [targetId, otherAttacker] });
    socket.result(request, true);
  };

  assert.deepEqual(await bot.step(), { accepted: true });
  assert.deepEqual(await bot.step(), { accepted: true });
  assert.equal(requests.length, 1, 'O cancelamento obrigatório dispensa consulta.');
  const retry = session.pendingPrompt;
  assert.deepEqual(retry.data.options.possibleBlockers, [able]);
  await assert.rejects(session.answerManual({
    key: { ...requests[0].decision.key, questionId: retry.messageId }, alternativeId: `object:${unable}`,
  }), /não foi oferecida/);
  assert.deepEqual(await bot.step(), { accepted: true });
  assert.deepEqual(await bot.step(), { accepted: true });

  const alternatives = requests.map(request => request.decision.alternatives.map(({ id }) => id));
  assert.deepEqual(alternatives, [
    [`object:${unable}`, `object:${able}`, 'done'],
    [`object:${able}`, 'done'],
    [`target:${targetId}`, `target:${otherAttacker}`, 'cancel'],
  ]);
  assert.deepEqual(socket.answers.map(({ action, args }) => [action, args.value]), [
    ['sendPlayerUUID', unable], ['sendPlayerBoolean', false], ['sendPlayerUUID', able], ['sendPlayerUUID', targetId],
  ]);
});

test('avança quando nenhum bloqueador pode bloquear e reconsidera a criatura em outro combate', async t => {
  const gameView = {
    ...initial, turn: 7, phase: 'COMBAT', step: 'DECLARE_BLOCKERS',
    players: [{ ...initial.players[0], battlefield: { [answerId]: { id: answerId } } }, initial.players[1]],
  };
  const { bot, socket, requests } = await setup(t, ({ decision }) => ({ alternativeId: decision.alternatives[0].id }));
  const select = { gameView, message: 'Select blockers', options: { possibleBlockers: [answerId] } };
  socket.event('GAME_SELECT', 3, select);
  assert.deepEqual(await bot.step(), { accepted: true });
  socket.event('GAME_TARGET', 4, { gameView, message: 'Select attacker to block', flag: false, targets: [] });
  assert.deepEqual(await bot.step(), { accepted: true });
  socket.event('GAME_SELECT', 5, select);
  assert.deepEqual(await bot.step(), { accepted: true });
  assert.equal(requests.length, 1, 'O bot conclui a declaração sem consultar o modelo de novo.');
  socket.event('GAME_SELECT', 6, { ...select, gameView: { ...gameView, turn: 9 } });
  assert.deepEqual(await bot.step(), { accepted: true });
  assert.equal(requests.length, 2);
  assert.deepEqual(socket.answers.map(({ action, args }) => [action, args.value]), [
    ['sendPlayerUUID', answerId], ['sendPlayerBoolean', false], ['sendPlayerBoolean', false],
    ['sendPlayerUUID', answerId],
  ]);
});

test('não cancela automaticamente quando a lista de alvos do bloqueio está ausente ou inválida', async t => {
  for (const targets of [undefined, null, [null], [' ']]) {
    const { bot, socket, requests } = await setup(t);
    socket.event('GAME_TARGET', 3, {
      gameView: { ...initial, step: 'DECLARE_BLOCKERS' }, message: 'Select attacker to block', flag: false, targets,
    });
    assert.equal((await bot.step()).paused, true);
    assert.equal(socket.answers.length, 0);
    assert.equal(requests.length, 0);
  }
});

test('pausa opções únicas sem obrigatoriedade comprovada ou com envio incompatível', async t => {
  const gameView = {
    ...priority, myHand: { [answerId]: { id: answerId, name: 'Visible object' } },
    canPlayObjects: { objects: { [answerId]: {} } },
  };
  const cases = [
    ['GAME_CHOOSE_CHOICE', { choice: { ...choice, required: false } }, 'incomplete_choice'],
    ['GAME_TARGET', { flag: false, targets: [targetId] }, 'incomplete_choice'],
    ['GAME_TARGET', { flag: true, targets: ['invalid'] }, 'invalid_choice'],
    ['GAME_TARGET', { flag: true, targets: [targetId], options: { chosenTargets: [targetId] } }, 'incomplete_choice'],
    ['GAME_PLAY_MANA', { gameView }, 'incomplete_choice'],
  ];
  for (const [method, data, code] of cases) {
    const { bot, socket, requests } = await setup(t);
    socket.event(method, 3, { gameView: initial, ...data });
    assert.equal((await bot.step()).code, code);
    assert.equal(socket.answers.length, 0);
    assert.equal(requests.length, 0);
  }
});

test('não aplica a escolha local com cancelamento externo já solicitado', async t => {
  const { bot, socket, requests } = await setup(t, undefined, { signal: AbortSignal.abort() });
  socket.event('GAME_GET_AMOUNT', 3, { gameView: initial, ...forcedAmount });
  assert.equal((await bot.step()).code, 'cancelled');
  assert.equal(socket.answers.length, 0);
  assert.equal(requests.length, 0);
});

test('paga Esper Sentinel com a unica Plains disponivel sem consultar IA', async t => {
  for (const [cost, tapped, ok] of [['W', false, true], ['U', false, false], ['W', true, false]]) {
    const { bot, socket, requests } = await setup(t);
    const land = { id: answerId, name: 'Plains', tapped, cardTypes: ['LAND'], superTypes: ['BASIC'] };
    const gameView = { ...priority, players: [
      { ...initial.players[0], battlefield: { [answerId]: land } }, initial.players[1]],
      canPlayObjects: { objects: { [answerId]: {} } } };
    socket.event('GAME_PLAY_MANA', 3, { gameView, message: 'Pay {' + cost + '}Esper Sentinel [83b]' });
    const result = await bot.step();
    assert.equal(result.accepted, true);
    assert.deepEqual(socket.answers.map(a => [a.action,a.args.value]),
      [ok ? ['sendPlayerUUID',answerId] : ['sendPlayerBoolean',false]]);
    assert.equal(requests.length, 0);
  }
});

test('pagamento sem fontes cancela a tentativa e evita repetir a mágica na mesma etapa', async t => {
  const { bot, socket, requests } = await setup(t, () => ({ alternativeId: 'object:' + answerId }));
  const gameView = { ...priority, turn: 16, step: 'PRECOMBAT_MAIN',
    myHand: { [answerId]: { id: answerId, name: 'Elvish Rejuvenator' } },
    canPlayObjects: { objects: { [answerId]: {} } } };
  socket.event('GAME_SELECT', 3, { gameView, message: 'Play spells and abilities' });
  assert.equal((await bot.step()).accepted, true);
  socket.event('GAME_PLAY_MANA', 4, { gameView: { ...gameView, canPlayObjects: { objects: {} } }, message: 'Pay {1}Elvish Rejuvenator' });
  assert.equal((await bot.step()).accepted, true);
  socket.event('GAME_SELECT', 5, { gameView, message: 'Play spells and abilities' });
  assert.equal((await bot.step()).accepted, true);
  assert.deepEqual(socket.answers.map(a => a.args.value), [answerId, false, false]);
  assert.equal(requests.length, 1);
});

test('Clancaller e Ezuri não pagam quatro manas, cancela sem consulta', async t => {
  const {bot,socket,requests} = await setup(t);
  const gameView = {...priority,players:[{...initial.players[0], battlefield:{
    [answerId]:{id:answerId,name:'Elvish Clancaller'},[targetId]:{id:targetId,name:'Ezuri, Renegade Leader',tapped:true}
  }},initial.players[1]],canPlayObjects:{objects:{[answerId]:{},[targetId]:{}}}};
  socket.event('GAME_PLAY_MANA',3,{gameView,message:'Pay {4}Elvish Clancaller'});
  assert.equal((await bot.step()).accepted,true);
  assert.equal(socket.answers[0].args.value,false);
  assert.equal(requests.length,0);
});

test('custo e recursos inalterados interrompem o pagamento repetido', async t => {
  const {bot,socket,requests} = await setup(t,()=>({alternativeId:'object:'+answerId}));
  const gameView = {...priority,players:[{...initial.players[0], battlefield:{
    [answerId]:{id:answerId,name:'A'},[targetId]:{id:targetId,name:'B'}
  }},initial.players[1]],canPlayObjects:{objects:{[answerId]:{},[targetId]:{}}}};
  for (const id of [3,4]) {
    socket.event('GAME_PLAY_MANA',id,{gameView,message:'Pay {4}Example'});
    assert.equal((await bot.step()).accepted,true);
  }
  assert.deepEqual(socket.answers.map(a=>a.args.value),[answerId,false]);
  assert.equal(requests.length,1);
});

test('Clancaller sem outra cópia no deck não ativa a busca', async t => {
  const study = {rows:[{cardName:'Elvish Clancaller',amount:1}],record:{guide:{piloto:'Elfos'}}};
  const {bot,socket,requests} = await setup(t,undefined,{study});
  const gameView = {...priority,players:[{...initial.players[0], battlefield:{
    [answerId]:{id:answerId,name:'Elvish Clancaller'}
  }},initial.players[1]],canPlayObjects:{objects:{[answerId]:{}}}};
  socket.event('GAME_SELECT',3,{gameView,message:'Play spells and abilities'});
  assert.equal((await bot.step()).accepted,true);
  assert.equal(socket.answers[0].args.value,false);
  assert.equal(requests.length,0);
});

test('Bennie Bracks abre a ação especial de convocar e cancela se o estado não avançar', async t => {
  const {bot,socket,requests} = await setup(t);
  const gameView = {...priority,special:true,myHand:{[answerId]:{id:answerId,name:'Outra mágica'}},
    canPlayObjects:{objects:{[answerId]:{basicManaAbilities:[],other:[],basicCastAbilities:[{}]}}}};
  for (const id of [3,4]) {
    socket.event('GAME_PLAY_MANA',id,{gameView,message:'Pay {3}Bennie Bracks, Zoologist'});
    assert.equal((await bot.step()).accepted,true);
  }
  assert.deepEqual(socket.answers.map(a=>[a.action,a.args.value]),[['sendPlayerString','special'],['sendPlayerBoolean',false]]);
  assert.equal(requests.length,0);
});

test('T27 protege contra concluir bloqueios letais e só usa alvos oferecidos', async t => {
  const {bot,socket} = await setup(t,({decision})=>({alternativeId:decision.combat?'done':'cancel'}));
  const attacker = {id:targetId,power:'4',toughness:'4',name:'Mikaeus'};
  const blocker = {id:answerId,power:'6',toughness:'5',name:'Angel of Invention',rules:['Lifelink']};
  const gameView = {...priority,turn:27,step:'DECLARE_BLOCKERS',
    players:[{...initial.players[0],life:3,battlefield:{[answerId]:blocker}},
      {...initial.players[1],battlefield:{[targetId]:attacker}}],
    combat:[{defenderId:'a',attackers:{[targetId]:attacker},blockers:{}}]};
  socket.event('GAME_SELECT',3,{gameView,message:'Select blockers',options:{possibleBlockers:[answerId]}});
  assert.equal((await bot.step()).accepted,true);
  socket.event('GAME_TARGET',4,{gameView,message:'Select attacker to block',flag:false,targets:[targetId]});
  assert.equal((await bot.step()).accepted,true);
  assert.deepEqual(socket.answers.map(a=>a.args.value),[answerId,targetId]);
  gameView.players[0].life=5;
  gameView.turn++;
  socket.event('GAME_SELECT',5,{gameView,message:'Select blockers',options:{possibleBlockers:[answerId]}});
  assert.equal((await bot.step()).accepted,true);
  assert.equal(socket.answers.at(-1).args.value,false);
});

test('o piloto simula antes da consulta e conclui o par aceito sem pedir o mesmo alvo ao modelo',async t=>{
  const trace=[];
  const {bot,socket,requests}=await setup(t,({context})=>{
    assert.deepEqual(context.forecast.combat.pairs,[[answerId,targetId]]);
    assert.equal(context.forecast.combat.damage,0);
    return {alternativeId:'object:'+answerId};
  },{trace:e=>trace.push(e)});
  const attacker={id:targetId,cardTypes:['CREATURE'],power:'4',toughness:'4',name:'Atacante'};
  const blocker={id:answerId,cardTypes:['CREATURE'],power:'6',toughness:'5',name:'Bloqueador'};
  const gameView={...priority,turn:8,step:'DECLARE_BLOCKERS',
    players:[{...initial.players[0],life:3,battlefield:{[answerId]:blocker}},
      {...initial.players[1],life:20,battlefield:{[targetId]:attacker}}],
    combat:[{defenderId:'a',attackers:{[targetId]:attacker},blockers:{}}]};
  socket.event('GAME_SELECT',3,{gameView,message:'Select blockers',options:{possibleBlockers:[answerId]}});
  assert.equal((await bot.step()).accepted,true);
  socket.event('GAME_TARGET',4,{gameView,message:'Select attacker to block',flag:false,targets:[targetId]});
  assert.equal((await bot.step()).accepted,true);
  assert.equal(requests.length,1);
  assert.equal(trace.filter(e=>e.type==='simulation').length,2);
  assert.deepEqual(socket.answers.map(a=>a.args.value),[answerId,targetId]);
});
