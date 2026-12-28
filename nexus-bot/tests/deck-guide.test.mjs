import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { deckSnapshot, teach, preparedDeck, renderGuide, pilotNotes } from '../src/main/js/deck-guide.mjs';

test('estudo com SSE simulado, amostras, guia persistido e proteção contra troca de lista', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'nexus-study-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'deck.txt');
  const list = '1 Ezuri, Renegade Leader\n1 Llanowar Elves\n98 Forest\n';
  await writeFile(file, list);
  const snapshot = await deckSnapshot(file);
  await assert.rejects(preparedDeck(file, dir));
  let invalid = false;
  const access = {
    checkUsage() {}, getToken: () => 'fixture',
    fetch(url, req) {
      if (req.method === 'GET') return Response.json({ models: [{ visibility: 'list', slug: 'teacher', supported_reasoning_levels: [{effort:'high'}] }] });
      const body = JSON.parse(req.body);
      const { cartas, amostras } = JSON.parse(body.input[0].content[0].text);
      assert.equal(body.model, 'teacher');
      assert.equal(body.reasoning.effort, 'high');
      assert.equal(body.store, false);
      assert.equal(cartas.length, 3);
      assert.equal(amostras.length, 3);
      for (const { mao, compras } of amostras) {
        assert.equal(mao.length, 7);
        assert.equal(compras.length, 3);
        assert.ok(!mao.includes('Ezuri, Renegade Leader'));
        assert.ok([...mao, ...compras].filter(n => n === 'Llanowar Elves').length <= 1);
      }
      const guide = Object.fromEntries(body.text.format.schema.required.map(k => [k, 'texto ' + k]));
      guide.papeis = Object.fromEntries(cartas.map(c => [c.id, 'usar ' + c.cardName]));
      guide.linhas = cartas.map(c => ({ pecas: [c.cardName], preparo: 'mana', execucao: 'jogar',
        resultado: 'campo', interrupcao: 'passar' }));
      guide.testes = ['manter', 'trocar', 'manter'];
      if (invalid) delete guide.papeis.c1;
      const event = { type: 'response.completed', response: { status: 'completed', output: [
        { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: JSON.stringify(guide) }] },
      ] } };
      return new Response('data: ' + JSON.stringify(event) + '\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
    },
  };
  const run = () => teach(snapshot, 'teacher', access, () => {}, dir,
    rows => ({ version: 'test', faces: rows.map(c => [{ name: c.cardName }]) }), 'high');
  const saved = await run();
  assert.equal(saved.reasoningEffort, 'high');
  invalid = true;
  await assert.rejects(run(), /Falta a função de Ezuri.*Rascunho salvo/);
  const drafts = (await readdir(dir)).filter(f => f.endsWith('.draft.json'));
  assert.equal(drafts.length, 1);
  const draft = JSON.parse(await readFile(join(dir, drafts[0]), 'utf8'));
  assert.equal(draft.record.guide.papeis.c1, undefined);
  assert.equal(draft.record.id, snapshot.id);
  await writeFile(file, '1 Ezuri, Renegade Leader\n98 Forest\n1 Llanowar Elves\n');
  const study = await preparedDeck(file, dir);
  assert.deepEqual(study.record, saved);
  assert.match(renderGuide(study), /Cenário teórico 3/);
  const notes = pilotNotes(study, { question: { message: 'Mulligan?' },
    state: { myHand: [{ name: 'Forest' }], players: [], stack: [] } });
  assert.equal(notes.fase, 'texto abertura');
  assert.deepEqual(notes.cartas, [['Forest', 'usar Forest']]);
  assert.deepEqual(notes.linhas[0][0], ['Forest']);
  await writeFile(file, list.replace('Llanowar Elves', 'Elvish Mystic'));
  await assert.rejects(preparedDeck(file, dir));
  await writeFile(file, list);
  const guidePath = join(dir, snapshot.id + '.json');
  await writeFile(guidePath, (await readFile(guidePath, 'utf8')).replace('texto piloto', 'texto adulterado'));
  await assert.rejects(preparedDeck(file, dir), /incompatível/);
});

test('Adeline aceita fluxo de estudo acima de 1 MiB e salva apenas o guia concluído', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'adeline-study-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = new URL('../decks/adeline-humanos.txt', import.meta.url);
  const snapshot = await deckSnapshot(file);
  let posts = 0;
  const access = {
    checkUsage() {}, getToken: () => 'fixture',
    fetch(url, req) {
      if (req.method === 'GET') return Response.json({ models: [{ visibility: 'list', slug: 'gpt-6.2-sol' }] });
      posts++;
      const body = JSON.parse(req.body);
      const { cartas } = JSON.parse(body.input[0].content[0].text);
      const guide = Object.fromEntries(body.text.format.schema.required.map(k => [k, 'texto ' + k]));
      guide.papeis = Object.fromEntries(cartas.map(c => [c.id, ('função de ' + c.cardName + ' ').repeat(12)]));
      guide.linhas = cartas.slice(0, 3).map(c => ({ pecas: [c.cardName], preparo: 'mana',
        execucao: 'jogar', resultado: 'campo', interrupcao: 'passar' }));
      guide.testes = ['manter', 'trocar', 'manter'];
      guide.piloto = 'Preserve as peças. '.repeat(100);
      guide.plano = 'Plano detalhado. '.repeat(400);
      const text = JSON.stringify(guide);
      const frame = event => 'data: ' + JSON.stringify(event) + '\r\n\r\n';
      const chunks = text.match(/[\s\S]{1,2}/gu).map((delta, sequence_number) =>
        frame({ type: 'response.output_text.delta', item_id: 'msg_mock', content_index: 0, output_index: 0, sequence_number, delta }));
      chunks.push(frame({ type: 'response.completed', response: { status: 'completed', output: [
        { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] },
      ] } }));
      const bytes = Buffer.from(chunks.join(''));
      assert.ok(bytes.length > 1024 * 1024);
      return new Response(new ReadableStream({ start(controller) {
        for (let i = 0; i < bytes.length; i += 4093) controller.enqueue(bytes.subarray(i, i + 4093));
        controller.close();
      } }), { headers: { 'Content-Type': 'text/event-stream' } });
    },
  };
  await teach(snapshot, 'gpt-6.2-sol', access, () => {}, dir,
    rows => ({ version: 'test', faces: rows.map(c => [{ name: c.cardName }]) }));
  assert.equal(posts, 1);
  const result = await preparedDeck(file, dir);
  assert.match(renderGuide(result), /função de Adeline/);
  assert.equal(result.record.guide.piloto, 'Preserve as peças. '.repeat(100));
  assert.equal(result.record.guide.plano, 'Plano detalhado. '.repeat(400));
});


test('consulta por situação, sem linhas irrelevantes ou cartas ocultas, limitada a 1500 caracteres', () => {
  const rows = ['Forest','Ezuri','Priest'].map((cardName,id)=>({cardName,id}));
  const guide = { piloto:'base', mana:'mana', turno:'turno', batalha:'batalha', resposta:'pilha',
    papeis:['a','b','c'].map(x=>x.repeat(400)),
    linhas:[{pecas:['Priest'],preparo:'a',execucao:'b',resultado:'c'}] };
  const study = {rows,record:{guide}};
  const context = {question:{message:'Pay {1}'},state:{myHand:[{name:'Forest'},{name:'Priest',faceDown:true}],
    players:[{playerId:'op',battlefield:[{name:'Priest'}]}],stack:[]}};
  const a = pilotNotes(study,context);
  assert.equal(a.fase,'mana');
  assert.deepEqual(a.linhas,[]);
  assert.deepEqual(a.cartas.map(c=>c[0]),['Forest']);
  context.question.message='Select attackers';
  assert.equal(pilotNotes(study,context).fase,'batalha');
  context.state.stack=[{name:'Ezuri'}];
  const b=pilotNotes(study,context);
  assert.equal(b.fase,'pilha');
  assert.ok(JSON.stringify(b).length<=1500);
});
