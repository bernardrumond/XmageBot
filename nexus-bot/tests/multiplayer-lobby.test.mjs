import assert from 'node:assert/strict';
import test from 'node:test';
import { NexusSession } from '../src/main/js/nexus-session.mjs';

class FakeSocket extends EventTarget {
  readyState = WebSocket.OPEN;
  send(data) {
    const request = JSON.parse(data);
    queueMicrotask(() => {
      this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'result',
        action: request.action, requestId: request.requestId, ok: true,
        data: request.action === 'connect' ? { attached: false } : {} }) }));
      if (request.action === 'connect') this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({
        type: 'lobby', tables: [{ tableId: 'table', tableName: 'Mesa', passworded: true,
          gameType: 'Commander Free For All', deckType: 'Commander', controllerName: 'Humano, Luna1',
          seats: [{ playerType: 'HUMAN', playerId: 'host', playerName: 'Humano' },
            { playerType: 'HUMAN', playerId: 'bot', playerName: 'Luna1' },
            { playerType: 'HUMAN', playerId: null, playerName: '' }] }],
      }) }));
    });
  }
  close() { this.readyState = WebSocket.CLOSED; this.dispatchEvent(new Event('close')); }
}

test('localiza a mesa quando controllerName contém o anfitrião e o primeiro bot', async () => {
  const socket = new FakeSocket();
  const session = new NexusSession('Luna2', { openSocket: () => socket, waitMs: 500 });
  try {
    await session.connect();
    assert.equal(await session.findPrivateMultiplayer('Mesa'), 'table');
  } finally { await session.close(); }
});
