import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { decisionFromPrompt } from '../src/main/js/decision-contract.mjs';
import { NexusSession } from '../src/main/js/nexus-session.mjs';

// A land-only deck with a planeswalker commander makes the order of the draw irrelevant.
// Its token ability can be used immediately and has an observable result on the battlefield.
const commander = "Freyalise, Llanowar's Fury";
const deck = {
  cards: [{ cardName: 'Forest', amount: 99 }],
  commanders: [{ cardName: commander, amount: 1 }],
};
const suffix = randomBytes(4).toString('hex');
const tableName = `T15 ${suffix}`;
const password = randomBytes(12).toString('hex');
const host = new NexusSession(`T15A${suffix}`, { waitMs: 35_000 });
const peer = new NexusSession(`T15B${suffix}`, { waitMs: 35_000 });
const main = new Set(['PRECOMBAT_MAIN', 'POSTCOMBAT_MAIN']);

function player(view) {
  return view.players.find(({ playerId }) => playerId === view.myPlayerId);
}

async function answer(session, decision, alternativeId) {
  assert.ok(decision.alternatives.some(({ id }) => id === alternativeId),
    `Alternativa esperada ausente em ${decision.method}.`);
  const result = await session.answerDecision({ key: decision.key, alternativeId });
  assert.equal(result.accepted, true, `A ponte recusou a resposta em ${decision.method}.`);
}

async function prepare(session) {
  let mulligans = 0;
  let returned = 0;
  let expectedHand = 7;
  let returnedId;
  const mulligan = session === host;

  for (;;) {
    const prompt = await session.waitForPrompt();
    const { method, data } = prompt;
    const { gameView: view } = data;
    const decision = decisionFromPrompt(prompt);
    if (method === 'GAME_TARGET' && /\bstarting player\b/i.test(data.message)) {
      const firstPlayer = mulligan ? view.myPlayerId : view.players.find(p => p.playerId !== view.myPlayerId).playerId;
      await answer(session, decision, `target:${firstPlayer}`);
    } else if (method === 'GAME_ASK' && /\bmulligan\b/i.test(data.message)) {
      assert.equal(view.myHand.length, expectedHand, 'A pergunta deve refletir o tamanho atual da mão.');
      const redraw = mulligan && !mulligans;
      await answer(session, decision, redraw ? 'yes' : 'no');
      if (redraw) mulligans++;
    } else if (method === 'GAME_TARGET' && /\bbottom\b/i.test(data.message)) {
      assert.equal(view.myHand.length, 7, 'O mulligan de Londres deve comprar sete cartas antes da devolução.');
      const hand = new Set(view.myHand.map(({ id }) => id));
      const target = decision.alternatives.find(({ kind, value }) => kind === 'target' && hand.has(value));
      assert.ok(target, 'A devolução precisa oferecer uma carta da mão do próprio assento.');
      expectedHand = view.myHand.length - 1;
      returnedId = target.value;
      await answer(session, decision, target.id);
      returned++;
    } else {
      assert.equal(method, 'GAME_SELECT', 'A preparação deve terminar em uma pergunta de prioridade.');
      assert.ok(decision.alternatives.some(({ id }) => id === 'pass'),
        `A primeira seleção deve oferecer passe (${view.phase}/${view.step}, seleção de combate: ${/attack|block/i.test(data.message)}).`);
      assert.equal(player(view).handCount, view.myHand.length);
      if (mulligan) {
        assert.equal(returned, 1, 'Um mulligan de Londres sem gratuidade deve devolver uma carta.');
        assert.equal(view.myHand.length, expectedHand, 'A primeira prioridade deve mostrar a mão mantida.');
        assert.ok(!view.myHand.some(({ id }) => id === returnedId), 'A carta escolhida precisa sair da mão.');
        assert.equal(player(view).libraryCount, 99 - expectedHand, 'A carta deve voltar à biblioteca.');
        console.log('Mulligan confirmado (nova mão de sete), fundo da biblioteca confirmado (uma carta).');
      }
      return prompt;
    }
  }
}

async function playHost(prompt) {
  const timeline = [];
  let landPlayed = false;
  let cast = false;
  let activated = false;
  let manaActivations = 0;
  let previousDecision;
  for (let i = 0; i < 180; i++) {
    const { gameView: view } = prompt.data;
    const self = player(view);
    const onBattlefield = self.battlefield.find(({ name }) => name === commander);
    const marker = `${view.turn} ${view.phase}/${view.step}`;
    if (timeline.at(-1) !== marker) timeline.push(marker);
    if (activated && self.battlefield.some(card => card.isToken === true && card.cardTypes.includes('CREATURE'))) {
      assert.equal(view.stack.length, 0, 'A pilha precisa esvaziar após resolver a habilidade.');
      assert.ok(landPlayed && cast && onBattlefield, 'É preciso confirmar terreno, conjuração e resolução.');
      assert.ok(manaActivations >= 5, 'A conjuração precisa pagar o custo de mana.');
      console.log(`Fases e etapas observadas no assento de teste (${timeline.length}):`);
      console.log(timeline.join(' → '));
      assert.ok(timeline.some(step => step.includes('PRECOMBAT_MAIN/')) &&
        timeline.some(step => step.includes('COMBAT/DECLARE_ATTACKERS')) &&
        timeline.some(step => step.includes('POSTCOMBAT_MAIN/POSTCOMBAT_MAIN')) &&
        new Set(timeline.map(step => step.split(' ')[0])).size > 1,
      'O roteiro precisa atravessar fases distintas e mais de um turno.');
      return;
    }

    const decision = decisionFromPrompt(prompt, previousDecision);
    let choice;
    previousDecision = undefined;
    if (decision.method === 'GAME_PLAY_MANA') {
      choice = decision.alternatives.find(({ value }) => self.battlefield.some(card =>
        card.id === value && card.cardTypes.includes('LAND') && !card.tapped))?.id;
      assert.ok(choice, 'O pagamento deve oferecer um terreno desvirado do próprio assento.');
      manaActivations++;
      previousDecision = decision;
    } else if (decision.method === 'GAME_CHOOSE_ABILITY') {
      const ability = decision.alternatives.find(({ value }) => /\+2\b/.test(prompt.data.choices[value]));
      assert.ok(activated && ability, 'A seleção deve oferecer a habilidade de lealdade +2.');
      choice = ability.id;
      previousDecision = decision;
    } else {
      assert.equal(decision.method, 'GAME_SELECT', 'O roteiro esperava seleção de prioridade.');
      assert.ok(decision.alternatives.some(({ id }) => id === 'pass'), 'A seleção precisa permitir passe.');
      choice = 'pass';
      if (view.activePlayerId === view.myPlayerId && main.has(view.phase) && view.stack.length === 0) {
        const available = id => decision.alternatives.some(({ value }) => value === id);
        const land = view.myHand.find(card => card.cardTypes.includes('LAND') && available(card.id));
        const inCommand = self.commandList.find(card => card.name === commander && available(card.id));
        if (!activated && onBattlefield && available(onBattlefield.id)) {
          activated = true;
          choice = `object:${onBattlefield.id}`;
          previousDecision = decision;
        } else if (!cast && inCommand && self.battlefield.filter(card => card.cardTypes.includes('LAND')).length >= 5) {
          cast = true;
          choice = `object:${inCommand.id}`;
          previousDecision = decision;
        } else if (land) {
          choice = `object:${land.id}`;
        }
      }
    }

    await answer(host, decision, choice);
    const nextPrompt = await host.waitForPrompt();
    if (!landPlayed && choice !== 'pass' && !cast) {
      assert.ok(player(nextPrompt.data.gameView).battlefield.some(card =>
        card.cardTypes.includes('LAND') && `object:${card.id}` === choice), 'O terreno precisa entrar no campo.');
      landPlayed = true;
      console.log('Terreno confirmado no campo de batalha.');
    }
    prompt = nextPrompt;
  }
  throw new Error('O roteiro excedeu o limite de perguntas.');
}

async function passPeer(prompt) {
  while (true) {
    const view = prompt.data.gameView;
    const decision = decisionFromPrompt(prompt);
    const land = view.activePlayerId === view.myPlayerId && main.has(view.phase) && view.stack.length === 0
      ? view.myHand.find(card => card.cardTypes.includes('LAND') &&
        decision.alternatives.some(({ value }) => value === card.id)) : undefined;
    await answer(peer, decision, land ? `object:${land.id}` : 'pass');
    prompt = await peer.waitForPrompt();
  }
}

let finished = false;
let failure;
try {
  await Promise.all([host.connect(), peer.connect()]);
  const tableId = await host.createPrivateDuel(tableName, password, { mulliganType: 'LONDON', freeMulligans: 0 });
  await host.seat(tableId, password, deck);
  assert.equal(await peer.findPrivateDuel(tableName), tableId);
  await peer.seat(tableId, password, deck);
  await host.start();
  await Promise.all([host.joinGame(), peer.joinGame()]);
  await Promise.all([host.waitForInitialView(), peer.waitForInitialView()]);
  // Each seat can reach its first priority at a different time.
  const hostRun = prepare(host).then(playHost).then(() => { finished = true; });
  const peerRun = prepare(peer).then(passPeer);
  // The race also observes the waiter rejection that can follow the concession.
  await Promise.race([hostRun, peerRun]);
  assert.ok(finished, 'O assento passivo encerrou antes de concluir o roteiro.');
  await peer.concede();
  console.log('Conjuração e resolução confirmadas. A habilidade ativada criou uma ficha.');
} catch (error) {
  failure = error;
} finally {
  for (const result of await Promise.allSettled([host.close(), peer.close()])) {
    if (result.status === 'rejected') failure ??= result.reason;
  }
}
if (failure) {
  console.error(failure.message);
  process.exitCode = 1;
}
