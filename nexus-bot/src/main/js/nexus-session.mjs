import { setTimeout as delay } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import { SeatView } from './seat-view.mjs';
import { analyzeDeck } from './deck-strategy.mjs';
import { seatPrompt } from './seat-prompt.mjs';
import { decisionFromPrompt, manualDecisionFromPrompt } from './decision-contract.mjs';
import { decisionCommand } from './decision-answer.mjs';
import { DECK_TYPE, GAME_TYPE, MULTIPLAYER_GAME_TYPE, readCommanderDeck, validateCommanderDeck } from './commander-deck.mjs';

const PROMPTS = new Set([
  'GAME_ASK', 'GAME_TARGET', 'GAME_SELECT', 'GAME_CHOOSE_ABILITY', 'GAME_CHOOSE_PILE',
  'GAME_CHOOSE_CHOICE', 'GAME_PLAY_MANA', 'GAME_PLAY_XMANA', 'GAME_GET_AMOUNT', 'GAME_GET_MULTI_AMOUNT',
]);

function isPrivateDuel(table) {
  return table?.passworded === true && table.gameType === GAME_TYPE && table.deckType === 'Commander';
}

function isPrivateMultiplayer(table) {
  return table?.passworded === true && table.gameType === MULTIPLAYER_GAME_TYPE && table.deckType === 'Commander';
}

class BridgeRejection extends Error {
  constructor(action, code) {
    super(`A ponte rejeitou ${action} (${code}).`);
    this.code = code;
  }
}

// A session owns one socket and one match. Use a new instance for the next match.
export class NexusSession {
  #strategy;
  planForHand(hand) { return this.#strategy?.(hand); }
  #username;
  #openSocket;
  #waitMs;
  #socket;
  #phase = 'new';
  #pending = new Map();
  #requestId = 0;
  #tables = [];
  #tableId;
  #createdTableId;
  #gameId;
  #initialized = false;
  #seatView;
  #prompt;
  #promptDelivered = false;
  #lastQuestionId = 0;
  #lastViewMessageId = 0;
  #answering = false;
  #attemptedCommands = new Set();
  #replayingPrompt;
  #blockerSelection;
  #gameOver = false;
  #result;
  #quitSent = false;
  #closing;
  #gameTrace;
  #observeTable;
  observeTable(callback) { this.#observeTable = callback; }

  constructor(username, { openSocket = (url) => new WebSocket(url), waitMs = 30_000, gameTrace } = {}) {
    if (!/^[a-zA-Z0-9_]{1,14}$/.test(username ?? '')) {
      throw new Error('Use até 14 caracteres alfanuméricos ou sublinhados para o nome do assento.');
    }
    this.#username = username;
    this.#openSocket = openSocket;
    this.#waitMs = waitMs;
    this.#gameTrace = gameTrace;
  }

  get tableId() { return this.#tableId; }
  get gameId() { return this.#gameId; }
  get gameEnded() { return this.#gameOver; }
  get connected() { return this.#socket?.readyState === WebSocket.OPEN; }
  get seatView() { return this.#seatView?.snapshot; }
  get priorityDeadline() { return this.#seatView?.priorityDeadline; }
  get pendingPrompt() {
    if (this.#phase === 'playing' && !this.#closing && !this.#quitSent &&
        !this.#answering && this.#socket.readyState === WebSocket.OPEN) return this.#currentPrompt();
  }

  async connect() {
    this.#require('new');
    this.#phase = 'connecting';
    this.#socket = this.#openSocket('ws://127.0.0.1:8787');
    this.#socket.addEventListener('message', this.#onMessage);
    this.#socket.addEventListener('close', this.#onClose);
    try {
      await this.#wait(() => this.#socket.readyState === WebSocket.OPEN, 'abertura do WebSocket');
      const data = await this.#command('connect', {
        host: 'localhost', port: 17171, username: this.#username,
      });
      if (data?.attached !== false) throw new Error('O nome informado já tem uma sessão na ponte.');
      this.#phase = 'lobby';
    } catch (error) {
      this.#socket.close();
      this.#phase = 'closed';
      throw error;
    }
  }

  async createPrivateDuel(name, password, { mulliganType, freeMulligans, spectatorsAllowed = false } = {}) {
    this.#require('lobby');
    if (!name || !password) throw new Error('A mesa privada precisa de nome e senha.');
    const table = await this.#command('createTable', {
      name, password, gameType: GAME_TYPE, deckType: DECK_TYPE,
      playerTypes: ['HUMAN', 'HUMAN'], winsNeeded: 1, rated: false, spectatorsAllowed,
      mulliganType, freeMulligans,
    });
    if (!table?.tableId) throw new Error('A ponte não identificou a mesa criada.');
    this.#createdTableId = table.tableId;
    return table.tableId;
  }

  async createPrivateMultiplayer(name, password, { mulliganType, freeMulligans, spectatorsAllowed = false, seats = 3 } = {}) {
    this.#require('lobby');
    if (!name || !password) throw new Error('A mesa privada precisa de nome e senha.');
    if (!Number.isInteger(seats) || seats < 3 || seats > 7) throw new Error('Quantidade inválida de assentos.');
    const table = await this.#command('createTable', {
      name, password, gameType: MULTIPLAYER_GAME_TYPE, deckType: DECK_TYPE,
      playerTypes: Array(seats).fill('HUMAN'), winsNeeded: 1, rated: false, spectatorsAllowed,
      mulliganType, freeMulligans,
    });
    if (!table?.tableId) throw new Error('A ponte não identificou a mesa criada.');
    this.#createdTableId = table.tableId;
    return table.tableId;
  }

  async findPrivateDuel(name) {
    this.#require('lobby');
    return this.#wait(() => {
      const tables = this.#tables.filter(table => table.tableName === name && isPrivateDuel(table));
      if (tables.length > 1) throw new Error('Há mais de uma mesa privada com esse nome.');
      const [table] = tables;
      if (table?.seats?.length === 2 &&
          table.seats.some(seat => seat.playerType === 'HUMAN' && seat.playerId &&
            seat.playerName === table.controllerName) &&
          table.seats.some(seat => seat.playerType === 'HUMAN' && !seat.playerId)) {
        return table.tableId;
      }
    }, 'mesa privada com anfitrião e vaga humana');
  }

  async findPrivateMultiplayer(name) {
    this.#require('lobby');
    return this.#wait(() => {
      const tables = this.#tables.filter(table => table.tableName === name && isPrivateMultiplayer(table));
      if (tables.length > 1) throw new Error('Há mais de uma mesa privada com esse nome.');
      const table = tables[0];
      // The bridge may combine multiple occupied names in controllerName; seats are authoritative.
      if (table?.seats?.length >= 3 && table.seats.some(seat => seat.playerType === 'HUMAN' && seat.playerId) &&
          table.seats.some(seat => seat.playerType === 'HUMAN' && !seat.playerId)) {
        return table.tableId;
      }
    }, 'mesa Commander privada com vaga humana');
  }

  async validateDeckFile(path, gameType = GAME_TYPE) {
    this.#require('lobby');
    const deck = typeof path === 'string' || path instanceof URL ? await readCommanderDeck(path) : structuredClone(path);
    await validateCommanderDeck(deck, (action, args) => this.#command(action, args), gameType);
    return deck;
  }

  async seat(tableId, password, deckSource, { gameType = GAME_TYPE } = {}) {
    this.#require('lobby');
    if (!tableId || !password || !deckSource) throw new Error('Informe a mesa privada, a senha e o baralho.');
    this.#phase = 'seating';
    try {
      const deck = typeof deckSource === 'string' || deckSource instanceof URL
        ? await readCommanderDeck(deckSource) : structuredClone(deckSource);
      await validateCommanderDeck(deck, (action, args) => this.#command(action, args), gameType);
      this.#strategy = await analyzeDeck(deck).catch(() => {
        console.warn('Base Oracle indisponível. Usando apenas o guia geral.');
      });
      this.#require('seating');
      this.#tableId = tableId;
      await this.#command('joinTable', {
        tableId, password, deck, playerName: this.#username, playerType: 'HUMAN',
        gameType, deckType: DECK_TYPE,
      });
      this.#phase = 'seated';
    } catch (error) {
      if (!this.#closing) {
        this.#phase = 'lobby';
        this.#tableId = undefined;
      }
      throw error;
    }
  }

  async waitForReady() {
    this.#require('seated');
    await this.#wait(() => this.#tables.some(table =>
      table.tableId === this.#tableId && (isPrivateDuel(table) && table.seats?.length === 2 ||
        isPrivateMultiplayer(table) && table.seats?.length >= 3) &&
      table.seats.every(seat => seat.playerId && seat.playerType === 'HUMAN') &&
      table.seats.some(seat => seat.playerName === this.#username)),
    'todos os assentos humanos ocupados');
  }

  async start() {
    await this.waitForReady();
    if (this.#createdTableId !== this.#tableId) throw new Error('O anfitrião controla o início da partida.');
    await this.#command('startMatch', { tableId: this.#tableId });
  }

  async joinGame() {
    this.#require('seated');
    this.#phase = 'joining';
    try {
      const gameId = await this.#wait(() => this.#gameId, 'início da partida');
      await this.#command('joinGame', { gameId });
      this.#phase = 'playing';
      return gameId;
    } catch (error) {
      this.#phase = 'seated';
      throw error;
    }
  }

  async waitForInitialView() {
    this.#require('playing');
    return this.#wait(() => this.#initialized && this.seatView, 'preparação do assento na partida');
  }

  async waitForPrompt(matches = () => true) {
    this.#require('playing');
    return this.#wait(() => {
      if (this.#gameOver) {
        throw Object.assign(new Error('A partida terminou antes da escolha.'), { code: 'GAME_ENDED' });
      }
      if (this.#answering || this.#promptDelivered) return;
      const prompt = this.#currentPrompt();
      if (prompt && matches(prompt)) {
        this.#promptDelivered = true;
        return prompt;
      }
    }, 'escolha do jogador');
  }

  #currentPrompt() {
    if (!this.#prompt || this.#prompt.revision !== this.#seatView?.revision) return;
    // Temporary reveals are available only in the current seat view.
    const { revealed, ...view } = this.seatView;
    const { canPlayObjects, ...prompt } = structuredClone(this.#prompt);
    prompt.data.gameView = view;
    if (canPlayObjects) view.canPlayObjects = canPlayObjects;
    const selection = this.#blockerSelection;
    if (selection?.revision === view.revision && prompt.method === 'GAME_SELECT' &&
        prompt.data.message === 'Select blockers' && Array.isArray(prompt.data.options?.possibleBlockers)) {
      prompt.data.options.possibleBlockers = prompt.data.options.possibleBlockers.filter(id =>
        !selection.unavailable.has(id));
    }
    return prompt;
  }

  async answerDecision(response) {
    return this.#answer(response, decisionFromPrompt);
  }

  async answerManual(response) {
    return this.#answer(response, manualDecisionFromPrompt);
  }

  async #answer(response, contract) {
    this.#require('playing');
    if (this.#answering) throw new Error('Já há uma resposta em andamento neste assento.');
    const prompt = this.#currentPrompt();
    if (!prompt || this.#quitSent || this.#gameOver) throw new Error('Não há uma pergunta atual neste assento.');
    const decision = contract(prompt);
    if (decision.method === 'GAME_SELECT' && !decision.combat && prompt.data.gameView.priorityPlayerId &&
        prompt.data.gameView.priorityPlayerId !== decision.key.seatId) {
      throw new Error('A prioridade está com outro assento.');
    }
    const { action, args } = decisionCommand(decision, response);
    const commandKey = JSON.stringify([action, args.value]);
    if (this.#attemptedCommands.has(commandKey)) {
      throw Object.assign(new Error('Essa resposta já foi enviada para a pergunta.'), { code: 'DUPLICATE_ANSWER' });
    }
    this.#attemptedCommands.add(commandKey);
    const answered = this.#prompt;
    this.#prompt = undefined;
    this.#answering = true;
    try {
      await this.#command(action, args);
      this.#recordBlockerAnswer(decision, action, args.value);
      return { accepted: true };
    } catch (error) {
      if (!(error instanceof BridgeRejection)) throw error;
      const current = await this.#recoverPrompt(answered);
      return { accepted: false, code: error.code, decision: current ? contract(current) : null };
    } finally {
      this.#answering = false;
    }
  }

  #recordBlockerAnswer(decision, action, value) {
    const { revision } = decision.key;
    if (this.#gameOver || revision !== this.#seatView?.revision) return;
    if (decision.combat === 'blockers' && action === 'sendPlayerUUID') {
      this.#blockerSelection ??= { revision, unavailable: new Set() };
      this.#blockerSelection.pending = value;
    } else if (this.#blockerSelection) {
      const selection = this.#blockerSelection;
      // Keep the exclusion only for this view and only after the bridge accepts the cancellation.
      if (decision.noBlockTargets && action === 'sendPlayerBoolean' && value === false && selection.pending) {
        selection.unavailable.add(selection.pending);
      }
      selection.pending = undefined;
    }
  }

  async #recoverPrompt(answered) {
    const current = this.#currentPrompt();
    if (current || this.#gameOver || this.#quitSent || this.#closing) return current;
    this.#replayingPrompt = answered;
    try {
      // On the existing seat, joinGame replays the bridge's cached state and pending callback.
      await this.#command('joinGame', { gameId: this.#gameId });
      await this.#wait(() => this.#gameOver || this.#closing || this.#currentPrompt(),
        'atualização da pergunta recusada');
      return this.#currentPrompt();
    } catch {
      return undefined;
    } finally {
      this.#replayingPrompt = undefined;
    }
  }

  async concede() {
    this.#require('playing');
    await this.#quit();
  }

  async waitForResult() {
    this.#require('playing');
    return this.#wait(() => this.#result, 'resultado do servidor');
  }

  close() {
    this.#closing ??= this.#close();
    return this.#closing;
  }

  async #close() {
    try {
      if (this.#phase === 'new' || this.#phase === 'closed' || this.#phase === 'connecting' ||
          this.#socket?.readyState !== WebSocket.OPEN) return;
      try {
        if (this.#gameId && !this.#result) await this.#quit();
        else if (!this.#gameId && this.#createdTableId) {
          await this.#command('removeTable', { tableId: this.#createdTableId }, 5_000);
        } else if (!this.#gameId && this.#tableId) {
          await this.#command('leaveTable', { tableId: this.#tableId }, 5_000);
        }
      } finally {
        await this.#command('disconnect', {}, 5_000);
      }
    } finally {
      this.#phase = 'closed';
      this.#socket?.close();
      this.#tables = [];
      this.#tableId = undefined;
      this.#createdTableId = undefined;
      this.#gameId = undefined;
      this.#seatView = undefined;
      this.#initialized = false;
      this.#prompt = undefined;
      this.#blockerSelection = undefined;
      this.#result = undefined;
    }
  }

  async #quit() {
    if (this.#quitSent) return;
    this.#quitSent = true;
    try {
      await this.#command('quitMatch', { gameId: this.#gameId }, 5_000);
    } catch (error) {
      this.#quitSent = false;
      throw error;
    }
  }

  #require(phase) {
    if (this.#phase !== phase || this.#closing) throw new Error('Operação fora da etapa da sessão.');
  }

  async #wait(read, stage) {
    const deadline = Date.now() + this.#waitMs;
    while (Date.now() < deadline) {
      if (this.#phase === 'closed' || this.#socket.readyState >= WebSocket.CLOSING) {
        throw Object.assign(new Error(`A ponte fechou durante ${stage}.`), { code: 'bridge_closed' });
      }
      const value = read();
      if (value) return value;
      await delay(50);
    }
    throw Object.assign(new Error(`Tempo limite em ${stage}.`), { code: 'WAIT_TIMEOUT' });
  }

  #command(action, args, timeout = this.#waitMs) {
    return new Promise((resolve, reject) => {
      const requestId = String(++this.#requestId);
      const finish = (error, data) => {
        clearTimeout(timer);
        this.#pending.delete(requestId);
        if (error) reject(error);
        else resolve(data);
      };
      const timer = setTimeout(() => finish(Object.assign(new Error(`Tempo limite em ${action}.`), { code: 'command_timeout' })), timeout);
      const gameCommand = Boolean(this.#gameTrace && this.#gameId && args?.gameId === this.#gameId);
      this.#pending.set(requestId, { action, finish, gameCommand });
      try {
        this.#socket.send(JSON.stringify({ action, requestId, args }));
        if (gameCommand) {
          this.#gameTrace?.({ type: 'bridge_command', action, requestId, args });
        }
      } catch {
        finish(Object.assign(new Error(`Falha ao enviar ${action}.`), { code: 'bridge_send_failed' }));
      }
    });
  }

  #onClose = () => {
    for (const { action, finish } of this.#pending.values()) {
      finish(Object.assign(new Error(`A ponte fechou durante ${action}.`), { code: 'bridge_closed' }));
    }
  };

  #onMessage = ({ data }) => {
    let message;
    try {
      message = JSON.parse(data);
    } catch {
      return;
    }
    if (message?.type === 'result') {
      const pending = this.#pending.get(message.requestId);
      if (!pending || pending.action !== message.action) return;
      if (pending.gameCommand) this.#gameTrace?.({ type: 'bridge_result', result: message });
      const code = /^[A-Z_]{1,40}$/.test(message.errorCode) ? message.errorCode : 'FAILED';
      const error = message.ok === true ? null : message.ok === false
        ? new BridgeRejection(message.action, code) : new Error(`Resultado inválido para ${message.action}.`);
      pending.finish(error, message.data);
    } else if (message?.type === 'lobby' && Array.isArray(message.tables)) {
      this.#tables = message.tables;
    } else if (message?.type === 'event') {
      this.#onGameEvent(message);
    }
  };

  #onGameEvent(message) {
    const { method, objectId, data } = message;
    if (!this.#tableId) return;
    if (method === 'START_GAME') this.#gameId ??= objectId ?? data?.gameId;
    if (!this.#gameId || objectId !== this.#gameId) return;
    this.#gameTrace?.({ type: 'bridge_event', event: message });
    if (method === 'END_GAME_INFO' && typeof data?.won === 'boolean') {
      this.#seatView = undefined;
      this.#result ??= { won: data.won, wins: data.wins, losses: data.loses };
      this.#initialized = false;
      this.#prompt = undefined;
      this.#blockerSelection = undefined;
      this.#gameOver = true;
      return;
    }
    if (method === 'GAME_OVER') {
      this.#gameOver = true;
      this.#prompt = undefined;
      this.#blockerSelection = undefined;
    }
    if (this.#gameOver) return;
    const isPrompt = PROMPTS.has(method);
    if (isPrompt && (!Number.isSafeInteger(message.messageId) || message.messageId <= this.#lastQuestionId)) {
      this.#confirmReplayedPrompt(message);
      return;
    }
    // The same-socket cache sends unsequenced frames. An older cached view must never replace a live view.
    if (!Number.isSafeInteger(message.seq) && this.#seatView?.revision &&
        !(isPrompt && this.#replayingPrompt && message.messageId > this.#lastViewMessageId)) return;
    this.#seatView ??= new SeatView(this.#gameId, this.#username);
    const previousRevision = this.#seatView.revision;
    if (!this.#seatView.update(message)) return;
    if (this.#observeTable && previousRevision !== this.#seatView.revision) this.#observeTable(this.seatView);
    if (Number.isSafeInteger(message.messageId)) {
      this.#lastViewMessageId = Math.max(this.#lastViewMessageId, message.messageId);
    }
    const revision = this.#seatView.revision;
    if (this.#prompt?.revision !== revision) this.#prompt = undefined;
    if (this.#blockerSelection?.revision !== revision) this.#blockerSelection = undefined;
    if (method === 'GAME_INIT') this.#initialized = true;
    if (isPrompt) {
      this.#lastQuestionId = message.messageId;
      this.#attemptedCommands.clear();
      this.#prompt = seatPrompt(message, this.seatView);
      this.#promptDelivered = false;
    }
  }

  #confirmReplayedPrompt(message) {
    const replayed = this.#replayingPrompt;
    if (!replayed || this.#prompt || message.messageId !== this.#lastQuestionId ||
        message.messageId !== replayed.messageId || replayed.revision !== this.#seatView?.revision) return;
    const view = this.seatView;
    if (!this.#seatView.update(message, { confirmOnly: true })) return;
    const { seq: replaySeq, ...replay } = seatPrompt(message, view);
    const { seq: originalSeq, ...original } = replayed;
    if (!isDeepStrictEqual(replay, original)) return;
    this.#prompt = replayed;
    this.#promptDelivered = false;
  }
}
