import { createHash, randomInt, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { basename, join } from 'node:path';
import { GuideError, readLearning, learnedGuide, formatLearning } from './match-learning.mjs';
export { GuideError };
import { readCommanderDeck } from './commander-deck.mjs';
import { studyWithPlan } from './chatgpt-plan-decision-client.mjs';
import { nexusCards } from './nexus-cards.mjs';
import { englishUI, uiText } from './ui-language.mjs';

const folder = fileURLToPath(new URL('../../../guides/', import.meta.url));
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const quick = ['abertura', 'mana', 'turno', 'resposta', 'batalha', 'retomada', 'revisao'];
const headings = ['Mão inicial', 'Pagamento de mana', 'Objetivo do turno', 'Pilha e respostas', 'Ataque e defesa', 'Reconstrução', 'Revisão da partida'];

export async function trainingPrompt() {
  const [manual, rules] = await Promise.all([
    readFile(new URL('./ensinar-deck.md', import.meta.url), 'utf8'),
    readFile(new URL('../../../../rules/comprehensive_rules_full.txt', import.meta.url), 'utf8'),
  ]);
  const refs = ['101.1.', '101.2.', '103.5.', '103.5c', '106.4.', '113.7a', '117.1a', '117.3b',
    '302.6.', '508.1.', '509.1.', '510.1.', '601.2f', '601.2g', '601.2h', '602.2b', '605.1a', '605.3b', '903.8.', '903.10a'];
  const lines = rules.split(/\r?\n/);
  const excerpts = refs.map(ref => lines.find(line => line.startsWith(ref + ' ')));
  if (excerpts.some(line => !line)) throw new GuideError('Faltam regras de referência no arquivo local de Magic.');
  const languageManual = englishUI
    ? manual.replace('Escreva em português para outro modelo que recebe uma pergunta por vez.',
      'Write all prose values in English for another model that receives one question at a time. Keep the schema keys and exact card names as provided.')
    : manual;
  return [languageManual, 'Comprehensive Rules — trechos de referência', ...excerpts].join('\n');
}

const sections = ['plano', 'prioridades', 'mulligan', 'desenvolvimento', 'combate', 'interacao', 'recuperacao', 'piloto'];
const string = { type: 'string' };
const fields = keys => Object.fromEntries(keys.map(k => [k, string]));
const object = properties => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
const array = items => ({ type: 'array', items });
const steps = ['preparo', 'execucao', 'resultado', 'interrupcao'];
const schemaFor = rows => object({
  ...fields(sections), ...fields(quick), papeis: object(fields(rows.map(r => r.id))),
  linhas: array(object({ pecas: array({ type: 'string', enum: [...new Set(rows.map(r => r.cardName))] }),
    ...fields(steps) })), testes: array(string),
});

export async function deckSnapshot(path) {
  const deck = await readCommanderDeck(path);
  const rows = [];
  for (const group of ['commanders', 'cards']) {
    const sorted = [...deck[group]].sort((a,b) => JSON.stringify(a).localeCompare(JSON.stringify(b), 'en'));
    for (const card of sorted) rows.push({ ...card, group, id: 'c' + (rows.length + 1) });
  }
  if (rows.reduce((n,c) => n + c.amount, 0) !== 100) throw new Error('São necessárias 100 cartas.');
  return { deck, rows, id: hash(rows), filename: basename(path instanceof URL ? fileURLToPath(path) : path) };
}

function sample(deck) {
  const pool = deck.cards.flatMap(c => Array(c.amount).fill(c.cardName));
  const draw = () => pool.splice(randomInt(pool.length), 1)[0];
  return { mao: Array.from({ length: 7 }, draw), compras: Array.from({ length: 3 }, draw) };
}

function check(guide, rows, format) {
  const valid = s => typeof s === 'string' && s.trim().length > 0;
  const fail = detail => { throw new GuideError('Guia incompleto. ' + detail); };
  for (const key of format === 2 ? [...sections, ...quick] : sections) if (!valid(guide?.[key])) fail('Seção ausente ou vazia — ' + key);
  for (const row of rows) if (!valid(guide.papeis?.[row.id])) fail('Falta a função de ' + row.cardName + '.');
  if (!Array.isArray(guide.testes) || guide.testes.length !== 3 || !guide.testes.every(valid))
    fail('São necessárias três análises de mãos. Recebidas — ' + (guide.testes?.length ?? 0) + '.');
  if (!Array.isArray(guide.linhas) || guide.linhas.length < 3) fail('São necessárias pelo menos três jogadas.');
  const names = new Set(rows.map(r => r.cardName));
  for (const [i,line] of guide.linhas.entries()) {
    if (!Array.isArray(line?.pecas) || !line.pecas.length || !line.pecas.every(n => names.has(n)))
      fail('Jogada ' + (i+1) + ' sem peças ou com carta fora da lista.');
    for (const key of steps) if (!valid(line[key])) fail('Jogada ' + (i+1) + ' sem ' + key + '.');
  }
}

export async function teach(snapshot, model, access, progress, directory = folder, catalog = nexusCards, reasoningEffort,
  study = options => studyWithPlan(access, options)) {
  const { rows, deck, id } = snapshot;
  progress('Lendo as regras no catálogo instalado do Nexus…');
  try { await mkdir(directory, { recursive: true }); }
  catch { throw new GuideError('Não foi possível criar a pasta de guias.'); }
  const instructions = await trainingPrompt();
  const { version, faces } = await catalog(rows);
  const missing = rows.filter((r,i) => !faces[i]?.length);
  if (missing.length) throw new Error('Sem regras no Nexus para ' + missing.map(r => r.cardName).join(', '));
  const amostras = Array.from({ length: 3 }, () => sample(deck));
  progress('Estudando cartas, combinações e três mãos de abertura…');
  const guide = await study({ model, reasoningEffort, instructions, schema: schemaFor(rows),
    data: { cartas: rows.map((row,i) => ({ ...row, faces: faces[i] })), amostras } });
  progress('Conferindo as cartas, jogadas e mãos do guia…');
  const record = { format: 2, id, model, reasoningEffort: reasoningEffort === null ? null : reasoningEffort ?? 'medium', version, date: new Date().toISOString(), amostras, guide };
  const draft = join(directory, id + '.' + randomUUID() + '.draft.json');
  try {
    await writeFile(draft, JSON.stringify({ record, checksum: hash(record) }, null, 2), { flag: 'wx' });
  } catch { throw new GuideError('Não foi possível gravar o estudo em nexus-bot/guides.'); }
  try {
    check(guide, rows, record.format);
    await rename(draft, join(directory, id + '.json'));
  } catch (error) {
    const detail = error instanceof GuideError ? error.message : 'Falha ao salvar o guia definitivo.';
    throw new GuideError(detail + ' Rascunho salvo em nexus-bot/guides. O guia anterior foi preservado.');
  }
  return record;
}

export async function preparedDeck(path, directory = folder) {
  const { deck, rows, id } = await deckSnapshot(path);
  const { record, checksum } = JSON.parse(await readFile(join(directory, id + '.json'), 'utf8'));
  if (![1, 2].includes(record.format) || record.id !== id || checksum !== hash(record)) throw new Error('Guia incompatível.');
  check(record.guide, rows, record.format);
  return { deck, rows, record, learning: learnedGuide(await readLearning(id, directory)) };
}

// Each study belongs to a seat. Cache static deck data only, never a hand or a game view.
const indexes = new WeakMap();
const normalize = name => name.toLowerCase().replaceAll('’', "'").trim();
function indexFor(study) {
  if (indexes.has(study)) return indexes.get(study);
  const index = new Map();
  for (const row of study.rows) {
    for (const name of [row.cardName, ...row.cardName.split(' // ')]) index.set(normalize(name), row);
  }
  indexes.set(study, index);
  return index;
}

export function pilotNotes(study, context, decision = {}, rivals = []) {
  const g = study.record.guide;
  const { myHand, stack, players, step, turn } = context.state;
  const self = players.find(p => p.playerId === decision.key?.seatId);
  const message = context.question.message ?? '';
  const [mode, legacy] = /mulligan|bottom of your library/i.test(message) ? ['abertura', 'mulligan'] :
    /GAME_PLAY_.*MANA/.test(decision.method) || /choose a color|^pay /i.test(message) ? ['mana','desenvolvimento'] :
    stack.length ? ['resposta','interacao'] :
    decision.combat || /attack|block|combat/i.test(step + ' ' + message) ? ['batalha','combate'] :
    turn > 4 && self && self.battlefield.length < 5 ? ['retomada','recuperacao'] :
    ['turno',turn <= 4 ? 'desenvolvimento' : 'prioridades'];
  const index = indexFor(study);
  const options = new Set(decision.alternatives?.map(a => a.value));
  const cards = [...stack, ...myHand, ...(self?.commandList ?? []), ...(self?.battlefield ?? []),
    ...(self?.graveyard ?? []), ...(self?.exile ?? [])];
  const relevant = new Set();
  for (const c of cards.sort((a,b) => Number(options.has(b.id))-Number(options.has(a.id)))) {
    if (!c.name || c.faceDown || c.hideInfo) continue;
    const row = index.get(normalize(c.name));
    if (row) relevant.add(row);
  }
  const notes = { fase: (g[mode] || g[legacy] || g.piloto).slice(0, 320), cartas: [], linhas: [] };
  const commander = study.rows.find(r => r.group === 'commanders')?.cardName;
  const tactic = new Map([
    ['Adeline, Resplendent Cathar', 'Atacar com uma criatura já gera fichas. Conte vigilância e vínculo com a vida antes de recuar. Para convocar, reserve corpos desvirados.'],
    ["Yuriko, the Tiger's Shadow", 'Priorize evasor e UB no combate. Ninjutsu exige atacante não bloqueado. Calcule o imposto e a cor antes de anular.'],
    ['Ezuri, Renegade Leader', 'Conte elfos distintos. Reserve 2GGG para atropelar e não vire os atacantes necessários para pagar o próprio bônus.'],
    ['Meren of Clan Nel Toth', 'Compare experiência ao valor de mana do alvo no fim do turno. Preserve sacrifício repetível e uma resposta ao ataque letal.'],
    ['Urza, Lord High Artificer', 'Cada artefato só vira uma vez. Compare ataque do Constructo com mana azul para interação antes de gastar cinco.'],
  ]).get(commander);
  if (tactic && ['turno','batalha','resposta','mana'].includes(mode)) notes.tatica = tactic;
  const add = (key, value) => {
    notes[key].push(value);
    if (JSON.stringify(notes).length > 1500) notes[key].pop();
  };
  const lessons = study.learning?.licoes.filter(l => l.fase === mode &&
    (l.adversario === 'geral' || rivals.includes(l.adversario))) ?? [];
  if (lessons.length) {
    notes.licoes = [];
    for (const l of lessons.slice(0,2)) add('licoes', [l.adversario, l.tipo, l.dica, 'confiança ' + l.confianca]);
  }
  const ranked = g.linhas.map(line => ({ line, hits: line.pecas.filter(n => relevant.has(index.get(normalize(n)))).length }))
    .filter(item => item.hits).sort((a,b) => b.hits - a.hits || a.line.pecas.length - b.line.pecas.length);
  const best = ranked[0]?.line;
  if (best) add('linhas', [best.pecas, best.preparo.slice(0,130), best.execucao.slice(0,190),
    (stack.length ? best.interrupcao : best.resultado).slice(0,120)]);
  for (const row of [...relevant].slice(0,4)) add('cartas', [row.cardName, g.papeis[row.id].slice(0,150)]);
  return notes;
}

export function renderGuide({ rows, record, learning }) {
  const { guide: g, date, model, version, amostras } = record;
  const titles = ['Plano de jogo', 'Cartas prioritárias', 'Mulligan', 'Desenvolvimento', 'Combate', 'Interação', 'Recuperação', 'Resumo do piloto'];
  return [
    rows.filter(r => r.group === 'commanders').map(r => r.cardName).join(' + '),
    model + ' · ' + uiText('Esforço') + ' ' + (record.reasoningEffort ?? 'medium') + ' · Nexus ' + version + ' · ' + date.slice(0,10),
    ...(learning?.partidas ? [formatLearning(learning)] : []),
    ...quick.flatMap((k,i) => g[k] ? [uiText(headings[i]) + '\n' + g[k]] : []),
    ...sections.map((k,i) => uiText(titles[i]) + '\n' + g[k]),
    ...g.linhas.map((l,i) => [uiText('Jogada') + ' ' + (i+1) + ' — ' + l.pecas.join(' + '), ...steps.map(k => l[k])].join('\n')),
    ...amostras.map((a,i) => [uiText('Cenário teórico') + ' ' + (i+1), a.mao.join(', '), uiText('Compras') + ' — ' + a.compras.join(', '), g.testes[i]].join('\n')),
    ...rows.map(r => r.amount + '× ' + r.cardName + '\n' + g.papeis[r.id]),
  ].join('\n\n');
}

