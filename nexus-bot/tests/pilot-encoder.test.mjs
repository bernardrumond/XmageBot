import test from 'node:test';
import assert from 'node:assert/strict';
import { createPilotEncoder, pilotInput } from '../src/main/js/pilot-encoder.mjs';
import { antigravityUsage } from '../src/main/js/antigravity-decision-client.mjs';

test('referências estáveis preservam ações, alvos, dano, combate, mana e contexto original', () => {
  const [p, a, b] = [1,2,3].map(i => '00000000-0000-0000-0000-00000000000' + i);
  const encode = createPilotEncoder();
  const decision = { key: { gameId: 'game', seatId: p, questionId: 42 }, answer: 'alternative',
    alternatives: [{ kind: 'target', value: b, id: 'target:' + b }, { id: 'done', kind: 'done' }],
    selectedTargetIds: [a] };
  const context = { match: { self: 'P1', profile: 'ramp', reviews: [{ focus: 'P2' }] },
    question: { labels: { ['target:' + b]: 'Escolher' } }, history: [{ answer: { ref: a } }],
    state: { players: [{ playerId: p, seat: 'P1', manaPool: { green: 1, blue: 0 },
      battlefield: [{ id: a, attachedTo: b, phasedIn: false, controllerId: p, counters: [{ name: 'x', count: 1 }] },
        { id: b, tapped: true, damage: 1, attachments: [a], textId: 0 }],
      commandList: [], graveyard: [], exile: [] }], activePlayerId: p, priorityPlayerId: p,
      myHand: [], stack: [{ id: a, targets: [b] }], revealed: [], exiles: [],
      combat: [{ defenderId: p, attackers: [a], blockers: [b], isBlocked: true }],
      commanderDamage: [{ commanderId: a, byPlayer: { [p]: 12 } }], cardText: [{ rules: ['Trample'] }] } };
  const original = structuredClone({ decision, context });
  const w = encode(decision, context);
  const [first,second] = w.context.state.players[0].battlefield;
  assert.equal(first.phasedIn, false);
  assert.equal(first.attachedTo, second.id);
  assert.equal(second.tapped, true);
  assert.equal(second.damage, 1);
  assert.equal(w.context.history[0].answer.ref, first.id);
  assert.equal(w.context.state.stack[0].targets[0], second.id);
  assert.equal(w.context.state.combat[0].blockers[0], second.id);
  assert.equal(w.context.state.commanderDamage[0].byPlayer.P1, 12);
  assert.deepEqual(w.context.state.players[0].manaPool, { green: 1 });
  assert.deepEqual(w.context.match, context.match);
  assert.deepEqual(w.context.state.cardText, context.state.cardText);
  const id = w.decision.alternatives[0].id;
  assert.equal(w.context.question.labels[id], 'Escolher');
  assert.equal(w.restore({alternativeId:id}).alternativeId, 'target:' + b);
  assert.equal(w.restore({alternativeId:'target:' + first.id}).alternativeId, undefined);
  assert.deepEqual({ decision, context }, original);
  assert.ok(!pilotInput(w.decision, w.context).includes('00000000-'));
  context.state.players[0].battlefield.reverse();
  assert.equal(encode(decision,context).decision.alternatives[0].id, id);
});

test('uso do Gemini aceita apenas números do provedor e distingue ausência de zero', () => {
  assert.deepEqual(antigravityUsage({usageMetadata:{ promptTokenCount: 100, candidatesTokenCount: 0,
    totalTokenCount: 102, cachedContentTokenCount: 12 }}),
    { inputTokens:100, outputTokens:0, totalTokens:102, cachedTokens:12 });
  assert.deepEqual(antigravityUsage({ structured_output:{ usage:{input_tokens: 999} },
    usage:{ total_tokens:-1, output_tokens:'12' } }),
    { inputTokens:null, outputTokens:null, totalTokens:null, cachedTokens:null });
});
