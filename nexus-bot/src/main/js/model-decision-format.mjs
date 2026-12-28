const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isText = value => typeof value === 'string' && value.trim().length > 0;
const positiveInteger = value => Number.isSafeInteger(value) && value > 0;
const integer = { type: 'integer' };
const answerFormats = new Map([
  ['alternative', { field: 'alternativeId', property: { type: 'string' }, valid: isText }],
  ['integer', { field: 'value', property: integer, valid: Number.isSafeInteger }],
  ['allocation', {
    field: 'values', property: { type: 'array', items: integer },
    valid: value => Array.isArray(value) && value.every(Number.isSafeInteger),
  }],
]);

export function modelDecisionKey(decision) {
  const { gameId, seatId, revision, questionId } = decision?.key ?? {};
  if (!isText(gameId) || !isText(seatId) || !positiveInteger(revision) || !positiveInteger(questionId)) return null;
  return { gameId, seatId, revision, questionId };
}

export function modelAnswerSchema(kind) {
  const format = answerFormats.get(kind);
  if (!format) return null;
  const { field, property } = format;
  return {
    name: `nexus_decision_${kind}`,
    strict: true,
    schema: {
      type: 'object', properties: { [field]: structuredClone(property) },
      required: [field], additionalProperties: false,
    },
  };
}

export function parseModelAnswer(text, kind, key) {
  if (!isText(text)) return null;
  let result;
  try {
    result = JSON.parse(text);
  } catch {
    return null;
  }
  const { field, valid } = answerFormats.get(kind);
  if (!isRecord(result) || Object.keys(result).length !== 1 || !Object.hasOwn(result, field) ||
      !valid(result[field])) return null;
  return { key, [field]: result[field] };
}

// Keep strategic metadata out of the answer validated and sent to Nexus.
export function pilotFormat(kind, match) {
  const format = modelAnswerSchema(kind);
  if (!format || !['opening', 'review'].includes(match?.update)) return format;
  const seat = { type: 'string', enum: ['?', ...match.active] };
  const properties = {
    ...(match.update === 'opening' ? { profile: { type: 'string' } } : {}),
    leader: seat, behind: seat, focus: seat, objective: { type: 'string' },
  };
  format.schema.properties.strategy = {
    type: 'object', properties, required: Object.keys(properties), additionalProperties: false,
  };
  format.schema.required.push('strategy');
  return format;
}

export function parsePilotResult(text, kind, key, format) {
  let data;
  try { data = JSON.parse(text); } catch { return null; }
  if (!isRecord(data)) return null;
  const spec = format.schema.properties.strategy;
  let note;
  if (spec) {
    const candidate = data.strategy;
    delete data.strategy;
    // A malformed memo must neither poison memory nor discard an otherwise legal play.
    if (isRecord(candidate) && Object.keys(candidate).length === spec.required.length &&
        spec.required.every(k => isText(candidate[k]) && candidate[k].length <= 400 &&
          (!spec.properties[k].enum || spec.properties[k].enum.includes(candidate[k])))) {
      note = candidate;
    }
  }
  const answer = parseModelAnswer(JSON.stringify(data), kind, key);
  return answer && (note ? { answer, note } : { answer });
}
