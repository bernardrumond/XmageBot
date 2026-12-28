const entries = value => value && typeof value === 'object' ? Object.entries(value) : [];
const strings = value => Array.isArray(value) ? value.filter(item => typeof item === 'string') : [];

function pick(source, fields) {
  return Object.fromEntries(Object.entries(fields).filter(([key, type]) => typeof source?.[key] === type)
    .map(([key]) => [key, source[key]]));
}

function labels(value) {
  return Object.fromEntries(entries(value).filter(([, label]) => typeof label === 'string'));
}

function cardIds(cards) {
  const ids = entries(cards).map(([, card]) => card?.id).filter(id => typeof id === 'string').sort();
  return Object.fromEntries(ids.map(id => [id, { id }]));
}

function offeredCardNames(cards, targets) {
  const allowed = new Set(targets);
  const named = Object.values(cards ?? {}).filter(card =>
    allowed.has(card?.id) && typeof card.name === 'string' && !card.faceDown && !card.hideInfo);
  return Object.fromEntries(named.map(({ id, name }) => [id, name]).sort(([a], [b]) => a.localeCompare(b)));
}

function offeredAbilities(cards, targets) {
  const allowed = targets && new Set(targets);
  return Object.fromEntries(Object.values(cards ?? {}).filter(card =>
    typeof card?.id === 'string' && (!allowed || allowed.has(card.id)) &&
    card.mageObjectType === 'NULL' && card.name === 'Ability' && !card.faceDown && !card.hideInfo)
    .map(card => [card.id, strings(card.rules).join('\n')]));
}

// The bridge supplies these fields as choices offered to this seat. Keep no raw GameView in the queue.
export function seatPrompt(message, view) {
  const { method, objectId, data } = message;
  const eventIds = pick(message, { messageId: 'number', seq: 'number' });
  const { myPlayerId, revision } = view;
  const prompt = pick(data, { message: 'string', flag: 'boolean', min: 'number', max: 'number' });
  if (Array.isArray(data.targets) && data.targets.every(id => typeof id === 'string')) {
    prompt.targets = [...data.targets];
  }
  if (data.options) {
    prompt.options = {};
    for (const key of ['chosenTargets', 'possibleTargets']) {
      if (Array.isArray(data.options[key])) prompt.options[key] = strings(data.options[key]);
    }
    if (method === 'GAME_SELECT') {
      const permanents = new Set(view.players.flatMap(player => player.battlefield.map(card => card.id)));
      for (const key of ['possibleAttackers', 'possibleBlockers']) {
        if (Array.isArray(data.options[key]) && data.options[key].every(id => permanents.has(id))) {
          prompt.options[key] = [...data.options[key]];
        }
      }
    }
    if (method === 'GAME_GET_MULTI_AMOUNT') {
      Object.assign(prompt.options, pick(data.options, { title: 'string', header: 'string' }));
    }
    if (data.options['UI.right.btn.text'] === 'Done') prompt.options['UI.right.btn.text'] = 'Done';
  }
  if (data.choices) prompt.choices = labels(data.choices);
  if (data.choice) {
    prompt.choice = {
      ...pick(data.choice, { message: 'string', subMessage: 'string', required: 'boolean',
        specialEnabled: 'boolean', specialText: 'string' }),
      choices: strings(data.choice.choices), keyChoices: labels(data.choice.keyChoices),
    };
  }
  if (Array.isArray(data.messages)) {
    prompt.messages = data.messages.map(row => pick(row, {
      message: 'string', min: 'number', max: 'number', defaultValue: 'number',
    }));
  }
  for (const key of ['cardsView1', 'cardsView2']) {
    if (data[key]) prompt[key] = cardIds(data[key]);
  }
  // These names are available only to the current seat while the selection is pending.
  if (method === 'GAME_TARGET' && data.cardsView1) {
    const targets = prompt.targets ?? prompt.options?.possibleTargets;
    if (prompt.flag === true && data.options?.queryType === 'PICK_ABILITY') {
      prompt.options.queryType = 'PICK_ABILITY';
      prompt.choices = offeredAbilities(data.cardsView1, targets);
    } else {
      // Selectable IDs identify a set; their order must not disclose library order.
      targets?.sort();
      prompt.offeredCardNames = offeredCardNames(data.cardsView1, targets);
    }
  }
  const gameView = data.gameView ?? data;
  const playable = gameView.canPlayObjects?.objects;
  let canPlayObjects;
  if (playable && typeof playable === 'object' && !Array.isArray(playable)) {
    const cards = [view.myHand, view.stack, ...view.exiles.map(group => group.cards),
      ...view.players.flatMap(player => [player.battlefield, player.graveyard, player.exile, player.commandList])];
    const visible = new Set(cards.flat().map(card => card.id));
    const offered = Object.keys(playable);
    const visibleOffers = offered.filter(id => {
      if (!visible.has(id)) return false;
      if (method !== 'GAME_PLAY_MANA') return true;
      const offer = playable[id];
      // Some payment callbacks also list ordinary spells and land drops from hand.
      return !(offer?.basicManaAbilities?.length === 0 && offer?.other?.length === 0 &&
        (offer.basicCastAbilities?.length || offer.basicPlayAbilities?.length));
    });
    if (method === 'GAME_PLAY_MANA' && gameView.special === true) prompt.specialPayment = true;
    const objects = Object.fromEntries(visibleOffers.map(id => [id, {}]));
    canPlayObjects = { objects };
    if (method === 'GAME_SELECT') {
      const battlefield = new Set(view.players.find(p => p.playerId === myPlayerId).battlefield.map(c => c.id));
      prompt.priorityAbilities = Object.fromEntries(visibleOffers.filter(id => battlefield.has(id)).map(id => {
        const offer = playable[id];
        const other = strings(offer?.other?.map?.(ability => ability?.value));
        return [id, { other, mana: !!offer?.basicManaAbilities?.length,
          play: !!(offer?.basicCastAbilities?.length || offer?.basicPlayAbilities?.length) }];
      }));
    }
    // An empty projected map can hide filtered objects or a separate special action.
    if (method === 'GAME_SELECT' && view.priorityPlayerId === myPlayerId && gameView.special === false) {
      if (offered.length === visibleOffers.length) prompt.priorityOptionsComplete = true;
      else prompt.priorityOptionsPartial = true;
    }
  }
  return { type: 'event', method, objectId, ...eventIds, myPlayerId, revision, data: prompt, canPlayObjects };
}
