import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { NexusSession } from '../src/main/js/nexus-session.mjs';
import { decisionFromPrompt } from '../src/main/js/decision-contract.mjs';

const deckPath = new URL('../../decks/jodah-caos.txt', import.meta.url);
const lines = (await readFile(deckPath, 'utf8')).trim().split(/\r?\n/).filter(Boolean);
const entries = lines.map(line => {
  const [, amount, cardName] = /^(\d+) (.+)$/.exec(line);
  return { amount: Number(amount), cardName };
});
const [commander, ...cards] = entries;
assert.equal(commander.cardName, 'Jodah, Archmage Eternal');
assert.equal(entries.reduce((total, entry) => total + entry.amount, 0), 100);
const deck = { cards, commanders: [commander] };

const suffix = randomBytes(3).toString('hex');
const hostName = `T10A${suffix}`;
const botName = `T10B${suffix}`;

function refuseOneMulligan(url) {
  const socket = new WebSocket(url);
  const send = socket.send.bind(socket);
  socket.send = encoded => {
    const { action, requestId } = JSON.parse(encoded);
    if (action !== 'sendPlayerBoolean') return send(encoded);
    socket.send = send;
    socket.dispatchEvent(new MessageEvent('message', {
      data: JSON.stringify({ type: 'result', action, requestId, ok: false }),
    }));
  };
  return socket;
}

async function keepInitialHand(session, name, simulateRefusal = false) {
  for (;;) {
    const prompt = await session.waitForPrompt(({ method, data }) =>
      method === 'GAME_TARGET' && /starting player/i.test(data?.message) ||
      method === 'GAME_ASK' && /mulligan/i.test(data?.message));
    const view = prompt.data.gameView ?? prompt.data;
    const decision = decisionFromPrompt(prompt);
    assert.equal(decision.key.questionId, prompt.messageId);
    assert.equal(decision.key.seatId, view.myPlayerId);
    assert.equal(decision.mode, 'explicit');
    const self = view.players.find(player => player.playerId === view.myPlayerId);
    assert.equal(self?.name, name);
    if (prompt.method === 'GAME_TARGET') {
      assert.ok(decision.alternatives.some(option => option.kind === 'target' && option.value === view.myPlayerId));
      assert.ok(prompt.data.targets?.includes(view.myPlayerId));
      assert.deepEqual(await session.answerDecision({ key: decision.key, alternativeId: `target:${view.myPlayerId}` }),
        { accepted: true });
      continue;
    }
    assert.equal(view.myHand.length, 7);
    assert.deepEqual(decision.alternatives.map(option => option.value), [true, false]);
    assert.equal(self.handCount, 7);
    assert.equal(view.opponentHands, undefined);
    const seat = session.seatView;
    assert.equal(seat.gameId, session.gameId);
    assert.equal(seat.myPlayerId, view.myPlayerId);
    assert.equal(seat.myHand.length, 7);
    assert.equal(seat.players.length, 2);
    assert.equal(seat.commanderDamage.length, 2);
    for (const player of seat.players) {
      assert.equal(player.life, 40);
      assert.equal(player.libraryCount, 92);
      assert.ok(Object.values(player.manaPool).every(amount => amount === 0));
      assert.equal(player.commandList.length, 1);
    }
    if (simulateRefusal) {
      const declined = { key: decision.key, alternativeId: 'yes' };
      const recovery = await session.answerDecision(declined);
      assert.deepEqual(recovery, { accepted: false, code: 'FAILED', decision });
      await assert.rejects(session.answerDecision(declined), /já foi enviada/);
      console.log('Pergunta de mulligan reobtida da ponte após recusa simulada.');
    }
    assert.deepEqual(await session.answerDecision({ key: decision.key, alternativeId: 'no' }), { accepted: true });
    return {
      playerId: view.myPlayerId,
      opponentId: view.players.find(player => player.playerId !== view.myPlayerId)?.playerId,
      handCount: self.handCount,
      turn: view.turn,
    };
  }
}

async function play(number, botConcedes) {
  const tableName = `T10 ${suffix} ${number}`;
  const password = randomBytes(12).toString('hex');
  const simulateRefusal = number === 1 && process.argv.includes('--simulate-refusal');
  const host = new NexusSession(hostName, { waitMs: 60_000, openSocket: simulateRefusal ? refuseOneMulligan : undefined });
  const bot = new NexusSession(botName, { waitMs: 60_000 });
  let failure;
  let evidence;
  try {
    await Promise.all([host.connect(), bot.connect()]);
    console.log(`Partida ${number} — duas sessões novas no servidor.`);
    const tableId = await host.createPrivateDuel(tableName, password);
    await host.seat(tableId, password, deck);
    assert.equal(await bot.findPrivateDuel(tableName), tableId);
    await bot.seat(tableId, password, deck);
    await bot.waitForReady();
    console.log(`Partida ${number} — dois assentos humanos na mesa privada.`);
    await host.start();
    const [hostGame, botGame] = await Promise.all([host.joinGame(), bot.joinGame()]);
    assert.equal(hostGame, botGame);
    await Promise.all([host.waitForInitialView(), bot.waitForInitialView()]);
    const [hostHand, botHand] = await Promise.all([
      keepInitialHand(host, hostName, simulateRefusal), keepInitialHand(bot, botName),
    ]);
    assert.notEqual(hostHand.playerId, botHand.playerId);
    assert.equal(hostHand.playerId, botHand.opponentId);
    assert.equal(botHand.playerId, hostHand.opponentId);

    const winner = botConcedes ? host : bot;
    const loser = botConcedes ? bot : host;
    console.log(`Partida ${number} — duas mãos iniciais de sete cartas. Concessão acionada.`);
    await loser.concede();
    const result = await winner.waitForResult();
    assert.equal(winner.seatView, undefined);
    assert.deepEqual(result, { won: true, wins: 1, losses: 0 });
    // The conceding connection may also get its own end view before closing.
    console.log(`Partida ${number} — resultado recebido pelo vencedor, placar 1–0.`);
    evidence = { tableId, gameId: botGame, hostHand, botHand, result };
  } catch (error) {
    failure = error;
  } finally {
    const cleanup = await Promise.allSettled([bot.close(), host.close()]);
    for (const result of cleanup) {
      if (result.status === 'rejected') failure ??= result.reason;
    }
  }
  if (failure) throw failure;
  assert.equal(host.tableId, undefined);
  assert.equal(bot.gameId, undefined);
  assert.equal(bot.seatView, undefined);
  assert.equal(host.seatView, undefined);
  console.log(`Partida ${number} — encerramento das duas sessões confirmado.`);
  return evidence;
}

const first = await play(1, false);
const second = await play(2, true);
assert.notEqual(first.tableId, second.tableId);
assert.notEqual(first.gameId, second.gameId);
assert.notEqual(first.hostHand.playerId, second.hostHand.playerId);
assert.notEqual(first.botHand.playerId, second.botHand.playerId);
assert.equal(first.botHand.turn, second.botHand.turn);
console.log('As duas partidas usaram os mesmos nomes e tiveram mesas, jogos e jogadores novos.');
