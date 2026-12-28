import assert from 'node:assert/strict';
import { createReadStream, existsSync } from 'node:fs';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { createLunaController } from '../src/main/js/luna-controller.mjs';
import { decisionFromPrompt } from '../src/main/js/decision-contract.mjs';
import { decisionCommand } from '../src/main/js/decision-answer.mjs';
import { MatchDecisionBudget } from '../src/main/js/match-decision-budget.mjs';
import { SeatView } from '../src/main/js/seat-view.mjs';
import { seatPrompt } from '../src/main/js/seat-prompt.mjs';

const log = new URL('../logs/2026-12-28T01-59-46.279Z-21996.jsonl', import.meta.url);
const checkpoints = new Map([
  [9, 'no'],           // Keep Mana Drain, Pongify and three Islands.
  [42, 'pass'],        // Keep Welding Jar with no threat on the stack.
  [231, 'pass'],       // Don't tap Mox Opal after Adeline resolves.
  [259, 'Otawara, Soaring City'],
  [266, 'done'],       // Keep Urza and Construct available against Adeline.
  [274, 'pass'],       // Don't float mana from Fomori Vault mid-combat.
  [294, 'pass'],       // Don't float mana from Gardens against Arcane Signet.
  [370, 'pass'],       // Keep Construct untapped after declining to attack.
  [429, 'pass'],       // Keep Kappa untapped before blocks.
  [437, 'Urza, Lord High Artificer'], // Block with the only creature left in the recorded snapshot.
  [460, 'Urza, Lord High Artificer'], // First activation has enough mana without blockers.
  [483, 'pass'],       // Second activation would tap both blockers.
  [525, 'pass'],       // The recorded Austere Command has no available response.
]);

function promptFrom(event, view) {
  const prompt = seatPrompt(event, view);
  prompt.data.gameView = { ...view, canPlayObjects: prompt.canPlayObjects };
  return prompt;
}

function optionName(prompt, option) {
  if (option.kind !== 'object' && option.kind !== 'target') return option.id;
  return prompt.data.offeredCardNames?.[option.value] ??
    prompt.data.gameView.players.flatMap(p => p.battlefield).find(c => c.id === option.value)?.name;
}

test('replay de Urza x Adeline preserva mana e bloqueadores antes do letal de comandante',
  { skip: !existsSync(log) && 'log local da partida indisponível' }, async t => {
    const frames = new Map();
    const recorded = new Map();
    let seat;
    for await (const line of createInterface({ input: createReadStream(log) })) {
      if (!line.startsWith('{') || !line.slice(0, 130).includes('"type":')) continue;
      const { bot, type, event, response } = JSON.parse(line);
      if (bot !== 2) continue;
      if (type === 'answer') recorded.set(response.key.questionId, response.alternativeId);
      if (type !== 'bridge_event' || !event.method.startsWith('GAME_')) continue;
      seat ??= new SeatView(event.objectId);
      if (!seat.update(event) || !checkpoints.has(event.messageId)) continue;
      frames.set(event.messageId, { event, view: seat.snapshot });
    }
    assert.equal(frames.size, checkpoints.size);

    let submitted;
    const requests = [];
    const transportErrors = [];
    const session = {
      get gameId() { return seat.snapshot.gameId; },
      get seatView() { return this.pendingPrompt.data.gameView; },
      async waitForPrompt() { return this.pendingPrompt; },
      async answerDecision(answer) {
        decisionCommand(decisionFromPrompt(this.pendingPrompt), answer);
        submitted = answer;
        return { accepted: true };
      },
    };
    const controller = createLunaController(session, {
      allowPartialPriority: true,
      budget: new MatchDecisionBudget({ gameId: session.gameId, limitUsd: '1' }),
      maxOutputTokens: 256,
      transport(body) {
        const { decision } = JSON.parse(body.input[0].content[0].text);
        const id = decision.key.questionId;
        requests.push(id);
        const historical = recorded.get(id);
        const blocked = [370, 483].includes(id);
        if (blocked && decision.alternatives.some(option => option.id === historical)) transportErrors.push(id);
        const alternativeId = blocked ? 'pass' : historical;
        return { status: 200, json: async () => ({
          status: 'completed',
          output: [{ type: 'message', role: 'assistant',
            content: [{ type: 'output_text', text: JSON.stringify({ alternativeId }) }] }],
        }) };
      },
    });
    t.after(() => controller.close());

    async function replay(event, view, expected) {
      const prompt = promptFrom(event, view);
      session.pendingPrompt = prompt;
      submitted = undefined;
      assert.deepEqual(await controller.step(), { accepted: true }, `Pergunta ${event.messageId}`);
      const choice = decisionFromPrompt(prompt).alternatives.find(a => a.id === submitted?.alternativeId);
      assert.equal(optionName(prompt, choice), expected, `Pergunta ${event.messageId}`);
    }

    for (const [id, expected] of checkpoints) {
      const { event, view } = frames.get(id);
      await replay(event, view, expected);
      if (id === 437) {
        const adeline = view.players.flatMap(p => p.battlefield).find(c => c.name === 'Adeline, Resplendent Cathar');
        assert.equal(view.commanderDamage.find(row => row.commanderId === adeline.id).byPlayer[view.myPlayerId], 4);
      }
    }
    assert.deepEqual(transportErrors, []);
    assert.ok(requests.includes(460) && requests.every(id => [370, 460, 483].includes(id)), requests.join(', '));
    const requestsBeforeBlocks = requests.length;

    // Replay a separate continuation of the T12 block window after retaining
    // both blockers. Offer the exact pairs from the same battlefield and combat.
    const { event, view } = frames.get(437);
    const next = structuredClone(view);
    const own = next.players.find(p => p.playerId === next.myPlayerId);
    const kappa = own.battlefield.find(c => c.name === 'Kappa Cannoneer');
    const construct = own.battlefield.find(c => c.name === 'Construct Token');
    const adeline = next.players.flatMap(p => p.battlefield).find(c => c.name === 'Adeline, Resplendent Cathar');
    kappa.tapped = construct.tapped = false;
    next.revision = frames.get(525).view.revision + 1;
    const blockers = { ...event, messageId: 600, data: { ...event.data, options: {
      ...event.data.options, possibleBlockers: [...event.data.options.possibleBlockers, kappa.id, construct.id],
    } } };
    await replay(blockers, next, 'Kappa Cannoneer');
    const attackers = next.combat.flatMap(group => group.attackers);
    await replay({ ...blockers, messageId: 601, method: 'GAME_TARGET', data: {
      gameView: blockers.data.gameView, message: 'Select attacker to block', targets: attackers, flag: false,
    } }, next, adeline.name);
    assert.equal(requests.length, requestsBeforeBlocks);
  });
