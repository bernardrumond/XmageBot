import { NexusSession } from '../src/main/js/nexus-session.mjs';

export const initial = { myPlayerId: 'a', players: [{ playerId: 'a', name: 'Alice' }, { playerId: 'b', name: 'Bob' }] };
const deck = { cards: [{ amount: 99, cardName: 'Forest' }], commanders: [{ amount: 1, cardName: 'Commander' }] };

class LocalSocket extends EventTarget {
  readyState = WebSocket.OPEN;
  sent = [];
  answerResult;
  replay;

  get answers() { return this.sent.filter(({ action }) => action.startsWith('sendPlayer')); }

  receive(packet) {
    this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(packet) }));
  }

  event(method, messageId, data, seq = messageId) {
    const packet = { type: 'event', method, seq, messageId, objectId: 'game', data };
    this.receive(packet);
    return packet;
  }

  result({ action, requestId }, ok, data) {
    this.receive({ type: 'result', action, requestId, ok, data });
  }

  send(encoded) {
    const request = JSON.parse(encoded);
    this.sent.push(request);
    const { action } = request;
    const data = {
      connect: { attached: false }, validateDeck: { ready: true, missing: [], mismatches: [] },
      validateDeckFormat: { ready: true, supported: true, valid: true, errors: [] },
    };
    queueMicrotask(() => {
      if (action.startsWith('sendPlayer') && this.answerResult) return this.answerResult(request);
      this.result(request, true, data[action]);
      if (action === 'joinGame' && this.replay) this.replay();
    });
  }

  close() {
    this.readyState = WebSocket.CLOSED;
    this.dispatchEvent(new Event('close'));
  }
}

export async function playing(t, initialView = initial, username = 'Alice') {
  const socket = new LocalSocket();
  const session = new NexusSession(username, { openSocket: () => socket, waitMs: 250 });
  t.after(() => session.close());
  await session.connect();
  await session.seat('table', 'synthetic-room', deck);
  socket.event('START_GAME', 1);
  await session.joinGame();
  socket.event('GAME_INIT', 2, initialView);
  return { socket, session };
}
