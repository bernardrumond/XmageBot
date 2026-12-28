const messages = {
  access_denied: 'A OpenAI recusou o acesso ao plano ou modelo selecionado.',
  cancelled: 'A operação do ChatGPT foi cancelada.',
  confirmation_required: 'Confirme que o Nexus Bot está limitado à franquia incluída em https://chatgpt.com/settings/usage.',
  identity_invalid: 'A identidade retornada pelo ChatGPT não pôde ser verificada.',
  incomplete: 'A resposta do ChatGPT terminou sem confirmação de conclusão.',
  invalid_key: 'A sessão do ChatGPT expirou ou foi revogada. Use Entrar com ChatGPT.',
  invalid_request: 'A configuração ou a decisão do ChatGPT é inválida.',
  invalid_response: 'A resposta do ChatGPT não segue o formato esperado.',
  study_too_large: 'O estudo excedeu o limite de 16 MiB de transmissão ou 1 MiB de texto final. O guia anterior foi preservado.',
  study_stream_invalid: 'O ChatGPT enviou uma transmissão de estudo inválida. Nenhum guia foi substituído.',
  study_json_invalid: 'O ChatGPT concluiu o estudo, mas o guia recebido não é um JSON válido. Nenhum guia foi substituído.',
  effort_unavailable: 'Este esforço não está disponível para o modelo. Atualize o catálogo na janela.',
  model_unavailable: 'O modelo selecionado não está no catálogo desta conta ChatGPT.',
  plan_disabled: 'A conta selecionada não autorizou o Nexus a usar o plano ChatGPT.',
  profile_not_found: 'A conta ChatGPT selecionada não foi encontrada.',
  quota_exhausted: 'O limite de uso do ChatGPT foi atingido. Gerencie o uso em https://chatgpt.com/settings/usage.',
  rate_limited: 'O ChatGPT limitou as consultas. Consulte https://chatgpt.com/settings/usage.',
  refusal: 'O modelo do ChatGPT recusou a solicitação.',
  request_rejected: 'A OpenAI rejeitou a requisição do ChatGPT.',
  sign_in_failed: 'A autorização do ChatGPT não foi concluída.',
  sign_in_timeout: 'O prazo para concluir a autorização do ChatGPT terminou.',
  storage_busy: 'Outro processo Nexus já está usando a configuração do ChatGPT.',
  storage_failed: 'O armazenamento protegido do ChatGPT está indisponível no Windows.',
  unsupported_capability: 'O plano ChatGPT recusou um recurso usado pela consulta.',
  unavailable: 'O serviço do ChatGPT está temporariamente indisponível.',
};

export class ChatGPTPlanError extends Error {
  constructor(code, details = {}) {
    super(messages[code] ?? messages.request_rejected);
    this.name = 'ChatGPTPlanError';
    this.code = code;
    Object.assign(this, details);
  }
}
