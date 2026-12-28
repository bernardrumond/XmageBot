import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { stdin } from 'node:process';

const GAME_TYPE = 'Commander Two Player Duel';
const DECK_TYPE = 'Variant Magic - Commander';
const DECK_PATH = new URL('../../decks/jodah-caos.txt', import.meta.url);
const DEADLINE_MS = 30_000;

async function readTestDeck() {
  const list = (await readFile(DECK_PATH, 'utf8')).trim().split(/\r?\n/).filter(Boolean);
  const entries = list.map((line) => {
    const match = /^(\d+) (.+)$/.exec(line);
    if (!match) throw new Error('Formato inesperado no baralho de teste.');
    const [, amount, cardName] = match;
    return { amount: Number(amount), cardName };
  });
  const [commander, ...cards] = entries;
  if (commander?.cardName !== 'Jodah, Archmage Eternal' || commander.amount !== 1 ||
      entries.reduce((total, entry) => total + entry.amount, 0) !== 100) {
    throw new Error('O baralho de teste precisa ter 100 cartas, com Jodah como comandante.');
  }
  return { cards, commanders: [commander] };
}

function observeHand(data, username) {
  const view = data?.gameView ?? data;
  if (!Array.isArray(view?.players) || view.players.length !== 2 ||
      !view.myPlayerId || !view.myHand || typeof view.myHand !== 'object') return null;

  const self = view.players.find((player) => player.playerId === view.myPlayerId);
  const opponent = view.players.find((player) => player.playerId !== view.myPlayerId);
  const ownHandCount = Object.keys(view.myHand).length;
  if (self?.name !== username || !opponent?.playerId || opponent.name === username ||
      ownHandCount !== 7 || self.handCount !== ownHandCount) return null;

  return {
    ownHandCount,
    opponentHandCount: opponent.handCount,
    opponentHandsEntries: Object.keys(view.opponentHands ?? {}).length,
  };
}

export async function testSecondSeat({ tableName, username, password, progress = () => {}, roundTrip = false }) {
  if (!tableName || !/^[a-zA-Z0-9_]{1,14}$/.test(username) || !password) {
    throw new Error('Informe uma mesa privada, um nome de até 14 caracteres e a senha temporária.');
  }

  const deck = await readTestDeck();
  const socket = new WebSocket('ws://127.0.0.1:8787');
  const pending = new Map();
  let requestId = 0;
  let connected = false;
  let joinedTable;
  let gameId;
  let hand;
  let startingPlayerChoice;
  let table;
  let closed;
  const observedViews = new Set();
  let mulligan, priority, advanced;
  let passed = false;

  socket.addEventListener('message', ({ data: raw }) => {
    let message;
    try {
      message = JSON.parse(raw);
    } catch {
      return;
    }
    if (message.type === 'result') {
      const complete = pending.get(message.requestId);
      if (!complete) return;
      const code = /^([A-Z_]{1,24})$/.test(message.errorCode) ? message.errorCode : 'FAILED';
      complete(message.ok === true, code, message.data?.attached === false);
    }
    if (message.type === 'lobby' && !joinedTable) {
      const candidates = (message.tables ?? []).filter((item) =>
        item.tableName === tableName && item.passworded === true &&
        item.gameType === GAME_TYPE && item.deckType === 'Commander');
      table = candidates.length === 1 ? candidates[0] : undefined;
    }
    if (message.type !== 'event') return;
    if (message.method === 'START_GAME') {
      gameId ??= message.objectId ?? message.data?.gameId;
    } else if (['GAME_INIT', 'GAME_UPDATE', 'GAME_UPDATE_AND_INFORM', 'GAME_ASK', 'GAME_TARGET', 'GAME_SELECT'].includes(message.method)) {
      const view = message.data?.gameView ?? message.data;
      const choosingStarter = message.method === 'GAME_TARGET' &&
        /\bstarting player\b/i.test(message.data?.message);
      const diagnostic = {
        event: message.method,
        gameMatch: !!gameId && gameId === message.objectId,
        gameIdPresent: !!message.objectId,
        selfIdPresent: !!view?.myPlayerId,
        players: Array.isArray(view?.players) ? view.players.map(player => ({
          selfId: player.playerId === view.myPlayerId,
          selfName: player.name === username,
          handCount: player.handCount,
        })) : null,
        ownHandCount: view?.myHand ? Object.keys(view.myHand).length : null,
        ...(message.method === 'GAME_TARGET' ? {
          choosingStarter,
          selfInTargets: message.data?.targets?.includes?.(view?.myPlayerId) === true,
        } : {}),
      };
      const summary = JSON.stringify(diagnostic);
      if (!observedViews.has(summary)) {
        observedViews.add(summary);
        progress(summary);
      }
      if (!diagnostic.gameMatch) return;
      if (choosingStarter && diagnostic.ownHandCount === 0 && diagnostic.selfInTargets &&
          view.players?.some((player) => player.playerId === view.myPlayerId && player.name === username)) {
        startingPlayerChoice ??= { gameId, value: view.myPlayerId };
      }
      const observed = observeHand(message.data, username);
      if (observed) hand ??= { event: message.method, ...observed };
      if (!roundTrip || !view?.myPlayerId ||
          !view.players?.some(p => p.playerId === view.myPlayerId && p.name === username)) return;
      const isKeep = /mulligan/i.test(message.data?.message);
      const isPriority = /play spells and abilities|cast spells and activate abilities|priority/i.test(message.data?.message);
      const step = typeof view.step === 'string' && /^[a-z_ ]{2,32}$/i.test(view.step) ? view.step : null;
      if (['GAME_ASK','GAME_SELECT'].includes(message.method)) {
        progress(JSON.stringify({method: message.method, isKeep, isPriority, step}));
      }
      if (message.method === 'GAME_ASK' && isKeep && observed) mulligan ??= {gameId, value:false};
      if (mulligan && message.method === 'GAME_SELECT' && isPriority && step) priority ??= {step};
      if (passed && step && priority.step !== step) advanced ??= step;
    }
  });

  async function waitFor(check, stage, timeout = DEADLINE_MS) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      const value = check();
      if (value) return value;
      if (socket.readyState >= WebSocket.CLOSING) throw new Error(`A ponte fechou durante ${stage}.`);
      await delay(100);
    }
    throw new Error(`Tempo limite em ${stage}.`);
  }

  function command(action, args, timeout = DEADLINE_MS) {
    return new Promise((resolve, reject) => {
      const id = String(++requestId);
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Tempo limite em ${action}.`));
      }, timeout);
      pending.set(id, (ok, code, newSession) => {
        clearTimeout(timer);
        pending.delete(id);
        if (ok) resolve(newSession);
        else reject(new Error(`A ponte rejeitou ${action} (${code}).`));
      });
      try {
        socket.send(JSON.stringify({ action, requestId: id, args }));
      } catch {
        clearTimeout(timer);
        pending.delete(id);
        reject(new Error(`Falha ao enviar ${action}.`));
      }
    });
  }

  async function close() {
    if (closed) return;
    closed = true;
    try {
      if (connected && socket.readyState === WebSocket.OPEN) {
        try {
          if (gameId) await command('quitMatch', { gameId }, 5_000);
          else if (joinedTable) await command('leaveTable', joinedTable, 5_000);
        } finally {
          await command('disconnect', {}, 5_000);
        }
      }
    } finally {
      socket.close();
    }
  }

  try {
    await waitFor(() => socket.readyState === WebSocket.OPEN, 'abertura do WebSocket');
    const newSession = await command('connect', { host: 'localhost', port: 17171, username });
    if (!newSession) throw new Error('O nome informado já tem uma sessão na ponte.');
    connected = true;
    progress('Sessão independente confirmada.');

    const match = await waitFor(() => {
      // O primeiro anúncio da mesa pode chegar antes de o anfitrião sentar.
      if (table?.controllerName && table.seats?.length === 2 &&
          table.seats.some(seat => seat.playerName?.toLowerCase() === table.controllerName.toLowerCase())) {
        return table;
      }
    }, 'localização da mesa privada com anfitrião');
    const seats = match.seats ?? [];
    const host = seats.find((seat) => seat.playerName?.toLowerCase() === match.controllerName?.toLowerCase());
    if (seats.length !== 2 || host?.playerType !== 'HUMAN' ||
        host.playerName.toLowerCase() === username.toLowerCase() ||
        !seats.some((seat) => seat.playerType === 'HUMAN' && !seat.playerId)) {
      throw new Error('A mesa precisa ter um anfitrião humano e uma vaga humana livre.');
    }

    await command('joinTable', {
      tableId: match.tableId, password, playerName: username, playerType: 'HUMAN',
      gameType: GAME_TYPE, deckType: DECK_TYPE, deck,
    });
    joinedTable = { tableId: match.tableId };
    progress('Vaga humana ocupada. Aguardando o anfitrião iniciar.');

    await waitFor(() => gameId, 'início pelo anfitrião', 90_000);
    await command('joinGame', { gameId });
    progress('Auxiliar conectado à partida.');
    await waitFor(() => hand || startingPlayerChoice, 'preparação da mão inicial');
    if (!hand && startingPlayerChoice) {
      await command('sendPlayerUUID', startingPlayerChoice);
      progress('Auxiliar escolhido como primeiro jogador na preparação.');
    }
    const evidence = await waitFor(() => hand, 'mão inicial do auxiliar');
    if (roundTrip) {
      await command('sendPlayerBoolean', await waitFor(() => mulligan, 'mulligan', 90_000));
      progress('Mão mantida.');
      await waitFor(() => priority, 'prioridade', 120_000);
      passed = true;
      await command('sendPlayerBoolean', { gameId, value: false });
      progress('Prioridade passada.');
      evidence.from = priority.step;
      evidence.to = await waitFor(() => advanced, 'avanço de etapa', 120_000);
    }
    return { evidence, close };
  } catch (error) {
    await close().catch(() => {});
    throw error;
  }
}

if (import.meta.main) {
  try {
    if (stdin.isTTY) throw new Error('Forneça a senha temporária pela entrada padrão sem eco.');
    stdin.setEncoding('utf8');
    let password = '';
    for await (const chunk of stdin) password += chunk;
    const [, , tableName, username] = process.argv;
    const { evidence, close } = await testSecondSeat({
      tableName, username, password: password.replace(/\r?\n$/, ''), progress: console.log,
      roundTrip: process.argv[4] === '--round-trip',
    });
    try {
      console.log(evidence);
      await delay(15_000);
    } finally {
      await close();
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
