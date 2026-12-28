import { pilotNotes, renderGuide } from './deck-guide.mjs';

// A private snapshot per pilot. Only the first accepted model decision completes onboarding.
export function createMatchMemory(source, trace) {
  const study = structuredClone(source);
  const g = study.record.guide;
  const guide = renderGuide({ ...study, learning: undefined });
  const compactOpening = guide.length > 3200 || !!study.learning?.partidas;
  const core = { plano: g.plano, prioridades: g.prioridades, piloto: g.piloto };
  let profile;
  const reviews = [];
  const seats = new Map();
  const commanders = new Map();
  let pending;
  let lastBoard;

  function prepare(context, decision) {
    pending = undefined;
    const { state } = context;
    const { turn, players, stack } = state;
    for (const p of players) {
      if (!seats.has(p.playerId)) seats.set(p.playerId, 'P' + (seats.size + 1));
      p.seat = seats.get(p.playerId);
      if (p.playerId !== decision.key.seatId && !commanders.has(p.playerId)) {
        const name = p.commandList?.filter(c => c.name && !c.hideInfo && !c.faceDown)
          .map(c => c.name).sort().join(' + ');
        if (name) commanders.set(p.playerId, name);
      }
    }
    const active = players.filter(p => !p.hasLeft).map(p => p.seat);
    const board = JSON.stringify([stack.map(c => c.id), state.combat, state.commanderDamage, players.map(p => [p.playerId, p.life, p.hasLeft, p.counters,
      p.battlefield.map(c => [c.id, c.power, c.toughness, c.counters, c.damage, c.phasedIn])])]);
    const last = reviews.at(-1);
    const review = !profile || last?.turn !== turn || (board !== lastBoard &&
      players.some(p=>p.life<=5 && !p.hasLeft) && stack.length>0 && decision.method==='GAME_SELECT');
    // Long guides stay local. Send only the phase, relevant cards and core plan.
    delete context.deckPlan;
    const rivals = players.filter(p => !p.hasLeft).map(p => commanders.get(p.playerId));
    if (profile || compactOpening) context.guia = pilotNotes(study, context, decision, rivals);
    else delete context.guia;
    context.match = {
      self: seats.get(decision.key.seatId), active,
      ...(profile ? { core, profile } : compactOpening ?
        { core, opening: (g.abertura || g.mulligan || '').slice(0,420) } : { fullGuide: guide }),
      reviews: [...reviews], update: !profile ? 'opening' : review ? 'review' : 'action',
    };
    pending = { turn, board, active, questionId: decision.key.questionId };
  }

  function accepted(answer, note) {
    if (!note || !pending || pending.questionId !== answer.key.questionId) return;
    const { turn, board, active, questionId } = pending;
    pending = undefined;
    if (![note.leader, note.behind, note.focus].every(id => id === '?' || active.includes(id))) return;
    if (!profile && !note.profile) return;
    profile ??= note.profile;
    const { leader, behind, focus, objective } = note;
    const entry = { turn, leader, behind, focus, objective };
    lastBoard = board;
    reviews.push(entry);
    if (reviews.length > 3) reviews.shift();
    trace?.({ type: 'strategy', questionId, profile, ...entry, seats: Object.fromEntries(seats) });
  }
  return { prepare, accepted };
}
