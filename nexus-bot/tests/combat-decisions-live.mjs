import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createInterface } from 'node:readline/promises';
import { decisionFromPrompt } from '../src/main/js/decision-contract.mjs';
import { questionData } from '../src/main/js/decision-context.mjs';
import { NexusSession } from '../src/main/js/nexus-session.mjs';

const greensleeves = 'Greensleeves, Maro-Sorcerer';
const freyalise = "Freyalise, Llanowar's Fury";
const deck = commander => ({
  cards: [{ cardName: 'Forest', amount: 99 }],
  commanders: [{ cardName: commander, amount: 1 }],
});
const suffix = randomBytes(4).toString('hex');
const tableName = `T17 ${suffix}`;
const password = randomBytes(12).toString('hex');
const host = new NexusSession(`T17A${suffix}`, { waitMs: 35_000 });
const peer = new NexusSession(`T17B${suffix}`, { waitMs: 35_000 });
const terminal = process.argv.includes('--observar')
  ? createInterface({ input: process.stdin, output: process.stdout }) : null;

const match = { declared: {}, blocks: [], turns: new Map() };
const byName = (player, name) => player.battlefield.find(card => card.name === name);
const tokens = player => player.battlefield.filter(card => card.isToken && card.cardTypes?.includes('CREATURE'));
const loyalty = card => Number(card.loyalty ?? card.counters.find(counter => /loyalty/i.test(counter.name))?.count);

function board(view) {
  return {
    self: view.players.find(player => player.playerId === view.myPlayerId),
    rival: view.players.find(player => player.playerId !== view.myPlayerId),
  };
}

async function send(session, decision, response) {
  if (typeof response === 'string') {
    assert.ok(decision.alternatives.some(({ id }) => id === response),
      `A ponte não ofereceu a alternativa esperada em ${decision.method}.`);
    response = { alternativeId: response };
  }
  const result = await session.answerDecision({ key: decision.key, ...response });
  assert.ok(result.accepted, `A ponte recusou a resposta em ${decision.method}.`);
}

function actionAtPriority(session, view, decision, { self }) {
  if (view.myPlayerId !== view.activePlayerId || view.phase !== 'PRECOMBAT_MAIN' || view.stack.length) return 'pass';
  const object = id => decision.alternatives.some(option => option.id === `object:${id}`);
  const commander = session === host ? greensleeves : freyalise;
  const land = view.myHand.find(card => card.cardTypes?.includes('LAND') && object(card.id));
  const inCommand = self.commandList.find(card => card.name === commander && object(card.id));
  if (land) return `object:${land.id}`;
  if (inCommand && self.battlefield.filter(card => card.name === 'Forest' && !card.tapped).length >= 5) {
    return `object:${inCommand.id}`;
  }
  const walker = byName(self, freyalise);
  if (session === peer && walker && tokens(self).length < 2 && object(walker.id) &&
      match.turns.get(session) !== view.turn) {
    match.turns.set(session, view.turn);
    return `object:${walker.id}`;
  }
  return 'pass';
}

function chooseAttack(view, { self, rival }) {
  if (match.turn === undefined && tokens(rival).length >= 2) {
    const walker = byName(rival, freyalise);
    const commander = byName(self, greensleeves);
    const badger = tokens(self).find(card => !card.tapped);
    if (walker && commander && badger && Number(commander.power) >= 2) {
      match.turn = view.turn;
      match.commanderId = commander.id;
      match.badgerId = badger.id;
      match.walkerId = walker.id;
      match.walkerLoyalty = loyalty(walker);
      match.life = rival.life;
      assert.ok(Number.isInteger(match.walkerLoyalty) && match.walkerLoyalty > 3);
    }
  }
  if (match.turn !== view.turn) return 'done';
  const attacks = [[match.commanderId, rival.playerId], [match.badgerId, match.walkerId]];
  const next = attacks.find(([attacker]) => !match.declared[attacker]);
  if (!next) {
    for (const [attacker, defender] of attacks) {
      assert.ok(view.combat.some(group => group.attackers.includes(attacker) && group.defenderId === defender),
        'O servidor deve mostrar o atacante vinculado ao defensor escolhido.');
    }
    console.log('Dois atacantes declarados com defensores distintos, um jogador e uma planeswalker.');
    return 'done';
  }
  const [attacker, defender] = next;
  match.defender = { attacker, defender };
  return `object:${attacker}`;
}

async function chooseBlock(view, decision) {
  assert.equal(view.turn, match.turn, 'Bloqueio deve ocorrer no combate roteirizado.');
  const group = view.combat.find(group => group.attackers.includes(match.commanderId));
  assert.ok(group, 'O atacante alvo deve estar no combate visto pelo defensor.');
  if (match.blocks.length === 2) {
    assert.equal(group.isBlocked, true);
    assert.deepEqual([...group.blockers].sort(), [...match.blocks].sort());
    console.log('Duas fichas bloqueiam a mesma criatura na visão do defensor.');
    await terminal?.question('Conferir o bloqueio duplo no Nexus. Pressione Enter para confirmar o bloqueio. ');
    return 'done';
  }
  const blocker = decision.alternatives.find(({ kind, value }) => kind === 'object' && !match.blocks.includes(value));
  assert.ok(blocker, 'A ponte deve oferecer outra ficha para o bloqueio duplo.');
  match.blocker = blocker.value;
  return blocker.id;
}

function chooseTarget(session, view, { self, rival }, message) {
  if (/starting player/i.test(message)) return `target:${(session === host ? self : rival).playerId}`;
  if (session === host && match.defender && view.step === 'DECLARE_ATTACKERS') {
    const { attacker, defender } = match.defender;
    match.declared[attacker] = defender;
    match.defender = undefined;
    return `target:${defender}`;
  }
  if (session === peer && match.blocker && view.step === 'DECLARE_BLOCKERS') {
    assert.match(message, /Select attacker to block/i);
    match.blocks.push(match.blocker);
    match.blocker = undefined;
    return `target:${match.commanderId}`;
  }
}

async function choose(session, prompt, decision) {
  const { data, method } = prompt;
  const { gameView: view } = data;
  const players = board(view);
  if (method === 'GAME_ASK' && /mulligan/i.test(data.message)) return 'no';
  if (method === 'GAME_TARGET') return chooseTarget(session, view, players, data.message);
  if (decision.combat === 'attackers') return session === host ? chooseAttack(view, players) : 'done';
  if (decision.combat === 'blockers') return session === peer ? chooseBlock(view, decision) : 'done';
  if (method === 'GAME_SELECT' && decision.alternatives.some(({ id }) => id === 'pass')) {
    return actionAtPriority(session, view, decision, players);
  }
  if (method === 'GAME_PLAY_MANA') {
    return decision.alternatives.find(({ value }) => players.self.battlefield.some(card =>
      card.id === value && card.name === 'Forest' && !card.tapped))?.id;
  }
  if (session === peer && method === 'GAME_CHOOSE_ABILITY') {
    return decision.alternatives.find(({ value }) => /\+2\b/.test(data.choices[value]))?.id;
  }
  if (session === host && decision.answer === 'allocation' && view.turn === match.turn) {
    assert.match(questionData(data, decision).message, /assign combat damage/i);
    assert.equal(decision.parts.length, 2);
    const power = Number(byName(players.self, greensleeves).power);
    assert.deepEqual(decision.limits, { min: power, max: power });
    assert.ok(power >= 2);
    match.allocation = [0, power];
    console.log(`Distribuição de dano solicitada pelo servidor e respondida com 0 + ${power}.`);
    return { values: match.allocation };
  }
}

function checkDamage(view) {
  if (view.turn !== match.turn || !match.allocation || view.phase !== 'POSTCOMBAT_MAIN') return false;
  const { rival } = board(view);
  assert.equal(tokens(rival).filter(card => match.blocks.includes(card.id)).length, 1,
    'Um dos dois bloqueadores deve sobreviver à distribuição escolhida.');
  assert.equal(loyalty(byName(rival, freyalise)), match.walkerLoyalty - 3,
    'Freyalise deve perder três marcadores de lealdade pelo atacante que ficou sem bloqueio.');
  assert.equal(rival.life, match.life, 'O jogador defendido não deve perder vida.');
  console.log(`Pós-combate confirmado. Lealdade ${match.walkerLoyalty} → ${match.walkerLoyalty - 3}, vida preservada e uma ficha sobreviveu.`);
  return true;
}

async function play(session) {
  for (let i = 0; i < 200; i++) {
    const prompt = await session.waitForPrompt();
    const view = prompt.data.gameView;
    if (session === host && checkDamage(view)) return;
    const decision = decisionFromPrompt(prompt);
    const response = await choose(session, prompt, decision);
    assert.ok(response, `Pergunta sem roteiro em ${view.turn} ${view.step}: ${prompt.method}.`);
    await send(session, decision, response);
  }
  throw new Error('O roteiro excedeu o limite de perguntas.');
}

let failure;
try {
  await Promise.all([host.connect(), peer.connect()]);
  const tableId = await host.createPrivateDuel(tableName, password, { spectatorsAllowed: Boolean(terminal) });
  await host.seat(tableId, password, deck(greensleeves));
  assert.equal(await peer.findPrivateDuel(tableName), tableId);
  await peer.seat(tableId, password, deck(freyalise));
  await host.start();
  await Promise.all([host.joinGame(), peer.joinGame()]);
  await Promise.all([host.waitForInitialView(), peer.waitForInitialView()]);
  await terminal?.question(`Mesa ${tableName} em andamento. Após entrar como espectador no Nexus, pressione Enter. `);
  await Promise.race([play(host), play(peer)]);
  assert.ok(match.allocation);
  await terminal?.question('Conferir o campo pós-combate no Nexus. Pressione Enter para encerrar. ');
  await peer.concede();
} catch (error) {
  failure = error;
} finally {
  terminal?.close();
  for (const result of await Promise.allSettled([host.close(), peer.close()])) {
    if (result.status === 'rejected') failure ??= result.reason;
  }
}
if (failure) {
  console.error(failure.message);
  process.exitCode = 1;
}
