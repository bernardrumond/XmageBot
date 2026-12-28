// The engine supplies legal pairs in a later callback.
export function createBlockGuard() {
  const tried = new Set();
  let step;
  return (view, decision, trace, simulated) => {
    const current = JSON.stringify([view.turn, view.step, view.activePlayerId]);
    if (step !== current) { step = current; tried.clear(); }
    const targeting = decision.method === 'GAME_TARGET' && decision.alternatives.some(a => a.id === 'cancel');
    if (decision.combat !== 'blockers' && !targeting) return;
    const self = view.players.find(p => p.playerId === view.myPlayerId);
    if (!(self?.life > 0)) return;
    const cards = new Map(view.players.flatMap(p => p.battlefield.map(c => [c.id,c])));
    const open = view.combat.filter(g => g.defenderId === self.playerId && !g.isBlocked && !g.blockers.length);
    const power = id => Math.max(0, Number(cards.get(id)?.power) || 0);
    const incoming = new Set(open.flatMap(g => g.attackers));
    const total = [...incoming].reduce((n,id) => n + power(id) *
      (cards.get(id)?.rules?.some(line=>/^double strike\b/i.test(line)) ? 2 : 1),0);
    const threats = new Set([...(simulated?.commanderThreat ?? []), ...(simulated?.commanderPressure ?? [])]);
    const favorable = targeting ? [] : simulated?.favorable ?? [];
    if (total < self.life && !threats.size && !favorable.length) return;
    const pairs = simulated?.pairs ?? [];
    const suggested = pairs.filter(([id,target]) => total >= self.life || threats.has(target) ||
      favorable.some(([b,a])=>b===id && a===target)).map(pair=>pair[targeting?1:0]);
    const assigned = new Set(view.combat.flatMap(g => g.blockers));
    const score = id => {
      if (targeting) return power(id);
      const card = cards.get(id);
      const lifelink = card.rules?.some(line => /\blifelink\b/i.test(line));
      return (lifelink ? 100 : 0) + (Number(card.toughness) || 0) + power(id);
    };
    const options = decision.alternatives.filter(a => targeting
      ? a.kind === 'target' && incoming.has(a.value) && power(a.value) > 0
      : a.kind === 'object' && !assigned.has(a.value) && !tried.has(a.value) &&
        self.battlefield.some(c => c.id === a.value && !c.tapped && c.phasedIn !== false));
    const ranked = options.sort((a,b) =>
      (targeting ? Number(threats.has(b.value)) - Number(threats.has(a.value)) : 0) ||
      score(b.value)-score(a.value));
    const best = suggested.map(id => ranked.find(a => a.value === id)).find(Boolean) ??
      (total >= self.life || simulated?.commanderThreat?.length ? ranked[0] : undefined);
    if (!best) return;
    if (!targeting) tried.add(best.value);
    trace?.({type:'block_guard',questionId:decision.key.questionId,life:self.life,unblockedPower:total,
      reason:threats.size?'commander':total>=self.life?'lethal':'favorable'});
    return {key:decision.key,alternativeId:best.id};
  };
}
