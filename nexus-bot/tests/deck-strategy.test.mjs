import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeDeck } from '../src/main/js/deck-strategy.mjs';
import { readCommanderDeck } from '../src/main/js/commander-deck.mjs';

test('planos separados por deck e limitados', async () => {
  for (const [file, piece] of [['adeline-humanos', /Anointed Procession/], ['ezuri-elfos', /Priest of Titania/], ['mono-verde-simples', /combat/]]) {
    const plan = await analyzeDeck(await readCommanderDeck(new URL('../decks/' + file + '.txt', import.meta.url)));
    assert.match(plan(), piece);
    assert.ok(plan().length <= 210);
  }
});

test('reserva depende da mão visível e combo exige ambas as peças', async () => {
  const cards = ['Counterspell', "Thassa's Oracle"].map(cardName => ({ cardName }));
  const plan = await analyzeDeck({ commanders: [], cards });
  assert.match(plan([{ name: 'Counterspell' }]), /Counterspell\{U\}\{U\}/);
  assert.doesNotMatch(plan([{ name: 'Counterspell', hideInfo: true }]), /Counterspell/);
  assert.doesNotMatch(plan([]), /Counterspell|Consultation/);
  cards.push({ cardName: 'Demonic Consultation' });
  assert.match((await analyzeDeck({ commanders: [], cards }))(), /Consultation/);
});
