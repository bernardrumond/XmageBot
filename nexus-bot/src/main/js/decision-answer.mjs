import { isDeepStrictEqual } from 'node:util';

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const int32 = value => Number.isInteger(value) && value >= -2_147_483_648 && value <= 2_147_483_647;
const within = (value, limits) => value >= limits.min && value <= limits.max;

function exactFields(response, field) {
  if (Object.keys(response).length !== 2 || !Object.hasOwn(response, 'key') ||
      !Object.hasOwn(response, field)) throw new Error('Formato de resposta inválido.');
}

function alternativeCommand({ alternatives }, response) {
  exactFields(response, 'alternativeId');
  const option = alternatives.find(({ id }) => id === response.alternativeId);
  if (!option) throw new Error('A alternativa não foi oferecida na pergunta atual.');
  switch (option.kind) {
    case 'boolean': return ['sendPlayerBoolean', option.value];
    case 'done': return ['sendPlayerBoolean', false];
    case 'pile': return ['sendPlayerBoolean', option.value === 1];
    case 'special': return ['sendPlayerString', 'special'];
    case 'choice': return ['sendPlayerString', option.value];
    case 'target':
    case 'object':
    case 'ability':
      if (!uuid.test(option.value)) throw new Error('Identificador de opção incompatível com a ponte.');
      return ['sendPlayerUUID', option.value];
    default: throw new Error('Tipo de alternativa sem envio disponível.');
  }
}

export function decisionCommand(decision, response) {
  if (!response || !isDeepStrictEqual(response.key, decision.key)) {
    throw new Error('A resposta não corresponde à pergunta atual do assento.');
  }
  let command;
  switch (decision.answer) {
    case 'alternative':
      command = alternativeCommand(decision, response);
      break;
    case 'integer':
      exactFields(response, 'value');
      if (!int32(response.value) || !within(response.value, decision.limits)) {
        throw new Error('Quantidade fora dos limites da pergunta.');
      }
      command = ['sendPlayerInteger', response.value];
      break;
    case 'allocation': {
      exactFields(response, 'values');
      const { values } = response;
      if (!Array.isArray(values) || values.length !== decision.parts.length ||
          !decision.parts.every((part, i) => int32(values[i]) && within(values[i], part))) {
        throw new Error('Parcelas fora dos limites da distribuição.');
      }
      const total = values.reduce((sum, value) => sum + value, 0);
      if (!int32(total) || !within(total, decision.limits)) {
        throw new Error('Total fora dos limites da distribuição.');
      }
      command = ['sendPlayerString', values.join(' ')];
      break;
    }
    default: throw new Error('Pergunta sem resposta disponível no contrato.');
  }
  const [action, value] = command;
  return { action, args: { gameId: decision.key.gameId, value } };
}
