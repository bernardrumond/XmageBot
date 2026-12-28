const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

// Per-seat aliases stay stable for the entire conversation. Only the wire copy
// is compacted. The controller, history, log and Nexus keep original identities.
export function createPilotEncoder() {
  const ids = new Map();
  let next = 1;
  function ref(id) {
    if (typeof id !== 'string' || !uuid.test(id)) return id;
    if (!ids.has(id)) ids.set(id, 'C' + next++);
    return ids.get(id);
  }
  function card(c) {
    const out = { ...c, id: ref(c.id) };
    for (const k of ['controllerId', 'parentId', 'attachedTo']) if (c[k]) out[k] = ref(c[k]);
    for (const k of ['targets', 'attachments']) if (c[k]) out[k] = c[k].map(ref);
    for (const k of ['tapped','faceDown','isToken','isAbility','transformed']) if (c[k] === false) delete out[k];
    if (c.phasedIn === true) delete out.phasedIn;
    if (c.damage === 0) delete out.damage;
    if (!c.counters?.length) delete out.counters;
    if (c.loyalty === '') delete out.loyalty;
    if (c.defense === '') delete out.defense;
    if (c.power === '0' && c.toughness === '0' && !c.cardTypes?.includes('CREATURE')) {
      delete out.power;
      delete out.toughness;
    }
    return out;
  }
  return function encode(decision, context) {
    const { state, question, history, ...rest } = context;
    for (const p of state.players) if (uuid.test(p.playerId)) ids.set(p.playerId, p.seat);
    const players = state.players.map(p => {
      const { seat, ...player } = p;
      player.playerId = ref(p.playerId);
      for (const k of ['battlefield','commandList','graveyard','exile']) player[k] = p[k].map(card);
      if (!p.counters?.length) delete player.counters;
      if (!p.hasLeft) delete player.hasLeft;
      player.manaPool = Object.fromEntries(Object.entries(p.manaPool ?? {}).filter(([,v]) => v !== 0));
      return player;
    });
    const view = { ...state, players, activePlayerId: ref(state.activePlayerId),
      priorityPlayerId: ref(state.priorityPlayerId),
      combat: state.combat.map(g => ({ ...g, defenderId: ref(g.defenderId),
        attackers: g.attackers.map(ref), blockers: g.blockers.map(ref) })),
      commanderDamage: state.commanderDamage.filter(row => Object.keys(row.byPlayer).length)
        .map(row => ({ commanderId: ref(row.commanderId),
          byPlayer: Object.fromEntries(Object.entries(row.byPlayer).map(([id,n]) => [ref(id),n])) })),
      exiles: state.exiles.map(g => ({ id: ref(g.id), cards: g.cards.map(card) })),
    };
    for (const k of ['myHand','stack','revealed']) view[k] = state[k].map(card);
    const past = history.map(h => h.answer.ref ? { ...h, answer: { ...h.answer, ref: ref(h.answer.ref) } } : h);
    const labels = {};
    const originals = new Map();
    const alternatives = decision.alternatives.map(a => {
      const option = { ...a };
      if (['object','target','ability'].includes(a.kind) && uuid.test(a.value)) {
        option.value = ref(a.value);
        option.id = a.kind + ':' + option.value;
      }
      if (a.cardIds) option.cardIds = a.cardIds.map(ref);
      if (Object.hasOwn(question.labels ?? {}, a.id)) labels[option.id] = question.labels[a.id];
      originals.set(option.id, a.id);
      return option;
    });
    // Mixed custom and UUID identifiers must never create an ambiguous option.
    if (originals.size !== alternatives.length) return { decision, context, restore: a => a };
    const choice = { ...decision, alternatives };
    if (choice.selectedTargetIds) choice.selectedTargetIds = choice.selectedTargetIds.map(ref);
    const compact = { ...rest, state: view, history: past,
      question: question.labels ? { ...question, labels } : question };
    if (compact.forecast) {
      const alias = x => Array.isArray(x) ? x.map(alias) :
        x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).map(([k,v])=>[k,alias(v)])) : ref(x);
      compact.forecast = alias(compact.forecast);
    }
    return { decision: choice, context: compact, restore(answer) {
      if (decision.answer !== 'alternative') return answer;
      return { ...answer, alternativeId: originals.get(answer.alternativeId) };
    } };
  };
}

export function pilotInput(decision, context) {
  if (!context?.match) return JSON.stringify({ decision, context });
  const { key, sequence, ...choice } = decision;
  if (choice.answer === 'alternative') {
    delete choice.limits;
    choice.alternatives = choice.alternatives.map(a=>a.cardIds ? a : a.id);
  }
  const { match, guia, state, history, ...rest } = context;
  const plan = match.core && Object.fromEntries(Object.entries(match.core)
    .map(([k,v])=>[k,v?.slice(0,k==='piloto'?480:320)]));
  const compact = { ...rest, match:{...match,core:plan,reviews:match.reviews?.slice(-1)},
    history:history.map(h=>[h.method,h.answer.ref ?? h.answer.value ?? h.answer.values ?? h.answer.kind]),
    state:{...state,cardText:state.cardText?.map(t=>({...t,
      manaCost:t.manaCost?.join(''),otherManaCost:t.otherManaCost?.join(''),
      rules:t.rules?.join('\n')})),players:state.players.map(p=>({
      ...p, battlefield:groupBoard(p.battlefield,p.playerId)
    }))} };
  if (guia) compact.guia = { ...guia, cartas:guia.cartas?.slice(0,2), linhas:guia.linhas?.slice(0,1) };
  return JSON.stringify({ decision: { ...choice, questionId: key.questionId }, context:compact },
    (key,value)=>Array.isArray(value) && !value.length &&
      ['graveyard','exile','revealed','commanderDamage','exiles','linhas','cartas','selectedTargetIds'].includes(key)
      ? undefined : value);
}

// Group only identical public permanents, including all flags and attachments.
function groupBoard(cards,controller) {
  const groups=new Map();
  for (const {id,...card} of cards) {
    if (card.controllerId===controller) delete card.controllerId;
    if (card.mageObjectType==='PERMANENT') delete card.mageObjectType;
    const signature=JSON.stringify(card);
    if (!groups.has(signature)) groups.set(signature,{id,...card});
    else {
      const first=groups.get(signature);
      first.ids ??= [first.id];
      delete first.id;
      first.ids.push(id);
    }
  }
  return [...groups.values()];
}
