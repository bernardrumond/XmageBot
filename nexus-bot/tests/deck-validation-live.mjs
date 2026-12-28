import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NexusSession } from '../src/main/js/nexus-session.mjs';

const simple = new URL('../decks/mono-verde-simples.txt', import.meta.url);
const complex = new URL('../../decks/jodah-caos.txt', import.meta.url);
const list = await readFile(complex, 'utf8');
const suffix = randomBytes(3).toString('hex');
const tableName = `T09 ${suffix}`;
const password = randomBytes(12).toString('hex');
const host = new NexusSession(`T09A${suffix}`);
const bot = new NexusSession(`T09B${suffix}`);
const directory = await mkdtemp(join(tmpdir(), 'nexus-t09-'));
const testDeck = join(directory, 'prova.txt');

try {
  await writeFile(testDeck, '');
  await Promise.all([host.connect(), bot.connect()]);
  const tableId = await host.createPrivateDuel(tableName, password);
  await host.seat(tableId, password, simple);
  assert.equal(await bot.findPrivateDuel(tableName), tableId);
  console.log('Lista simples compatível e aceita no assento do anfitrião.');

  const invalidCases = [
    ['carta ausente', list.replace('Boseiju, Who Endures', 'Fantasma Sintetico T09'), /Carta incompatível: Fantasma Sintetico T09/],
    ['edição incompatível', list.replace('Boseiju, Who Endures', 'Boseiju, Who Endures (ZZT09) 001'), /Boseiju, Who Endures \(ZZT09 001\)/],
    ['quantidade de cartas', list.replace(/^1 Boseiju, Who Endures\r?\n/m, ''), /A lista tem 99/],
    ['comandante incompatível', list.replace('Jodah, Archmage Eternal', 'Grizzly Bears'), /Comandante inválido: Grizzly Bears/],
  ];
  for (const [label, text, expected] of invalidCases) {
    assert.notEqual(text, list);
    await writeFile(testDeck, text, 'utf8');
    await assert.rejects(bot.seat(tableId, password, testDeck), expected);
    assert.equal(bot.tableId, undefined);
    assert.equal(bot.gameId, undefined);
    assert.equal(await bot.findPrivateDuel(tableName), tableId);
    console.log(`Bloqueado antes de ocupar a vaga: ${label}.`);
  }

  await writeFile(testDeck, list.replace('Jodah, Archmage Eternal', 'Jodah, Archmage Eternal (DOM) 198'), 'utf8');
  await bot.seat(tableId, password, testDeck);
  await host.waitForReady();
  await host.start();
  const [hostGame, botGame] = await Promise.all([host.joinGame(), bot.joinGame()]);
  assert.equal(hostGame, botGame);
  await bot.waitForInitialView();
  console.log('A lista complexa com edição explícita DOM 198 ocupou a vaga e a partida iniciou.');
  await bot.concede();
  assert.equal((await host.waitForResult()).won, true);
} finally {
  const sessions = await Promise.allSettled([bot.close(), host.close()]);
  await unlink(testDeck);
  await rmdir(directory);
  for (const session of sessions) {
    if (session.status === 'rejected') throw session.reason;
  }
}
