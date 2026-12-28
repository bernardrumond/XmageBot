import { randomUUID } from 'node:crypto';
import { NexusSession } from './nexus-session.mjs';

try {
  const [, , path, ...extra] = process.argv;
  if (!path || extra.length) {
    throw new Error('Uso: node validar-deck.mjs <arquivo UTF-8>');
  }
  const session = new NexusSession(`Deck${randomUUID().slice(0, 8)}`);
  try {
    await session.connect();
    const deck = await session.validateDeckFile(path);
    const names = deck.commanders.map(card => card.cardName).join(' e ');
    console.log(`Baralho válido para Commander. 100 cartas, sob o comando de ${names}.`);
  } finally {
    await session.close();
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
