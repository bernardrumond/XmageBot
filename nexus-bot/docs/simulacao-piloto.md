# Simulação local do piloto

O controlador cria um planejador independente por assento. A simulação roda no computador antes das decisões estratégicas de prioridade, combate, alvos e respostas à pilha. Decisões obrigatórias e operações simples continuam locais. O modelo recebe um resumo e escolhe uma alternativa permitida pelo Nexus. Uma previsão não equivale a um comando e nenhuma linha futura é executada em lote.

## As cinco melhorias

1. **Mana.** [turn-mana.mjs](../src/main/js/turn-mana.mjs) representa escolhas de cor, produção simultânea, reserva flutuante, fontes viradas, enjoo de invocação informado e filtros que precisam de uma mana inicial. Compara custos genéricos e símbolos coloridos em conjunto. Uma fonte não pode ser usada duas vezes. Para manter a latência baixa, considera até 48 fontes e limita o conjunto de combinações de mana por etapa. A análise de uma linha não implica que a reserva flutuante persista depois do fim da etapa.
2. **Combate.** [combat-forecast.mjs](../src/main/js/combat-forecast.mjs) compara manter defesa, atacar com parte da mesa e atacar com todos. Estima bloqueios, perdas, dano, vínculo com a vida e o maior contra-ataque individual, incluindo terceiros. Considera voar, alcance, vigilância, ameaça, atropelar, iniciativa, golpe duplo, indestrutível, toque mortífero e dano de comandante já registrado. Mantém até 14 distribuições parciais de bloqueadores, com busca mais curta em mesas largas. Na defesa, uma escolha de bloqueador aceita pode dispensar outra consulta se a simulação repetir o mesmo par e o Nexus oferecer o atacante na nova pergunta.
3. **Memória pública.** [table-memory.mjs](../src/main/js/table-memory.mjs) observa mudanças públicas de campo, zona de comando, pilha, cemitério e exílio por jogador. Registra evidências de interação por nome sem duplicar uma anulação que saiu da pilha para o cemitério. Identifica os cinco comandantes estudados e indícios de controle. Usa o catálogo local para a identidade de cor do comandante quando disponível. Não consulta mãos rivais, ordem de bibliotecas, cartas ocultas ou arquivos de outros decks. A memória dura uma sessão.
4. **Risco de respostas.** O piloto considera mana aberta, azul disponível, tamanho da mão, identidade de cor, interações vistas e algumas habilidades públicas. As notas de 0 a 3 ordenam risco de anulação, remoção e proteção. São heurísticas. Uma resposta gratuita observada ainda pesa com terrenos virados, mas não prova que a carta esteja na mão. Uma carta observada no cemitério indica o perfil do baralho, não sua disponibilidade atual.
5. **Sequências.** [turn-planner.mjs](../src/main/js/turn-planner.mjs) testa até três ações, incluindo terreno, desenvolvimento, aceleração incolor simples, custo adicional observado do comandante, impostos simples e mana de resposta. As linhas comparam resolução, interrupção inimiga e proteção própria. Se uma anulação cortar a aceleração, o simulador reavalia quais ações ainda cabem. O resumo destaca até duas primeiras jogadas diferentes, possíveis ativações e a opção de segurar uma resposta. O modelo reavalia a cada pergunta. A capacidade de pagar uma mágica é apenas uma das condições de legalidade.

## Exemplo

Com duas Island, uma Forest na mão, uma criatura de custo verde e Counterspell, o piloto considera baixar a Forest, jogar a criatura e manter duas azuis. Se um adversário demonstra capacidade de anulação, a simulação também avalia o resultado sem a criatura e a possibilidade de gastar as duas azuis para defendê-la. A reserva é estimada para a linha atual. O cálculo local de pagamento também compara as fontes na última unidade de mana para preservar uma resposta viável.

## Economia e medição

Não há chamada extra ao provedor para simular. O piloto usa identificadores curtos, agrupa permanentes idênticas mantendo os IDs, transmite alternativas compactas e reduz repetições de histórico e guia. A avaliação estratégica textual é solicitada na abertura, a cada novo turno e em situações críticas específicas. O evento simulation registra o número de cenários, adversários e o indicador de combate sem registrar nomes de cartas da mão. model_usage continua sendo a referência para consumo real.

O replay offline reconstruiu as 449 perguntas com telemetria das duas partidas longas de 27/12/2026. A comparação aplica a serialização anterior e a nova a estados reconstruídos, com as avaliações históricas. Mede o tamanho do JSON de entrada do piloto antes do transporte. Não inclui instruções fixas, esquema, diferenças do WebSocket, respostas, cache ou o histórico contabilizado pelo provedor.

| Log | Perguntas | Caracteres antes | Caracteres depois | Consultas com simulação de combate |
|---|---:|---:|---:|---:|
| 26352 | 229 | 3.440.464 | 2.537.788 | 37 |
| 10576 | 220 | 3.379.300 | 2.492.649 | 30 |
| Total | 449 | 6.819.764 | 5.030.437 | 67 |

Redução de 26,24% no tamanho do JSON reconstruído. O efeito em tokens faturados e na qualidade de jogo ainda depende de partidas reais. O replay usa as decisões gravadas em vez de gerar um novo jogo. A [auditoria histórica](analise-27-12.md) foi corrigida quanto ao controlador de Eldrazi Monument no turno 27.

## Limites

A busca é aproximada e limitada ao estado visível. Textos especiais, custos alternativos, X, restrições, mana tribal ou variável, cópias, efeitos contínuos, múltiplas respostas encadeadas, proteção e gatilhos de combate complexos podem exigir avaliação do modelo ou uma nova pergunta do servidor. O simulador não implementa integralmente as regras de Magic e não prevê compras ocultas. Uma linha com custo não reconhecido fica para avaliação do modelo. O contrato e a validação do Nexus continuam responsáveis pela jogada real.

Os testes locais estão em [turn-planner.test.mjs](../tests/turn-planner.test.mjs) e [forced-decision.test.mjs](../tests/forced-decision.test.mjs). [forecast-replay.mjs](../tests/forecast-replay.mjs) depende dos dois logs, dos guias salvos e das listas locais de Adeline e Yuriko. [replay-27-12.mjs](../tests/replay-27-12.mjs) cobre também os problemas anteriores de pagamento, busca e prioridade.
