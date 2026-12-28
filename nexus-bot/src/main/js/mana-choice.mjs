import { visibleRules } from './deck-strategy.mjs';
import { needsBlockers } from './combat-forecast.mjs';
import { activationCost, hasType, manaBook, sourceOf, visible } from './turn-mana.mjs';

// Interpret only explicit rules. A missing or ambiguous ability is not proof of a mana source.
const plain = text => text.replace(/<br\s*\/?\s*>/gi,'\n').replace(/<[^>]*>/g,'')
  .replaceAll('&nbsp;', ' ').replaceAll('’', "'").trim();

function ability(line) {
  const pos = line.indexOf(':');
  const cost = line.slice(0,pos).trim().replace(/^\(/,'');
  const effect = line.slice(pos+1).trim();
  const mana = /^add\b/i.test(effect) && !/\btarget\b/i.test(line);
  const group = /^tap (?:an?|one|two|three|four|five|six|seven|eight|nine|ten|\d+) untapped .+ you control$/i.test(cost);
  const tap = /^\{T\}$/i.test(cost);
  const output = effect.split(/[.;]/)[0];
  const colors = [...output.matchAll(/\{([WUBRGC])\}/gi)].map(m => m[1].toUpperCase());
  const any = /any (?:one )?color|any combination of colors/i.test(output);
  const simple = mana && (group || tap) && !/\b(?:only|unless|spend|choose a|activate if|if you|pay|sacrifice)\b/i.test(line)
    && !/\.\s+\w/.test(effect) && (any || colors.length > 0);
  return {cost, effect, mana, group, tap, colors, any, simple, activation:activationCost(line)};
}

export function profile(card) {
  const lines = visibleRules(card).flatMap(text => plain(text).split('\n')).map(s => s.trim()).filter(Boolean);
  const actions = lines.filter(line => line.includes(':')).map(ability);
  return { lines, actions };
}

export function parsePayment(message) {
  const cost = /^Pay ((?:\{(?:[WUBRGC]|\d+)\})+)(?!\{)/.exec(message ?? '')?.[1];
  if (!cost) return;
  return { cost, colored: cost.match(/[WUBRGC]/g) ?? [], generic: Number(cost.match(/\d+/)?.[0] ?? 0) };
}

function matches(a, payment) {
  return payment.colored.some(c => a.colors.includes(c) || (a.any && c !== 'C'));
}

// All payments are still limited to objects offered for this callback by the engine.
function isFilter(a) {
  return /^\{1\},\s*\{T\}$/i.test(a.cost) && /^add (?:\{[WUBRGC]\}){2}\.?$/i.test(a.effect);
}

export function paymentOptions(prompt, decision) {
  const view = prompt.data.gameView;
  const self = view.players.find(p => p.playerId === view.myPlayerId);
  const payment = parsePayment(prompt.data.message);
  const payingFor = prompt.data.message?.match(/object_id=['"]([^'"]+)['"]/i)?.[1];
  const sources = decision.alternatives.filter(option => {
    if (option.kind !== 'object') return false;
    const card = self?.battlefield.find(c => c.id === option.value);
    if (!card || card.faceDown || card.hideInfo) return true;
    const {actions,lines} = profile(card);
    if (!lines.length || !payment) return true;
    // Some callbacks still list the object committed to the activation's tap cost.
    const other = actions.filter(a=>!a.mana);
    if (card.id===payingFor && other.length && other.every(a=>a.activation?.tap) &&
        actions.filter(a=>a.mana).every(a=>a.tap)) return false;
    if (lines.some(s => /\b(?:convoke|improvise|delve|instead of paying|mana ability)\b/i.test(s))) return true;
    if (!actions.length) return true;
    return actions.some(a => {
      if (!a.mana) return /\badd\b/i.test(a.effect);
      if (!a.simple) return true;
      return !(card.tapped && a.tap) && (payment.generic > 0 || matches(a,payment));
    });
  });
  // Two filters cannot bootstrap each other. Keep unknown sources and floating mana.
  if (payment && self && !Object.values(self.manaPool ?? {}).some(n => n > 0) &&
      sources.length && sources.every(option => {
        const card = self.battlefield.find(c => c.id === option.value);
        const actions = profile(card).actions;
        return actions.length && actions.every(isFilter);
      })) return [];
  return sources;
}

function emptySearch(action, card, rows) {
  if (!rows?.length) return false;
  if (!card.name) return false;
  const match = /^search your library for a card named (.+?), (?:put|reveal)/i.exec(action.effect);
  if (!match) return false;
  const name = match[1].replace(/^\{this\}$/i, card.name).toLowerCase();
  const copies = rows.filter(r => r.cardName.toLowerCase() === name).reduce((n,r) => n+r.amount,0);
  return name === card.name.toLowerCase() && copies === 1 && !card.isToken;
}

function reserveProtection(card, self, view, trace) {
  const protectedIds = new Set(self.battlefield.filter(c => c.id !== card.id &&
    c.cardTypes?.includes('CREATURE') && c.phasedIn !== false).map(c => c.id));
  const combat = ['DECLARE_BLOCKERS', 'FIRST_COMBAT_DAMAGE'].includes(view.step) &&
    view.combat?.some(g => g.attackers.length && g.blockers.length &&
      [...g.attackers, ...g.blockers].some(id => protectedIds.has(id)));
  const threat = view.stack?.some(item => {
    const rules = item.rules?.join(' ') ?? '';
    if (!rules || item.faceDown) return true; // Ambiguous effects need strategic review.
    return /\bdestroy\b|\bdamage\b|\bfights?\b/i.test(rules);
  });
  const reserve = !protectedIds.size || (!combat && !threat);
  trace?.({ type: 'protection', source: card.name, others: protectedIds.size,
    stackSize: view.stack?.length, combat: !!combat, possibleThreat: !!threat, reserve });
  return reserve;
}

function reserveRegeneration(card, self, view) {
  const artifacts = self.battlefield.filter(c => c.id !== card.id && visible(c) && hasType(c, 'ARTIFACT'));
  const fighters = new Set((view.combat ?? []).filter(g => g.attackers.length && g.blockers.length)
    .flatMap(g => [...g.attackers, ...g.blockers]));
  return !artifacts.some(c =>
    ['DECLARE_BLOCKERS', 'FIRST_COMBAT_DAMAGE'].includes(view.step) && fighters.has(c.id) ||
    view.stack?.some(item => {
      const text = (item.rules ?? []).join(' ');
      if (item.targets?.length && !item.targets.includes(c.id)) return false;
      return !text || item.faceDown || /\bdestroy\b|\bdamage\b|\bfights?\b/i.test(text);
    }));
}

export function priorityAbilityChoices(prompt, decision) {
  if (decision.method !== 'GAME_CHOOSE_ABILITY') return decision;
  const alternatives = decision.alternatives.filter(a => {
    const label = plain(prompt.data.choices?.[a.value] ?? '').replace(/^\d+\.\s*/, '');
    return !label.includes(':') || !ability(label).mana;
  });
  return alternatives.length ? { ...decision, alternatives } : decision;
}

function priorityMana(self, sources, tapArtifacts = false) {
  const direct = sources.map(card => {
    if (!visible(card) || card.tapped || sourceOf(card)) return card;
    // A land can have a direct mana ability as well as a filter with its own cost.
    const ability = profile(card).actions.find(a => a.simple && a.tap && !a.any);
    if (ability) return { ...card, rules: ['{T}: ' + ability.effect] };
    return tapArtifacts && hasType(card, 'ARTIFACT') ? { ...card, rules: ['{T}: Add {U}.'] } : card;
  });
  return manaBook(self, '', direct).max;
}

export function priorityActions(prompt, decision, trace, rows) {
  if (decision.method !== 'GAME_SELECT' || decision.combat || !decision.alternatives?.some(a => a.id === 'pass'))
    return decision;
  const view = prompt.data.gameView;
  const self = view.players.find(p => p.playerId === view.myPlayerId);
  let defending;
  const unavailable = card => {
    const {actions} = profile(card);
    const offer = prompt.data.priorityAbilities?.[card.id];
    if (offer?.play) return false;
    if (offer?.mana && !offer.other.length) return true;
    const offered = offer?.other.length ? offer.other.map(label => {
      const text = plain(label);
      if (!text.includes(':')) return null;
      const short = ability(text);
      const full = actions.filter(a => a.cost === short.cost &&
        a.effect.startsWith(short.effect.replace(/(?:\.\.\.|…)$/, '')));
      return full.length === 1 ? full[0] : short;
    }) : actions;
    if (!offered.length) return false;
    return offered.every(a => {
      if (!a) return false;
      if (a.mana || emptySearch(a,card,rows)) return true;
      if (a.activation?.tap && offer) {
        const sources=self.battlefield.filter(c=>c!==card);
        const independent=manaBook(self,'WUBRG',sources);
        // The bridge may expose a tap ability while counting the same tap for
        // mana. Suppress it only if even optimistic independent mana falls short.
        const unknown=sources.some(c=>!c.tapped && (!visible(c) ||
          !sourceOf(c,'WUBRG') && profile(c).actions.some(x=>x.mana)));
        if (card.tapped || !unknown && independent.max<a.activation.cost.size) return true;
      }
      if (/^sacrifice /i.test(a.cost) && /^creatures you control gain indestructible until end of turn\.?$/i.test(a.effect))
        return reserveProtection(card,self,view,trace);
      if (/^sacrifice /i.test(a.cost) && /^regenerate target artifact\.?$/i.test(a.effect))
        return reserveRegeneration(card,self,view);
      // These effects have additional costs or use other permanents as mana.
      if (/^\{3\}, \{T\}, Discard a card$/i.test(a.cost) && /^look at the top/i.test(a.effect))
        return !view.myHand.length || priorityMana(self, self.battlefield.filter(c => c.id !== card.id)) < 3;
      if (/^\{X\}, \{T\}$/i.test(a.cost) && /becomes a copy of target nontoke/i.test(a.effect)) {
        const mana = priorityMana(self, self.battlefield.filter(c => c.id !== card.id));
        defending ??= needsBlockers(view);
        const payoff = !defending && self.battlefield.some(c => visible(c) &&
          /another artifact you control enters/i.test((c.rules ?? []).join(' ')));
        return !self.battlefield.some(c => visible(c) && hasType(c, 'ARTIFACT') && !c.isToken &&
          Number.isInteger(c.manaValue) && c.manaValue <= mana &&
          (payoff || !c.superTypes?.includes('LEGENDARY')));
      }
      if (/^\{5\}$/.test(a.cost) && /^shuffle your library, then exile the top card/i.test(a.effect) &&
          actions.some(action => action.group && action.mana && /artifact/i.test(action.cost))) {
        defending ??= needsBlockers(view);
        if (!defending) return false;
        const nonblockers = self.battlefield.filter(c => !hasType(c, 'CREATURE'));
        return priorityMana(self, nonblockers, true) < 5;
      }
      return false;
    });
  };
  // Only suppress battlefield activations. Playing a land from hand remains legal.
  const offered = new Set(decision.alternatives.filter(a => a.kind === 'object').map(a => a.value));
  const skip = new Set((self?.battlefield ?? []).filter(c => offered.has(c.id) && !c.faceDown && !c.hideInfo &&
    unavailable(c)).map(c => c.id));
  const alternatives = decision.alternatives.filter(a => a.kind !== 'object' || !skip.has(a.value));
  return alternatives.length === decision.alternatives.length ? decision : { ...decision, alternatives };
}

export function chooseMana(prompt, decision, plan = '', trace, identity='') {
  if (decision.method !== 'GAME_PLAY_MANA') return;
  const payment = parsePayment(prompt.data.message);
  if (!payment) return;
  const {cost, colored, generic} = payment;
  const view = prompt.data.gameView;
  const self = view.players.find(p => p.playerId === view.myPlayerId);
  if (!self) return;
  const demand = {};
  for (const card of [...view.myHand, ...self.commandList]) {
    if (card.faceDown || card.hideInfo) continue;
    const priority = (card.name && plan?.includes(card.name) ? 4 : 1) +
      (card.cardTypes?.includes('INSTANT') ? 3 : 0);
    for (const c of card.manaCostLeftStr?.join('').match(/[WUBRGC]/g) ?? [])
      demand[c] = (demand[c] ?? 0) + priority;
  }
  const candidates = [];
  const filters = [];
  const defending = needsBlockers(view);
  let seedCount = 0;
  for (const option of decision.alternatives ?? []) {
    const card = self.battlefield.find(c => c.id === option.value);
    if (!card || card.faceDown || card.hideInfo || card.phasedIn === false) continue;
    let producers = profile(card).actions.filter(a => a.mana);
    if (!producers.length) continue;
    // A choice with a restricted output (e.g. Cavern of Souls) has a smaller
    // guaranteed subset. Prefer proven colors over a conditional alternative.
    const direct=sourceOf(card,identity);
    if (direct && !direct.seed && !producers.every(a=>a.simple) &&
        direct.outputs.every(x=>x.length===1)) {
      producers=[{tap:true,simple:true,colors:direct.outputs}];
    }
    if (producers.length === 1 && isFilter(producers[0]) && !card.tapped) {
      // Reserve the seed mana. Count each output symbol only once (UB cannot pay UU).
      filters.push({ id: option.id, name: card.name, colors: producers[0].colors, score: -20 });
      continue;
    }
    if (!producers.every(a => a.simple)) continue;
    // Nexus can split a dual land into one tap ability per color.
    if (producers.length > 1 && !producers.every(a => a.tap && a.colors.length === 1)) continue;
    const a = producers.length === 1 ? producers[0] :
      { simple:true, tap:true, colors:[...new Set(producers.flatMap(p => p.colors))] };
    if (a.tap && !card.tapped) seedCount++;
    if (!a.simple || (a.tap && card.tapped)) continue;
    if (colored.length ? !matches(a,payment) : !generic) continue;
    const flexible = a.any || new Set(a.colors).size > 1;
    const score = (a.group ? 2000 : flexible ? 1000 : demand[a.colors[0]] ?? 0) +
      (a.tap && hasType(card, 'CREATURE') ? (defending ? 3000 : 5) : 0) -
      (!flexible && a.colors.length > 1 && generic >= a.colors.length ? 10 : 0);
    candidates.push({ id: option.id, name: card.name, score });
  }
  if (seedCount === 1 && !Object.values(self.manaPool ?? {}).some(n => n > 0)) {
    for (const filter of filters) {
      const remaining = [...colored];
      let used = 0;
      for (const symbol of filter.colors) {
        const i = remaining.indexOf(symbol);
        if (i >= 0) { remaining.splice(i,1); used++; }
      }
      // With UU and two UB filters, spend the first B to activate the second.
      const chain = used === 1 && filters.some(f => f !== filter && f.colors.some(c => remaining.includes(c)));
      if (used + generic >= 2 || chain) candidates.push(filter);
    }
  }
  candidates.sort((a, b) => a.score - b.score || a.id.localeCompare(b.id));
  if (!candidates.length) return;
  trace?.({ type: 'mana', cost, demand, candidates, chosen: candidates[0].name });
  return { key: decision.key, alternativeId: candidates[0].id };
}

// XMage offers eligible objects again after every selection. Never reuse a previous list.
export function chooseGroupCost(prompt, decision, plan = '') {
  if (decision.method !== 'GAME_TARGET') return;
  const singleArtifact = /^Select an untapped artifact you control$/i.test(prompt.data.message);
  const match = /^Select untapped [^()]+ you control \(selected (\d+) of ([1-9]\d*), min \2\)$/i.exec(prompt.data.message);
  if (!singleArtifact && (!match || Number(match[1]) >= Number(match[2]))) return;
  const view = prompt.data.gameView;
  const self = view.players.find(p => p.playerId === view.myPlayerId);
  if (!self) return;
  const candidates = [];
  for (const option of decision.alternatives) {
    if (option.kind !== 'target' || decision.selectedTargetIds?.includes(option.value)) continue;
    const card = self.battlefield.find(c => c.id === option.value);
    if (!card?.name || card.tapped || card.faceDown || card.hideInfo || card.phasedIn === false) continue;
    const tapAbility = card.rules?.some(r => /\{T\}.*:/i.test(r));
    const score = (singleArtifact && hasType(card, 'CREATURE') ? 100 : 0) +
      (tapAbility ? 20 : 0) + (plan.includes(card.name) ? 5 : 0) +
      (Number(card.power) || 0) + (Number(card.toughness) || 0) / 2;
    candidates.push({ id: option.id, score });
  }
  if (candidates.length < (singleArtifact ? 1 : Number(match[2]) - Number(match[1]))) return;
  candidates.sort((a,b) => a.score - b.score);
  return { key: decision.key, alternativeId: candidates[0].id };
}
