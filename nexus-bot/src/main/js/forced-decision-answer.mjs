function allocationValues({ parts, limits }) {
  // Use exact totals even when the sum of individual bounds exceeds a safe integer.
  const minimum = parts.reduce((total, part) => total + BigInt(part.min), 0n);
  const maximum = parts.reduce((total, part) => total + BigInt(part.max), 0n);
  const totalMin = BigInt(limits.min);
  const totalMax = BigInt(limits.max);
  if (minimum > totalMax || maximum < totalMin) return;
  const values = [];
  for (const part of parts) {
    // Subtract what the other parcels can contribute to tighten this parcel's range.
    const min = BigInt(part.min);
    const max = BigInt(part.max);
    const effectiveMin = totalMin - (maximum - max);
    const effectiveMax = totalMax - (minimum - min);
    const lower = effectiveMin > min ? effectiveMin : min;
    const upper = effectiveMax < max ? effectiveMax : max;
    if (lower !== upper) return;
    values.push(Number(lower));
  }
  return values;
}

export function forcedDecisionAnswer(prompt, decision) {
  const { key, method, answer, alternatives, limits } = decision;
  if (answer === 'integer' && limits.min === limits.max) return { key, value: limits.min };
  if (answer === 'allocation') {
    const values = allocationValues(decision);
    if (values) return { key, values };
    return;
  }
  if (answer !== 'alternative' || alternatives.length !== 1) return;
  const [option] = alternatives;
  const mandatoryTarget = method === 'GAME_TARGET' && option.kind === 'target' &&
    decision.required === true && decision.selectedTargetIds.length === 0;
  const mandatoryChoice = method === 'GAME_CHOOSE_CHOICE' && prompt.data.choice?.required === true;
  const forcedPass = method === 'GAME_SELECT' && option.id === 'pass' &&
    prompt.data.priorityOptionsComplete === true;
  const forcedCombatDone = decision.combat && option.kind === 'done';
  const forcedBlockCancel = decision.noBlockTargets && option.id === 'cancel';
  if (mandatoryTarget || mandatoryChoice || forcedPass || forcedCombatDone || forcedBlockCancel) {
    return { key, alternativeId: option.id };
  }
}


// Search names are seat-local. Resolve identical basics without exposing library data to the model.
export function landTaxAnswer(prompt, decision) {
  if (decision.method !== 'GAME_TARGET') return;
  const { gameView:view, message, offeredCardNames } = prompt.data;
  const match = /^Select basic land cards \(selected ([0-2]) of 3\)$/i.exec(message);
  if (!match || !offeredCardNames || view.stack.length !== 1 ||
      !view.stack[0].rules?.some(line => /search your library for up to three basic land cards, reveal them, put them into your hand, then shuffle/i.test(line))) return;
  const targets = decision.alternatives.filter(a => a.kind === 'target' && !decision.selectedTargetIds.includes(a.value));
  const name = offeredCardNames[targets[0]?.value];
  if (!name || !targets.every(a => offeredCardNames[a.value] === name)) return;
  const id = view.myHand.length + Number(match[1]) < 7 ? targets[0].id :
    decision.alternatives.find(a => a.id === 'done')?.id;
  if (id) return {key:decision.key,alternativeId:id};
}
