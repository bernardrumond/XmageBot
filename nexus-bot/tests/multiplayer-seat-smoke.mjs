// Creates a temporary private table, seats three local test identities, then removes it.
import { randomBytes } from 'node:crypto';
import { NexusSession } from '../src/main/js/nexus-session.mjs';
import { MULTIPLAYER_GAME_TYPE } from '../src/main/js/commander-deck.mjs';

const suffix = randomBytes(4).toString('hex');
const tableName = `Teste local ${suffix}`, password = randomBytes(16).toString('hex');
const sessions = ['H', 'A', 'B'].map(prefix => new NexusSession(`${prefix}${suffix}`, { waitMs: 20000 }));
const decks = ['ezuri-elfos.txt', 'adeline-humanos.txt', 'mono-verde-simples.txt']
  .map(name => new URL(`../decks/${name}`, import.meta.url));
try {
  await Promise.all(sessions.map(session => session.connect()));
  const table = await sessions[0].createPrivateMultiplayer(tableName, password, { mulliganType: 'LONDON', freeMulligans: 0 });
  await sessions[0].seat(table, password, decks[0], { gameType: MULTIPLAYER_GAME_TYPE });
  for (let i = 1; i < 3; i++) {
    const found = await sessions[i].findPrivateMultiplayer(tableName);
    if (found !== table) throw new Error('Mesa divergente.');
    await sessions[i].seat(found, password, decks[i], { gameType: MULTIPLAYER_GAME_TYPE });
  }
  console.log('Mesa Commander Free For All: três assentos independentes ocupados com decks validados.');
} finally {
  const done = await Promise.allSettled([sessions[1].close(), sessions[2].close()]);
  done.push(await sessions[0].close().then(() => ({ status: 'fulfilled' }), () => ({ status: 'rejected' })));
  if (done.some(result => result.status === 'rejected')) {
    console.error('Não foi possível confirmar a limpeza completa da mesa temporária.');
    process.exitCode = 1;
  }
}
