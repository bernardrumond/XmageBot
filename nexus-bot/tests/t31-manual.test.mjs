import assert from 'node:assert/strict';
import test from 'node:test';
import { DecisionController, DecisionPause } from '../src/main/js/decision-controller.mjs';
import { runGroqDuel } from './groq-duel.mjs';
import { initial, playing } from './local-session.mjs';
import { createManualIntervention } from './t31-manual.mjs';

const forest = '00000000-0000-0000-0000-000000000001';
const hand = '00000000-0000-0000-0000-000000000002';
const malformed = 'untypeable-target';
const card = (id, name) => ({ id, name });
const waitSignal = () => AbortSignal.timeout(5_000);

test('T31 streams a private pause panel, resumes after acknowledgement and counts the accepted intervention', async t => {
  const { socket, session: playingSession } = await playing(t);
  const alreadySeated = new Set(['connect', 'findPrivateDuel', 'seat', 'joinGame']);
  const session = new Proxy(playingSession, {
    get(target, name) {
      if (alreadySeated.has(name)) return async () => {};
      const value = Reflect.get(target, name, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  const uiEvents = [];
  const manual = createManualIntervention(event => {
    uiEvents.push(event);
    if (event.type === 'pause') manual.submit({ id: event.id, input: '1' });
  }, { pollMs: 5 });
  socket.event('GAME_TARGET', 3, {
    gameView: { ...initial, myHand: { [hand]: card(hand, 'PRIVATE_HAND_NAME') } },
    message: 'Select a card', targets: [forest, hand, malformed],
    cardsView1: { [forest]: card(forest, 'Forest'), [hand]: card(hand, 'PRIVATE_HAND_NAME'),
      [malformed]: card(malformed, 'UNSENDABLE_CARD') },
  });
  socket.answerResult = request => {
    socket.result(request, true);
    if (request.action === 'sendPlayerUUID') {
      socket.event('GAME_GET_AMOUNT', 4, { gameView: initial, min: 1, max: 1 });
    } else {
      socket.event('END_GAME_INFO', 5, { won: true, wins: 1, loses: 0 });
    }
  };

  const report = await runGroqDuel({ session, manual, signal: waitSignal(), progress: () => {},
    freePlanConfirmed: true, getKey: () => 'gsk_private_fixture', password: 'private-room-sentinel',
    fetchImpl: async () => new Response(null, { status: 429 }),
  });
  assert.deepEqual(uiEvents.map(event => event.type), ['pause', 'submitting']);
  assert.deepEqual(uiEvents[0].options, ['Forest']);
  assert.deepEqual(socket.answers.map(({ args }) => args.value), [forest, 1]);
  assert.equal(report.manualBotDecisions, 1);
  assert.equal(report.accepted.forced, 1);
  assert.equal(report.status, 'bot_win');
  assert.equal(report.cleanupConfirmed, true);
  assert.doesNotMatch(JSON.stringify(uiEvents), /PRIVATE_HAND_NAME|UNSENDABLE_CARD|private-room|gsk_private|00000000/);
  assert.doesNotMatch(JSON.stringify(report), /Forest|PRIVATE_HAND_NAME|private-room|gsk_private|00000000/);
});

test('T31 discards stale, invalid and duplicate choices and offers a different answer after rejection', async t => {
  const { socket, session } = await playing(t);
  const bot = new DecisionController(session, () => null, () => {});
  socket.event('GAME_PLAY_XMANA', 3, { gameView: initial, message: 'Unsupported' });
  await bot.step();
  let recorded;
  let firstId;
  let submissions = 0;
  const options = [];
  const manual = createManualIntervention(event => {
    if (event.type === 'submitting') {
      submissions++;
      return;
    }
    options.push(event);
    if (event.message === 'Unsupported') {
      firstId = event.id;
      assert.equal(event.answer, null);
      manual.submit({ id: firstId, input: '1' });
      recorded = socket.event('GAME_ASK', 4, { gameView: initial, message: 'Current?' });
    } else if (event.notice === 'invalid') {
      manual.submit({ id: event.id, input: '1' });
    } else if (event.notice === 'rejected') {
      assert.deepEqual(event.options, ['Não']);
      manual.submit({ id: event.id, input: '1' });
    } else {
      manual.submit({ id: firstId, input: '2' });
      manual.submit({ id: event.id, input: '0' });
    }
  }, { pollMs: 5 });
  socket.answerResult = request => socket.result(request, request.args.value === false);
  socket.replay = () => socket.receive({ ...recorded, seq: undefined });

  assert.equal(await manual.wait(bot, session, { signal: waitSignal(), code: 'unknown' }), true);
  assert.deepEqual(socket.answers.map(({ args }) => args.value), [true, false]);
  assert.equal(submissions, 2);
  assert.equal(options.length, 4);
  assert.equal(bot.intervention, null);
});

test('T31 pauses without a selectable answer while priority options are incomplete and exits on game over', async t => {
  const { socket, session } = await playing(t);
  const bot = new DecisionController(session, () => null, () => {});
  socket.event('GAME_SELECT', 3, { gameView: initial, message: 'Priority' });
  await bot.step();
  const manual = createManualIntervention(event => {
    assert.equal(event.answer, null);
    manual.submit({ id: event.id, input: '1' });
    socket.event('GAME_OVER', 4);
  }, { pollMs: 5 });
  assert.equal(await manual.wait(bot, session, { signal: waitSignal(), code: 'incomplete_priority' }), false);
  assert.equal(socket.answers.length, 0);
});

test('mana sem nome publico permite intervencao sem expor a mao', async t => {
  const { socket, session } = await playing(t);
  const bot = new DecisionController(session, () => null, () => {});
  socket.event('GAME_PLAY_MANA', 3, { message: 'Pay {G}Llanowar Elves', gameView: {
    ...initial, myHand: { [hand]: { id: hand, name: 'PRIVATE' } },
    canPlayObjects: { objects: { [hand]: {} } } } });
  await bot.step();
  const manual = createManualIntervention(event => {
    if (event.type !== 'pause') return;
    assert.equal(event.options.length, 2);
    assert.equal(event.options[1], 'Cancelar pagamento');
    assert.doesNotMatch(JSON.stringify(event), /PRIVATE/);
    manual.submit({ id: event.id, input: '1' });
  }, { pollMs: 5 });
  assert.equal(await manual.wait(bot, session, { signal: AbortSignal.timeout(1000) }), true);
});

test('prioridade substituída por outra pergunta retoma sem delegar o novo pagamento ao usuário',async t=>{
  const {socket,session}=await playing(t);
  const bot=new DecisionController(session,(_,d)=>d.method==='GAME_SELECT'
    ? new DecisionPause('incomplete_priority') : {key:d.key,alternativeId:'cancel'},()=>{});
  socket.event('GAME_SELECT',3,{gameView:initial,message:'Play spells and abilities'});
  assert.equal((await bot.step()).code,'incomplete_priority');
  assert.equal(bot.resumeSupersededPriority(),false);
  const manual=createManualIntervention(()=>{
    socket.event('GAME_PLAY_MANA',4,{gameView:initial,message:'Pay {1}Example'});
  },{pollMs:5});
  assert.equal(await manual.wait(bot,session,{signal:waitSignal(),code:'incomplete_priority'}),'resumed');
  assert.equal((await bot.step()).accepted,true);
  assert.deepEqual(socket.answers.map(a=>a.args.value),[false]);
});
