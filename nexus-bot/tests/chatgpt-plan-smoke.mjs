import { withChatGPTPlanSession } from '../src/main/js/chatgpt-plan-session.mjs';
import { ChatGPTPlanDecisionClient } from '../src/main/js/chatgpt-plan-decision-client.mjs';

if (!process.argv.includes('--included-usage-only')) {
  console.error('Confirme primeiro que o uso de créditos por aplicativos está desativado.');
  process.exit(1);
}
try {
  await withChatGPTPlanSession(async session => {
    const access = session.useProfile(1, { includedUsageOnly: true });
    const client = new ChatGPTPlanDecisionClient({ access, model: 'gpt-6.2-sol', gameId: 'teste-local' });
    const decision = { key: { gameId: 'teste-local', seatId: 'bot', revision: 1, questionId: 1 },
      answer: 'alternative', question: 'Manter esta mão inicial com três terrenos e quatro mágicas ou fazer mulligan?',
      alternatives: [{ id: 'manter', label: 'Manter' }, { id: 'mulligan', label: 'Mulligan' }] };
    const result = await client.decide({ decision, context: { format: 'Commander', hand: ['terreno', 'terreno', 'terreno', 'magica', 'magica', 'magica', 'magica'] }, signal: AbortSignal.timeout(120_000) });
    if (!decision.alternatives.some(item => item.id === result.answer.alternativeId)) throw new Error('Resposta fora das opções.');
    console.log(`Decisão fictícia válida: ${result.answer.alternativeId}. Modelo: gpt-6.2-sol.`);
  });
} catch (error) {
  console.error(`Teste não concluído: ${error.code ?? 'erro'}${error.status ? ` (HTTP ${error.status})` : ''}${error.param ? `; parâmetro ${error.param}` : ''}.`);
  process.exitCode = 1;
}
