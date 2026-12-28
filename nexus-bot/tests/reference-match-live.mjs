import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { DecisionController } from '../src/main/js/decision-controller.mjs';
import { NexusSession } from '../src/main/js/nexus-session.mjs';
import { createDeterministicStrategy, createStats } from './reference-bot.mjs';

const SIMPLE_DECK = new URL('../decks/mono-verde-simples.txt', import.meta.url);
const MAX_DECISIONS_PER_SEAT = 2_000;
const WAIT_MS = 35_000;

function formatPause(label, intervention) {
  const detail = {
    seat: label,
    code: intervention.code ?? 'unknown',
    warning: intervention.warning,
    method: intervention.decision?.method ?? null,
    turn: intervention.decision?.key?.revision ?? null,
    message: intervention.question?.message ?? null,
    detail: intervention.question?.detail ?? null,
    alternatives: intervention.decision?.alternatives?.map(option => option.id) ?? [],
  };
  return `Bot pausou sem ação automática: ${JSON.stringify(detail)}`;
}

async function runSeat(label, session, controller) {
  for (let i = 0; i < MAX_DECISIONS_PER_SEAT; i++) {
    let outcome;
    try {
      outcome = await controller.step();
    } catch (error) {
      // waitForPrompt rejects once the match ends naturally (END_GAME_INFO / GAME_OVER).
      if (/A partida terminou antes da escolha/.test(error.message)) {
        return;
      }
      throw error;
    }
    if (outcome?.paused) {
      throw new Error(formatPause(label, outcome));
    }
  }
  throw new Error(`Limite de ${MAX_DECISIONS_PER_SEAT} decisões excedido no assento ${label}.`);
}

async function runReferenceMatch({ name, seatA, seatB, expectWinner, verifyEnd }) {
  const suffix = randomBytes(3).toString('hex');
  const tableName = `T20 ${name} ${suffix}`;
  const password = randomBytes(12).toString('hex');
  const host = new NexusSession(`T20A${suffix}`, { waitMs: WAIT_MS });
  const peer = new NexusSession(`T20B${suffix}`, { waitMs: WAIT_MS });
  const statsA = createStats();
  const statsB = createStats();
  const warnings = [];
  const startedAt = Date.now();
  let lastViewA;
  let lastViewB;

  const seenPrompts = new Set();
  const strategyA = createDeterministicStrategy({ mode: seatA.mode, stats: statsA });
  const strategyB = createDeterministicStrategy({ mode: seatB.mode, stats: statsB });
  const recordPrompt = (seat, prompt) => {
    const view = prompt.data.gameView;
    const msg = prompt.data.message ?? '';
    const key = `${seat}|${prompt.method}|${view.phase}/${view.step}|${msg}`;
    if (!seenPrompts.has(key)) {
      seenPrompts.add(key);
      if (process.env.DEBUG_PROMPTS === '1') console.log(`PROMPT ${key}`);
    }
  };
  const controllerA = new DecisionController(
    host,
    (prompt, decision, history) => {
      lastViewA = prompt.data.gameView;
      recordPrompt('A', prompt);
      return strategyA(prompt, decision, history);
    },
    text => warnings.push(`[A] ${text}`),
  );
  const controllerB = new DecisionController(
    peer,
    (prompt, decision, history) => {
      lastViewB = prompt.data.gameView;
      recordPrompt('B', prompt);
      return strategyB(prompt, decision, history);
    },
    text => warnings.push(`[B] ${text}`),
  );

  let failure;
  try {
    await Promise.all([host.connect(), peer.connect()]);
    const tableId = await host.createPrivateDuel(tableName, password, {
      mulliganType: 'LONDON',
      freeMulligans: 0,
    });
    await host.seat(tableId, password, seatA.deck);
    assert.equal(await peer.findPrivateDuel(tableName), tableId);
    await peer.seat(tableId, password, seatB.deck);
    await host.start();
    await Promise.all([host.joinGame(), peer.joinGame()]);
    await Promise.all([host.waitForInitialView(), peer.waitForInitialView()]);
    lastViewA = host.seatView;
    lastViewB = peer.seatView;

    const [runA, runB] = await Promise.allSettled([
      runSeat('A', host, controllerA),
      runSeat('B', peer, controllerB),
    ]);
    if (runA.status === 'rejected') throw runA.reason;
    if (runB.status === 'rejected') throw runB.reason;

    const [resultA, resultB] = await Promise.all([host.waitForResult(), peer.waitForResult()]);
    assert.equal(resultA.won, !resultB.won, 'Os dois assentos devem observar resultados opostos.');
    assert.deepEqual(
      resultA.won ? resultA : resultB,
      { won: true, wins: 1, losses: 0 },
      'O vencedor deve registrar placar 1-0.',
    );
    const loserResult = resultA.won ? resultB : resultA;
    assert.equal(loserResult.won, false, 'O perdedor deve receber won=false.');
    assert.equal(loserResult.wins, 0, 'O perdedor deve registrar wins=0.');
    assert.ok(loserResult.losses === 0 || loserResult.losses === 1,
      `Valor inesperado de losses no perdedor: ${loserResult.losses}`);
    if (expectWinner) {
      assert.equal(resultA.won ? 'A' : 'B', expectWinner, `Vencedor inesperado em ${name}.`);
    }
    if (verifyEnd) {
      verifyEnd({ name, viewA: lastViewA, viewB: lastViewB, statsA, statsB, resultA, resultB });
    }
    assert.equal(warnings.length, 0, `O auxiliar não deve pausar nem emitir avisos: ${warnings.join(' | ')}`);
    assert.equal(host.seatView, undefined, 'A visão do assento A deve ser limpa após o fim.');
    assert.equal(peer.seatView, undefined, 'A visão do assento B deve ser limpa após o fim.');

    const durationMs = Date.now() - startedAt;
    const summarize = (stats) => ({
      decisions: stats.decisions,
      maxTurn: stats.maxTurn,
      lands: stats.landsPlayed,
      spells: stats.spellsCast,
      mana: stats.manaActivations,
      attacks: stats.attacksDeclared,
      blocks: stats.blocksDeclared,
      allocations: stats.allocations,
      discards: stats.discards,
    });
    const summary = {
      case: name,
      durationMs,
      winner: resultA.won ? 'A' : 'B',
      resultA,
      resultB,
      seatA: summarize(statsA),
      seatB: summarize(statsB),
    };
    console.log(JSON.stringify(summary));
    return summary;
  } catch (error) {
    failure = error;
    if (lastViewA) {
      const self = lastViewA.players.find(player => player.playerId === lastViewA.myPlayerId);
      const other = lastViewA.players.find(player => player.playerId !== lastViewA.myPlayerId);
      console.error(`Falha em ${name} (turno ${lastViewA.turn} ${lastViewA.phase}/${lastViewA.step}, vida A=${self?.life} B=${other?.life}): ${error.message}`);
    }
  } finally {
    const closing = await Promise.allSettled([host.close(), peer.close()]);
    for (const item of closing) {
      if (item.status === 'rejected') failure ??= item.reason;
    }
  }
  throw failure;
}

const scenarios = [
  {
    name: 'mirror-combate',
    seatA: { deck: SIMPLE_DECK, mode: 'standard' },
    seatB: { deck: SIMPLE_DECK, mode: 'no-block' },
    verifyEnd: ({ statsA, statsB }) => {
      assert.ok(statsA.landsPlayed >= 4, 'Assento A deve baixar terrenos.');
      assert.ok(statsA.spellsCast >= 2, 'Assento A deve conjurar mágicas.');
      assert.ok(statsB.spellsCast >= 1, 'Assento B deve conjurar mágicas.');
      assert.ok(statsA.attacksDeclared + statsB.attacksDeclared >= 4, 'A partida deve concluir por combate.');
    },
  },
  {
    name: 'dano-comandante',
    seatA: { deck: SIMPLE_DECK, mode: 'commander-focus' },
    seatB: { deck: SIMPLE_DECK, mode: 'passive' },
    expectWinner: 'A',
    verifyEnd: ({ name, viewA, statsA, statsB }) => {
      const rival = viewA.players.find(player => player.playerId !== viewA.myPlayerId);
      const maxCommanderDamage = Math.max(
        0,
        ...viewA.commanderDamage.map(row => row.byPlayer[rival.playerId] ?? 0),
      );
      assert.ok(statsA.attacksDeclared >= 3, 'Comandante deve atacar ao menos 3 vezes.');
      assert.ok(maxCommanderDamage >= 18, 'Dano de comandante deve acumular antes do golpe final.');
      assert.ok(rival.life > 0, 'Oponente deve perder por dano de comandante com vida acima de 0.');
      assert.ok(statsB.discards >= 1, 'Assento passivo deve descartar ao limite de mão em partida real.');
      console.log(`Última visão antes do fim (${name}): turno ${viewA.turn}, vida B=${rival.life}, dano de comandante acumulado visível=${maxCommanderDamage}.`);
    },
  },
  {
    name: 'espelho-bloqueios',
    seatA: { deck: SIMPLE_DECK, mode: 'standard' },
    seatB: { deck: SIMPLE_DECK, mode: 'standard' },
    verifyEnd: ({ statsA, statsB }) => {
      assert.ok(statsA.blocksDeclared + statsB.blocksDeclared >= 1, 'Ao menos um assento deve bloquear em combate.');
    },
  },
];

const filter = process.argv[2];
const selected = filter ? scenarios.filter(item => item.name === filter) : scenarios;
assert.ok(selected.length > 0, `Cenário desconhecido: ${filter}. Use: ${scenarios.map(s => s.name).join(', ')}`);

for (const scenario of selected) {
  await runReferenceMatch(scenario);
}
