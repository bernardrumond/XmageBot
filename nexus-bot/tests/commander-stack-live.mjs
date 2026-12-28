import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { decisionFromPrompt } from '../src/main/js/decision-contract.mjs';
import { NexusSession } from '../src/main/js/nexus-session.mjs';

const maralen = 'Maralen of the Mornsong';
const talrand = 'Talrand, Sky Summoner';
const mystic = 'Murmuring Mystic';
const voidwalker = 'Dauthi Voidwalker';
const sign = 'Sign in Blood';
const bounce = 'Unsummon';
const counter = 'Counterspell';
const deck = (commander, land, spells) => ({
  commanders: [{ cardName: commander, amount: 1 }],
  cards: [{ cardName: land, amount: 99 - spells.length }, ...spells.map(cardName => ({ cardName, amount: 1 }))],
});
const suffix = randomBytes(4).toString('hex');
const table = `T18 ${suffix}`;
const password = randomBytes(12).toString('hex');
const host = new NexusSession(`T18A${suffix}`, { waitMs: 25_000 });
const peer = new NexusSession(`T18B${suffix}`, { waitMs: 25_000 });
const match = {
  casts: [], attacks: [], damage: [], triggerChoices: [], triggerStacks: new Set(),
  bounced: false, replacementAccepted: false, returned: false, responded: false, counterStack: false,
};

const byName = (cards, name) => cards.find(card => card.name === name);
const player = (view, own = true) => view.players.find(p => (p.playerId === view.myPlayerId) === own);
const isLand = card => card.cardTypes?.includes('LAND');
const object = (decision, id) => decision.alternatives.find(a => a.kind === 'object' && a.value === id)?.id;
const target = (decision, id) => decision.alternatives.find(a => a.kind === 'target' && a.value === id)?.id;
const maralenId = () => match.casts[0]?.id;

function observe(session, view) {
  const black = player(view, session === host);
  const blue = player(view, session === peer);
  if (session === host && match.bounced && byName(black.commandList, maralen) && !match.returned) {
    assert.ok(match.replacementAccepted, 'O piloto deve confirmar a substituição oferecida pelo motor.');
    assert.equal(byName(black.commandList, maralen).id, maralenId());
    assert.equal(byName(black.battlefield, maralen), undefined);
    assert.equal(byName(view.myHand, maralen), undefined);
    match.returned = true;
    console.log('A substituição de retorno à mão levou Maralen à zona de comando.');
  }

  const attack = match.attacks.at(-1);
  if (attack && view.turn === attack.turn && view.phase === 'POSTCOMBAT_MAIN' && !attack.verified) {
    const damage = view.commanderDamage.find(row => row.commanderId === maralenId())?.byPlayer[blue.playerId];
    assert.equal(damage, match.attacks.length * 2, 'A projeção deve expor o dano cumulativo do comandante.');
    assert.equal(blue.life, attack.life - 2);
    attack.verified = true;
    match.damage.push(damage);
    console.log(`Combate confirmado no XMage. Maralen acumula ${damage} de dano de comandante.`);
  }

  const signOnStack = byName(view.stack, sign);
  const counterOnStack = byName(view.stack, counter);
  if (counterOnStack && signOnStack) {
    assert.ok(counterOnStack.targets.includes(signOnStack.id), 'Counterspell deve alvejar a mágica na pilha.');
    match.counterStack = true;
  }
  const pending = byName(view.stack, bounce) ?? counterOnStack;
  if (pending && !match.triggerStacks.has(pending.name)) {
    const above = view.stack.slice(0, view.stack.indexOf(pending));
    if (above.length === 2 && above.every(card =>
      card.mageObjectType === 'ABILITY_STACK_FROM_CARD' && card.controllerId === blue.playerId)) {
      assert.match(above[0].rules.join(' '), /Bird Illusion/i);
      assert.match(above[1].rules.join(' '), /Drake/i);
      match.triggerStacks.add(pending.name);
    }
  }
  if (match.responded && !view.stack.length && byName(black.graveyard, sign) &&
      view.exiles.some(group => byName(group.cards, counter))) {
    assert.ok(match.counterStack, 'A visão deve mostrar as duas mágicas e o alvo da anulação.');
    assert.deepEqual([...match.triggerStacks].sort(), [counter, bounce].sort());
    assert.equal(match.triggerChoices.length, 2, 'O motor deve pedir a ordem dos gatilhos em cada conjuração azul.');
    assert.equal(black.life, match.sign.life, 'A mágica anulada não deve tirar vida.');
    assert.equal(black.handCount, match.sign.hand - 1, 'A mão deve perder somente a carta conjurada.');
    assert.equal(byName(blue.graveyard, counter), undefined);
    const drakes = blue.battlefield.filter(card => card.isToken && card.name.includes('Drake'));
    const birds = blue.battlefield.filter(card => card.isToken && card.name.includes('Bird'));
    assert.equal(drakes.length, 2);
    assert.equal(birds.length, 2);
    assert.deepEqual(match.damage, [2, 4]);
    assert.deepEqual(match.casts.map(cast => cast.mana), [3, 5]);
    assert.equal(byName(black.battlefield, maralen)?.id, maralenId());
    assert.equal(view.commanderDamage.find(row => row.commanderId === maralenId())?.byPlayer[blue.playerId], 4);
    console.log('Gatilhos simultâneos de Talrand e Mystic observados na pilha e resolvidos em fichas.');
    console.log('Counterspell anulou Sign in Blood. Dauthi Voidwalker substituiu a ida de Counterspell ao cemitério pelo exílio.');
    return true;
  }
  return false;
}

function priority(session, view, decision, self, rival) {
  const lands = self.battlefield.filter(card => isLand(card) && !card.tapped).length;
  const spell = (name, cost) => lands >= cost && object(decision, byName(view.myHand, name)?.id);
  if (session === peer && !match.responded && byName(view.stack, sign)) {
    assert.equal(view.activePlayerId, rival.playerId);
    assert.equal(view.priorityPlayerId, self.playerId);
    const answer = spell(counter, 2);
    assert.ok(answer, 'A prioridade de resposta deve oferecer a anulação.');
    match.responded = true;
    console.log('A prioridade do assento inativo ofereceu Counterspell em resposta a Sign in Blood.');
    return answer;
  }
  if (view.stack.length) return 'pass';
  if (session === peer && !match.bounced && match.damage.length === 2 &&
      byName(rival.battlefield, voidwalker) && byName(self.battlefield, talrand) && byName(self.battlefield, mystic)) {
    const answer = spell(bounce, 1);
    if (answer) {
      match.bounced = true;
      return answer;
    }
  }
  if (view.activePlayerId !== self.playerId || view.phase !== 'PRECOMBAT_MAIN') return 'pass';
  const land = view.myHand.find(card => isLand(card) && object(decision, card.id));
  if (land) return object(decision, land.id);

  const command = byName(self.commandList, session === host ? maralen : talrand);
  const cast = object(decision, command?.id);
  if (session === peer) {
    if (cast && lands >= 4) return cast;
    return spell(mystic, 4) || 'pass';
  }

  const expectedCost = match.casts.length ? 5 : 3;
  if (cast && lands >= expectedCost) {
    if (match.casts.length) assert.ok(match.returned && command.id === maralenId());
    match.casts.push({ id: command.id, mana: 0, cost: expectedCost, turn: view.turn });
    return cast;
  }
  if (!byName(self.battlefield, voidwalker)) return spell(voidwalker, 2) || 'pass';
  const answer = match.returned && byName(self.battlefield, maralen) && spell(sign, 2);
  if (answer && !match.sign) {
    match.sign = { life: self.life, hand: self.handCount };
    return answer;
  }
  return 'pass';
}

function choose(session, prompt, decision) {
  const { method, data } = prompt;
  const { gameView: view, message = '' } = data;
  const self = player(view);
  const rival = player(view, false);
  const black = session === host ? self : rival;
  const commander = byName(black.battlefield, maralen);
  if (decision.combat === 'attackers') {
    if (session !== host || match.attacks.length >= 2 || match.attacks.at(-1)?.turn === view.turn) return 'done';
    const option = object(decision, commander?.id);
    if (!option) return 'done';
    match.attacks.push({ turn: view.turn, life: rival.life });
    return option;
  }
  if (decision.combat === 'blockers') return 'done';
  if (method === 'GAME_SELECT' && decision.alternatives.some(a => a.id === 'pass')) {
    const cast = match.casts.at(-1);
    if (session === host && cast && commander && !cast.verified) {
      assert.equal(cast.mana, cast.cost);
      cast.verified = true;
      console.log('Conjuração %d da zona de comando paga com %d manas pretas.', match.casts.length, cast.mana);
    }
    return priority(session, view, decision, self, rival);
  }
  if (method === 'GAME_PLAY_MANA') {
    const land = self.battlefield.find(card => isLand(card) && !card.tapped && object(decision, card.id));
    const cast = match.casts.at(-1);
    if (session === host && cast && !cast.verified && cast.turn === view.turn) {
      assert.equal(land?.name, 'Swamp');
      cast.mana++;
    }
    return object(decision, land?.id);
  }
  if (method === 'GAME_ASK' && /mulligan/i.test(message)) {
    const name = session === host ? maralen : talrand;
    assert.equal(byName(self.commandList, name)?.name, name);
    assert.equal(byName(view.myHand, name), undefined);
    return 'no';
  }
  if (session === host && method === 'GAME_ASK' && /command zone/i.test(message) && match.bounced && !match.returned) {
    match.replacementAccepted = true;
    return 'yes';
  }
  if (method === 'GAME_TARGET' && /starting player/i.test(message)) {
    return target(decision, black.playerId);
  }
  if (method === 'GAME_TARGET' && view.step === 'DECLARE_ATTACKERS' && match.attacks.at(-1)?.turn === view.turn) {
    return target(decision, rival.playerId);
  }
  if (method === 'GAME_TARGET' && /pick triggered ability/i.test(message) && session === peer) {
    assert.equal(decision.alternatives.length, 2);
    const option = decision.alternatives.find(({ value }) => /talrand|drake/i.test(data.choices[value]));
    assert.ok(option, 'A escolha de ordenação deve identificar o gatilho de Talrand.');
    match.triggerChoices.push(option.id);
    return option.id;
  }
  if (method === 'GAME_TARGET' && /^Select a card$/i.test(message) && Object.keys(data.offeredCardNames ?? {}).length > 7) {
    const wanted = session === host ? [sign, voidwalker, 'Swamp'] : [bounce, mystic, counter, 'Island'];
    const offered = Object.entries(data.offeredCardNames);
    const basic = wanted.at(-1);
    const id = wanted.filter(name => !byName(view.myHand, name) || name === basic)
      .map(name => offered.find(([, label]) => label === name)?.[0]).find(Boolean);
    return target(decision, id);
  }
  if (method === 'GAME_TARGET') {
    if (session === host && match.sign) return target(decision, self.playerId);
    if (session === peer && match.responded) return target(decision, byName(view.stack, sign)?.id);
    if (session === peer && match.bounced) return target(decision, commander?.id);
  }
  if (method === 'GAME_CHOOSE_ABILITY' && decision.alternatives.length === 1) return decision.alternatives[0].id;
}

async function play(session) {
  for (let i = 0; i < 400; i++) {
    const prompt = await session.waitForPrompt();
    const { method, data } = prompt;
    const view = data.gameView;
    if (observe(session, view)) return;
    const decision = decisionFromPrompt(prompt);
    const alternativeId = choose(session, prompt, decision);
    assert.ok(alternativeId, `Pergunta sem roteiro em ${view.turn} ${view.step}: ${method}.`);
    assert.equal((await session.answerDecision({ key: decision.key, alternativeId })).accepted, true);
  }
  throw new Error('O roteiro excedeu o limite de perguntas.');
}

let failure;
try {
  await Promise.all([host.connect(), peer.connect()]);
  const tableId = await host.createPrivateDuel(table, password);
  await host.seat(tableId, password, deck(maralen, 'Swamp', [sign, voidwalker]));
  assert.equal(await peer.findPrivateDuel(table), tableId);
  await peer.seat(tableId, password, deck(talrand, 'Island', [bounce, mystic, counter]));
  await host.start();
  await Promise.all([host.joinGame(), peer.joinGame()]);
  await Promise.all([host.waitForInitialView(), peer.waitForInitialView()]);
  await Promise.race([play(host), play(peer)]);
  await peer.concede();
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
