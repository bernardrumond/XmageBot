import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { decisionFromPrompt } from '../src/main/js/decision-contract.mjs';
import { NexusSession } from '../src/main/js/nexus-session.mjs';

const maralen = 'Maralen of the Mornsong';
const rograkh = 'Rograkh, Son of Rohgahh';
const snuff = 'Snuff Out';
const brutality = 'Collective Brutality';
const command = 'Profane Command';
const ballName = 'Crystal Ball';
const rites = 'Village Rites';
const scry = 'scry';
const spells = [snuff, brutality, command, ballName, rites];
const manaNeeded = { [snuff]: 0, [brutality]: 2, [command]: 4, [ballName]: 3, [rites]: 1 };
const needsCreatureTarget = new Set([snuff, brutality, command]);
const fixture = (commander, land, additions = []) => ({
  commanders: [{ cardName: commander, amount: 1 }],
  cards: [{ cardName: land, amount: 99 - additions.length },
    ...additions.map(cardName => ({ cardName, amount: 1 }))],
});
const suffix = randomBytes(4).toString('hex');
const tableName = `T16 ${suffix}`;
const password = randomBytes(12).toString('hex');
const host = new NexusSession(`T16A${suffix}`, { waitMs: 20_000 });
const peer = new NexusSession(`T16B${suffix}`, { waitMs: 20_000 });

const main = new Set(['PRECOMBAT_MAIN', 'POSTCOMBAT_MAIN']);
const player = (view, own = true) => view.players.find(p => (p.playerId === view.myPlayerId) === own);
const isLand = card => card.cardTypes.includes('LAND');

function findAlternative(decision, predicate) {
  return decision.alternatives.find(predicate)?.id;
}

function findCard(cards, name, decision) {
  return cards.find(card => card.name === name && decision.alternatives.some(item => item.value === card.id));
}

function startAction(name, view) {
  const self = player(view);
  const opponent = player(view, false);
  return { name, life: self.life, opponentLife: opponent.life,
    handCount: self.handCount, mana: [], targets: [], groupedTargets: [], modes: [], order: [] };
}

function verifyResolution(action, view) {
  if (view.stack.length) return false;
  const self = player(view);
  const opponent = player(view, false);
  const gone = id => !opponent.battlefield.some(card => card.id === id);
  if (action.name === scry) {
    if (action.order.length !== 2 || !view.myHand.some(card => card.id === action.order[1])) return false;
    assert.ok(!view.myHand.some(card => card.id === action.order[0]),
      'A carta escolhida primeiro deve ficar abaixo da comprada.');
    console.log('Ordenação: a segunda carta colocada no topo foi comprada primeiro.');
    return true;
  }
  if (action.name === ballName) return self.battlefield.some(card => card.name === ballName);
  if (!self.graveyard.some(card => card.name === action.name)) return false;
  assert.equal(action.mana.length, manaNeeded[action.name]);
  assert.ok(action.mana.every(name => name === 'Swamp'), 'O pagamento do cenário precisa usar mana preta.');
  switch (action.name) {
    case snuff:
      assert.ok(action.alternate && gone(action.targets[0]));
      assert.equal(self.life, action.life - 4);
      console.log('Custo alternativo: Snuff Out pagou quatro de vida e destruiu a criatura.');
      break;
    case brutality:
      assert.equal(action.modes.length, 2);
      assert.ok(self.graveyard.some(card => card.id === action.discard), 'A carta descartada deve chegar ao cemitério.');
      assert.ok(action.targets.includes(opponent.playerId) && action.targets.length === 2);
      assert.ok(gone(action.targets.find(id => id !== opponent.playerId)));
      assert.equal(self.life, action.life + 2);
      assert.equal(opponent.life, action.opponentLife - 2);
      console.log('Modos, descarte e alvos: Collective Brutality aplicou os dois modos escolhidos.');
      break;
    case command:
      assert.equal(action.x, 2);
      assert.equal(action.modes.length, 2);
      assert.ok(action.targets.includes(opponent.playerId) && action.targets.length === 3);
      assert.equal(action.groupedTargets.length, 2, 'Os dois alvos de criatura devem vir da mesma seleção.');
      assert.ok(action.groupedTargets.every(id => action.targets.includes(id)));
      assert.equal(opponent.life, action.opponentLife - 2);
      console.log('X, mana colorida e alvos múltiplos: Profane Command pagou quatro manas pretas, escolheu X=2 e alvejou duas criaturas e um jogador.');
      break;
    case rites:
      assert.ok(action.sacrifice && !self.battlefield.some(card => card.id === action.sacrifice));
      assert.ok(self.commandList.some(card => card.id === action.sacrifice));
      assert.equal(self.handCount, action.handCount + 1);
      console.log('Sacrifício: Village Rites sacrificou Maralen como custo e comprou duas cartas.');
      break;
  }
  return true;
}

async function answer(session, decision, response) {
  assert.ok(response, `${decision.method} ficou sem escolha válida.`);
  const fields = typeof response === 'string' ? { alternativeId: response } : response;
  assert.equal((await session.answerDecision({ key: decision.key, ...fields })).accepted, true);
}

async function play(session, first) {
  let active;
  let next = 0;
  let searched;
  let verifiedSearch = false;
  for (let i = 0; i < 450; i++) {
    const prompt = await session.waitForPrompt();
    const { method, data } = prompt;
    const { gameView: view, message = '' } = data;
    const self = player(view);
    const other = player(view, false);
    const creature = other.battlefield.find(card => card.name === rograkh);
    const hasPriorityChoice = method === 'GAME_SELECT' && /play .*abilities|cast .*abilities|priority/i.test(message);
    if (first && searched && view.myHand.some(card => card.id === searched)) {
      if (!verifiedSearch) console.log('Busca: a carta selecionada na biblioteca entrou na mão.');
      verifiedSearch = true;
      searched = undefined;
    }
    if (hasPriorityChoice && active && verifyResolution(active, view)) {
      if (active.name === scry) {
        assert.ok(verifiedSearch);
        return;
      }
      active = undefined;
    }
    const decision = decisionFromPrompt(prompt);
    const target = id => findAlternative(decision, option => option.kind === 'target' && option.value === id);
    const object = id => findAlternative(decision, option => option.kind === 'object' && option.value === id);
    const byLabel = regex => findAlternative(decision, option => regex.test(data.choices?.[option.value] ??
      data.choice?.keyChoices?.[option.value] ?? option.value));
    const cards = Object.entries(data.offeredCardNames ?? {});
    let response;
    if (method === 'GAME_TARGET' && /starting player/i.test(message)) {
      response = target(first ? self.playerId : other.playerId);
    } else if (method === 'GAME_ASK' && /mulligan/i.test(message)) {
      response = 'no';
    } else if (method === 'GAME_TARGET' && /^Select a card$/i.test(message) && cards.length > 7) {
      const wanted = first ? spells.slice(next).find(name => !view.myHand.some(card => card.name === name)) : 'Mountain';
      const [id] = cards.find(([, name]) => name === wanted) ?? cards[0];
      if (wanted) assert.ok(cards.some(([, name]) => name === wanted), 'A carta esperada precisa estar disponível na busca.');
      response = target(id);
      if (first) searched = id;
    } else if (method === 'GAME_ASK' && /command zone/i.test(message)) {
      response = 'yes';
    } else if (method === 'GAME_PLAY_MANA') {
      const source = self.battlefield.find(card => isLand(card) && !card.tapped && object(card.id));
      response = object(source?.id);
      if (source && active) active.mana.push(source.name);
    } else if (decision.combat) {
      response = 'done';
    } else if (method === 'GAME_SELECT' && decision.alternatives.some(({ id }) => id === 'pass')) {
      response = 'pass';
      if (view.activePlayerId === self.playerId && main.has(view.phase) && !view.stack.length) {
        const lands = self.battlefield.filter(card => isLand(card) && !card.tapped).length;
        const land = view.myHand.find(card => isLand(card) && object(card.id));
        const commander = first ? maralen : rograkh;
        const fromCommand = findCard(self.commandList, commander, decision);
        const spell = first && findCard(view.myHand, spells[next], decision);
        const ball = first && findCard(self.battlefield, ballName, decision);
        if (land) {
          response = object(land.id);
        } else if (fromCommand && lands >= (first ? 3 : 0) && (!first || next === 0)) {
          response = object(fromCommand.id);
        } else if (!active && spell && lands >= manaNeeded[spell.name] &&
            (!needsCreatureTarget.has(spell.name) || creature)) {
          active = startAction(spells[next++], view);
          response = object(spell.id);
        } else if (!active && ball && next === spells.length && lands >= 1 &&
            self.graveyard.some(card => card.name === rites)) {
          active = startAction(scry, view);
          response = object(ball.id);
        }
      }
    } else if (method === 'GAME_TARGET' && active?.name === snuff) {
      response = target(creature?.id);
      active.targets.push(creature?.id);
    } else if (method === 'GAME_CHOOSE_CHOICE' && active?.name === snuff) {
      response = byLabel(/pay 4 life/i);
      active.alternate = !!response;
    } else if (method === 'GAME_TARGET' && active?.name === brutality && /discard/i.test(message)) {
      active.discard = view.myHand.find(card => isLand(card) && target(card.id))?.id;
      response = target(active.discard);
    } else if (method === 'GAME_GET_AMOUNT' && active?.name === command) {
      response = { value: 2 };
      active.x = response.value;
    } else if (method === 'GAME_TARGET' && active?.name === brutality) {
      const id = target(creature?.id) ? creature.id : other.playerId;
      active.targets.push(id);
      response = target(id);
    } else if (method === 'GAME_TARGET' && active?.name === command) {
      const ownCreature = self.battlefield.find(card => card.name === maralen);
      const id = [other.playerId, ownCreature?.id, creature?.id].find(id => target(id) && !active.targets.includes(id));
      if (id) {
        active.targets.push(id);
        if (id !== other.playerId) active.groupedTargets.push(id);
        response = target(id);
      } else if (decision.alternatives.some(option => option.id === 'done')) {
        response = 'done';
      }
    } else if (method === 'GAME_TARGET' && active?.name === rites) {
      active.sacrifice = self.battlefield.find(card => card.name === maralen)?.id;
      response = target(active.sacrifice);
    } else if (method === 'GAME_TARGET' && active?.name === scry && /put on the bottom.*Scry/i.test(message)) {
      response = 'done';
    } else if (method === 'GAME_TARGET' && active?.name === scry && /last one chosen will be topmost/i.test(message)) {
      assert.equal(cards.length, 2);
      active.order = cards.map(([id]) => id);
      response = target(active.order[0]);
    } else if (method === 'GAME_CHOOSE_ABILITY' && [brutality, command].includes(active?.name) && /choose mode/i.test(message)) {
      const mode = byLabel(active.name === command ? /target player loses|target creatures gain fear/i :
        /target opponent loses|target creature gets [-−]2/i);
      if (mode) active.modes.push(mode);
      response = mode ?? byLabel(/^Done$/i);
    } else if (method === 'GAME_CHOOSE_ABILITY') {
      response = active?.name === scry ? byLabel(/scry/i) :
        (decision.alternatives.length === 1 ? decision.alternatives[0].id : undefined);
    }
    if (!response) {
      throw new Error(`Pergunta inesperada em ${active?.name ?? 'prioridade'} (${method}, turno ${view.turn}).`);
    }
    await answer(session, decision, response);
  }
  throw new Error('O roteiro excedeu o limite de perguntas.');
}

let failure;
try {
  await Promise.all([host.connect(), peer.connect()]);
  const tableId = await host.createPrivateDuel(tableName, password, { mulliganType: 'LONDON', freeMulligans: 0 });
  await host.seat(tableId, password, fixture(maralen, 'Swamp', spells));
  assert.equal(await peer.findPrivateDuel(tableName), tableId);
  await peer.seat(tableId, password, fixture(rograkh, 'Mountain'));
  await host.start();
  await Promise.all([host.joinGame(), peer.joinGame()]);
  await Promise.all([host.waitForInitialView(), peer.waitForInitialView()]);
  assert.equal(await Promise.race([play(host, true).then(() => host), play(peer, false)]), host);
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
