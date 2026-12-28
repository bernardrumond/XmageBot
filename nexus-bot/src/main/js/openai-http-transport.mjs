// A fonte de credencial é injetada; não lê variáveis de ambiente nem registra a chave.
// O chamador deve obter a chave por um canal privado e mantê-la apenas em memória.
export function createOpenAITransport({ getKey, fetchImpl = globalThis.fetch } = {}) {
  if (typeof getKey !== 'function' || typeof fetchImpl !== 'function') {
    throw new TypeError('Transporte sem fonte de credencial ou fetch.');
  }
  return async (body, { signal } = {}) => {
    const key = await getKey();
    if (typeof key !== 'string' || !/^[\x21-\x7e]{1,2560}$/.test(key)) {
      throw new Error('Credencial indisponível.');
    }
    return fetchImpl('https://api.openai.com/v1/responses', {
      method: 'POST', redirect: 'error', signal,
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  };
}
