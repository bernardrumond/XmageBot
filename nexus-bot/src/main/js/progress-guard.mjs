// Per-seat only. Question IDs and view revisions change even when an action did nothing.
export function createProgressGuard() {
  const seen = new Map();
  let step;
  return (prompt, decision) => {
    const view = prompt.data.gameView;
    const current = JSON.stringify([view.turn, view.step, view.activePlayerId]);
    if (current !== step) {
      seen.clear();
      step = current;
    }
    const zones = cards => (cards ?? []).map(c => JSON.stringify([c.id,c.tapped,c.counters,
      c.power,c.toughness,c.damage,c.phasedIn,c.targets])).sort();
    const payment = decision.method === 'GAME_PLAY_MANA';
    const state = JSON.stringify([
      decision.method, prompt.data.specialPayment, prompt.data.message?.replace(/<[^>]+>/g,''),
      decision.alternatives.map(a => a.id).sort(), decision.selectedTargetIds, decision.limits,
      view.players.map(p => [p.playerId,p.life,p.manaPool,p.handCount,p.libraryCount,
        zones(p.battlefield),zones(p.graveyard),zones(p.exile),zones(p.commandList)]),
      zones(view.myHand),view.stack,view.combat,view.exiles,view.revealed,
      prompt.data.choices,prompt.data.choice,prompt.data.offeredCardNames,
    ]);
    const times = (seen.get(state) ?? 0) + 1;
    if (seen.size >= 64 && !seen.has(state)) seen.delete(seen.keys().next().value);
    seen.set(state,times);
    // Repeated priority passes are normal. Only remove optional actions on a cycle.
    const offered = id => decision.alternatives.some(a => a.id === id);
    if (payment && times > 1 && offered('cancel')) return times > 2 ? 'pause' : 'cancel';
    // A second identical refusal would return to the same priority window again.
    if (times >= 2 && times <= 3 && decision.method === 'GAME_ASK' && offered('yes') &&
        /^You still have mana in your mana pool and it will be lost\. Pass anyway\?$/i.test(prompt.data.message))
      return 'yes';
    if (times < 3) return;
    if (offered('pass')) return times > 5 ? 'pause' : 'pass';
    if (times === 3 && offered('done')) return 'done';
    if (times === 3 && offered('cancel')) return 'cancel';
    if (times >= 4) return 'pause';
  };
}
