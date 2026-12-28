# Nexus Bot

Projeto do aplicativo auxiliar para partidas privadas de Commander no XMage Nexus.

O iniciador oferece ChatGPT, Gemini pelo Antigravity, Kimi, Claude e serviços que implementam OpenAI Chat Completions. Cada aba pode usar uma conta de API, provedor e modelo próprios para estudar o deck e pilotar o assento. O [guia de instalação do Windows](docs/instalacao-windows.md) acompanha o ZIP gerado por `nexus-bot/package-windows.ps1` em `nexus-bot/dist/NexusBot-Windows.zip`.

- `src/main/java/` contém o código Java do auxiliar.
- `src/main/js/` contém o cliente de partida e a validação local de decks.
- `tests/` contém os testes de compilação e as provas com o servidor local.
- `docs/evidencias/` contém os resultados verificados de cada tarefa.
- `build/` contém os artefatos gerados localmente.

## Compilar e testar no Windows

Pré-requisitos verificados: PowerShell 7 e Eclipse Temurin JDK 17.0.20.1+1, com `java`, `javac` e `jar` do mesmo JDK no PATH. Use a mesma versão do JDK para obter o mesmo JAR byte a byte. A compilação usa UTF-8, gera classes para Java 17 e fixa a ordem e os horários das entradas do JAR. O projeto usa apenas a biblioteca padrão do Java.

No PowerShell 7, a partir da pasta raiz do projeto, execute:

```powershell
.\nexus-bot\build.ps1
java -jar .\nexus-bot\build\nexus-bot.jar
```

O script compila e executa o teste de inicialização antes de publicar o JAR em `build/nexus-bot.jar`. A execução do JAR imprime `Nexus Bot`. A compilação e o teste funcionam offline.

## Validar um deck

Com o Nexus e seu servidor local em execução, use Node.js 24 a partir da raiz do projeto.

```powershell
node .\nexus-bot\src\main\js\validar-deck.mjs .\decks\jodah-caos.txt
```

O importador lê texto UTF-8 com uma entrada `quantidade nome` por linha. A primeira entrada indica o comandante. Para declarar dois comandantes, use seções `Commander` e `Deck`. Para especificar a edição, informe também o número de coleção, por exemplo `1 Jodah, Archmage Eternal (DOM) 198`. Quando a edição é omitida, vale a impressão que a ponte resolve pelo nome. O auxiliar consulta o catálogo e o validador Commander da ponte antes de ocupar a vaga. As listas são abertas somente para leitura.

## Segredos locais

Com o JAR compilado, os comandos abaixo gerenciam a chave de API no Gerenciador de Credenciais do Windows, sob o nome `NexusBot/OpenAI/APIKey`. A credencial pertence à conta Windows que executou o auxiliar e persiste nesta máquina.

```powershell
java -jar .\nexus-bot\build\nexus-bot.jar chave salvar
java -jar .\nexus-bot\build\nexus-bot.jar chave status
java -jar .\nexus-bot\build\nexus-bot.jar chave apagar
```

`chave salvar` solicita a chave sem eco em um terminal interativo e substitui o valor anterior. `chave status` informa se a chave existe. `chave apagar` remove a credencial. O auxiliar usa o Windows PowerShell incluído no sistema para acessar o Gerenciador de Credenciais.

O teste de credenciais usa chaves fictícias geradas em memória e um nome exclusivo. Após compilar, execute `./nexus-bot/tests/CredentialStoreTest.ps1` em uma sessão local do Windows.

## Usar Groq Free com Luna

Com o assento conectado à partida, configure o [controlador Luna](src/main/js/luna-controller.mjs) com `provider: 'groq'`, `freePlanConfirmed: true` e `getKey`, uma função que fornece a chave da organização Free por um canal privado. A confirmação vem do painel da organização. O endpoint de inferência usa o plano associado à chave. O modelo é `openai/gpt-oss-20b`, com esforço `low` e limite de saída de 512 tokens por padrão.

A consulta leva a pergunta atual e o contexto filtrado do próprio assento, sujeito aos [controles de dados do Groq](https://console.groq.com/docs/your-data). O modelo devolve apenas o campo da resposta. O Nexus valida a escolha e o estado atual antes de emitir um comando. A intervenção manual é a política padrão de falha. Cada pergunta estratégica gera no máximo uma consulta ao Groq.

A cota local compartilha entre partidas do mesmo processo os limites padrão do modelo no Free. São 10 requisições e 8 mil tokens por minuto, e 100 requisições e 200 mil tokens por dia. O Groq mede o consumo da organização e aplica os limites da conta. Um HTTP 429 também suspende novas chamadas no processo pelo prazo indicado pelo servidor. [Limites do Groq](https://console.groq.com/docs/rate-limits)

Cada execução abaixo pede a chave no terminal sem eco e usa uma única consulta. Com o Nexus local em execução, `--nexus` cria uma mesa privada temporária com dois assentos e um deck de teste, consulta um mulligan e encerra a mesa. O relatório contém o aceite e as métricas, sem registrar o contexto enviado.

```powershell
python .\nexus-bot\tests\groq-smoke.py --free
python .\nexus-bot\tests\groq-smoke.py --free --nexus
```

## Ensinar a IA

O [Iniciar Bots.cmd](../Iniciar%20Bots.cmd) prepara o deck sem pedir mesa ou senha. O estudo requer o Nexus com o servidor local em execução, JDK 17, Node.js 24 e uma conexão com o provedor escolhido na aba. A aba do bot oferece **Outro arquivo**, **Modelo de estudo**, **Ensinar a IA** e **Ver guia**. O modelo de estudo é independente do **Modelo piloto**.

Com o uso do provedor autorizado, **Ensinar a IA** valida a lista no formato selecionado e usa as classes de cartas da ponte local do Nexus. O [prompt de estudo](src/main/js/deck-guide.mjs) envia ao provedor as entradas, regras e três mãos sorteadas com compras hipotéticas. O modelo compara jogadas e interrupções em cenários teóricos.

Cada lista tem um guia compartilhado localmente em `nexus-bot/guides`. **Ver guia** funciona offline. Um novo estudo válido substitui o anterior. Trocar carta, quantidade, edição ou comandante exige novo estudo. Reordenar o deck mantendo os comandantes e renomear o arquivo preserva o guia. Antes de ocupar vagas, o iniciador verifica todas as listas. Os pilotos ChatGPT e Gemini conservam o guia localmente. Acima de 3.200 caracteres, a abertura envia o plano condensado, as instruções de mulligan e trechos relevantes ao estado atual. Guias pequenos podem ir inteiros na abertura. O histórico enviado inclui a avaliação mais recente e até seis ações compactadas. [Simulação local, economia e limites](docs/simulacao-piloto.md)

O modelo reavalia a mesa a cada decisão. Na primeira consulta de cada turno e em mudanças de prioridade com pilha ocupada e um jogador ativo com até cinco de vida, também devolve um objetivo curto, quem está à frente, quem está atrás e o foco. Pode indicar incerteza com `?`. O piloto guarda até três avaliações locais e transmite a mais recente. O registro `strategy` no log inclui a correspondência entre identificadores dos jogadores e rótulos de assento. Só decisões confirmadas pelo Nexus atualizam a memória. Uma avaliação inválida é descartada sem perder uma escolha legal. A memória fica no processo e não é restaurada após reinício.

O piloto usa referências curtas e estáveis para as cartas e os jogadores durante a partida. Após a leitura inicial, cada consulta leva um trecho de até 1.500 caracteres sobre a fase, as cartas e a linha de jogo mais relevante, além da memória estratégica. O controlador restaura os identificadores originais antes de validar e enviar a ação. O log completo das salas hospedadas conserva os eventos da ponte com os identificadores originais.

O evento `model_usage` registra por bot e pergunta os contadores de entrada, saída, total e cache disponíveis na resposta do provedor. Um campo `null` indica ausência de medição. Uma consulta interrompida pode não produzir evento. Os tokens em cache fazem parte da entrada e não devem ser somados novamente.

O executor antigo de duelos também exige o guia e o Groq recebe o resumo.

## Jogar o ensaio de Commander com Groq Free

No Nexus conectado ao servidor local, crie a mesa privada `T31 Groq Free`, em Commander 1x1, e deixe a segunda vaga como **Humano**. O assento do auxiliar usa `mono-verde-simples.txt`. A lista também serve para a partida espelhada no Nexus.

Depois de confirmar o plano da organização da chave no painel do Groq, abra a janela do ensaio a partir da raiz do projeto. Os campos da chave e da senha da mesa ficam mascarados.

```powershell
python .\nexus-bot\tests\groq-duel-gui.py --table 'T31 Groq Free'
```

Quando o Nexus mostrar 2/2, clique em **Iniciar Partida** e jogue pela interface. O bot usa decisões forçadas e toma decisões estratégicas no Groq quando a cota permite. Quando a consulta falha ou ficaria fora da cota, usa a estratégia local do baralho de teste para perguntas conhecidas. Se o bot pausar, a janela mostra o motivo e oferece intervenção quando houver uma escolha identificável e validável. Selecione ou digite a resposta explicitamente. O bot retoma após a aceitação da ponte. O relógio do servidor pode continuar correndo durante a pausa.

O relatório em `build/t31-*.json` registra o placar, a duração, a origem das decisões aceitas, chamadas, tokens confirmados, latência, falhas, pausas e quantas intervenções foram aceitas. A janela envia as credenciais pelo canal privado do subprocesso. Chave, senha, opções e respostas ficam fora do relatório. O executor de terminal `groq-duel.py` continua disponível para observação, com espera pelo resultado após uma pausa. A validação com um jogador no Nexus acompanha esse relatório em [T31](docs/evidencias/T31.md).

## Usar a franquia do ChatGPT no Nexus

`Entrar com ChatGPT` usa a autorização oficial para projetos pessoais executados localmente. O Nexus Bot abre o navegador padrão do Windows para você escolher a conta e autorizar o uso do plano. As sessões ficam separadas por conta e são cifradas pelo DPAPI do usuário Windows em `%LOCALAPPDATA%\NexusBot\chatgpt-plan.dpapi`. [Fluxo oficial](https://developers.openai.com/siwc/token-sharing-open-source/sign-in)

Na raiz do projeto, com Node.js 24 e PowerShell no Windows, use os comandos de conta.

```powershell
node .\nexus-bot\src\main\js\chatgpt-plan.mjs entrar
node .\nexus-bot\src\main\js\chatgpt-plan.mjs contas
```

Para usar somente a franquia incluída, confira a conta selecionada e os limites do Nexus Bot em [Configurações → Uso](https://chatgpt.com/settings/usage). Em uma conta pessoal, mantenha desativado o uso de créditos por apps. Em um workspace Business Standard ou Premium, um limite do app inferior a 100% bloqueia o uso dos créditos do workspace. Contas que usam exclusivamente créditos ficam fora desse modo de uso. A opção `--included-usage-only` confirma a configuração que você verificou. O Nexus Bot depende dos limites aplicados pelo ChatGPT. [Limites e créditos por app](https://help.openai.com/en/articles/20001542-using-your-chatgpt-plan-in-other-apps-and-sites)

Consulte o catálogo da conta. Troque `1` pelo número exibido no comando `contas` e `MODELO_DO_CATALOGO` por um identificador devolvido pelo catálogo. A janela verifica a presença do modelo na conta antes de entrar na mesa. [Catálogo do plano ChatGPT](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference)

```powershell
node .\nexus-bot\src\main\js\chatgpt-plan.mjs modelos 1 --included-usage-only
python .\nexus-bot\tests\groq-duel-gui.py --chatgpt-plan --profile 1 --model 'MODELO_DO_CATALOGO' --table 'Minha mesa privada'
```

Crie a mesa privada de Commander 1x1 no Nexus com a segunda vaga como **Humano**. A janela pede a senha da mesa e a confirmação de franquia. Quando o bot entrar e o Nexus mostrar 2/2, inicie a partida. Em cada pergunta estratégica, o bot faz até uma consulta com o contexto filtrado do assento. O Nexus valida as respostas antes de jogá-las. Se a franquia esgotar, o bot bloqueia novas consultas do ChatGPT durante a partida e usa as decisões locais disponíveis ou pede intervenção. O relatório registra o provedor, o modelo, o número de consultas e as decisões aceitas. [Erros e recuperação](https://developers.openai.com/siwc/token-sharing-open-source/errors-and-recovery)

`entrar 1` reutiliza a inscrição da conta 1. `autorizar 1` pede de novo a permissão de uso do plano. `sair 1` encerra a sessão, tenta revogar o acesso renovável e mantém a inscrição para outro login. A conexão pode ser removida em **Segurança e login** nas configurações do ChatGPT. [Gerenciamento de conexões](https://help.openai.com/en/articles/20001542-using-your-chatgpt-plan-in-other-apps-and-sites)

Os testes offline incluem login OAuth simulado, rotação de tokens, armazenamento DPAPI com dados fictícios, catálogo, limites de uso e decisões no controlador. O login real e o acesso da sua conta aos modelos dependem da validação no navegador.

## Iniciador dos bots de Commander

O ponto de entrada permanente é [Iniciar Bots.cmd](../Iniciar%20Bots.cmd), na raiz do projeto. Preserve esse nome e caminho nas atualizações. O arquivo usa a pasta em que está e carrega a interface atual diretamente. O teste `tests/test_launcher.py` verifica esse vínculo.

A janela permite escolher de 1 a 7 bots conforme as vagas do Nexus. Com um bot, o padrão é Commander 1x1 e também é possível marcar Free For All. Com dois ou mais, use uma mesa privada Commander Free For All. Reserve uma vaga de Humano por bot, além dos jogadores humanos. Free For All requer pelo menos três jogadores.

Cada aba tem nome, modelo e deck próprios. A lista de decks lê arquivos .txt de `decks` e `nexus-bot/decks` sempre que o menu abre. A opção **Outro arquivo** permite escolher um arquivo externo. Cada lista precisa de um guia válido. O Nexus valida cada deck ao entrar. Informe mesa e senha, confirme a franquia e clique em **Conectar à mesa**. Inicie a partida no Nexus com todas as vagas preenchidas. A aba sinaliza pausas para escolhas manuais. O relógio pode continuar correndo.

Os bots ChatGPT compartilham a inscrição da conta 1 e sua franquia. Cada piloto tem sessão Nexus, visão do assento, controlador e histórico próprios. Durante a partida, cada modelo recebe a visão filtrada do assento e orientações do próprio deck. A integração com o ChatGPT não usa histórico persistente da API. A cota e os limites pertencem à conta e podem ser atingidos mais rápido com vários bots. Feche uma execução anterior do bot após sua partida terminar antes de iniciar outra, porque o armazenamento de sessão do ChatGPT é protegido por um bloqueio exclusivo. Os decks alternativos e o multijogador usam intervenção manual quando não houver resposta validada e a estratégia local do guia estiver indisponível.

### ChatGPT e Gemini na mesma mesa

Cada aba tem um campo **Provedor do piloto**. Em uma mesa particular de três jogadores, um assento pode usar **ChatGPT** e outro **Gemini (Antigravity)**. O modelo inicial do Gemini é `gemini-helium-low`. Os dois pilotos podem aproveitar os guias já salvos.

O Gemini usa a CLI oficial do Antigravity, instalada no local padrão do Windows, com login na conta Google pessoal via `agy login`. A caixa do Antigravity autoriza usar a franquia e, em conta elegível, os créditos existentes após esgotar a cota. A caixa do ChatGPT confirma o uso exclusivo da franquia incluída. Cada bot Gemini mantém uma conversa própria na CLI durante a partida. A primeira consulta inicia a sessão e as demais reutilizam a mesma conexão. O bot envia a pergunta e a visão filtrada do assento a cada decisão. A CLI pode manter histórico local das conversas. No iniciador, escolha HTTP ou WebSocket em **Conexão ChatGPT**. O padrão é HTTP. Ao selecionar WebSocket, cada bot ChatGPT usa uma conexão própria e continua a conversa por até 6 decisões aceitas. São enviadas alterações dos campos da mesa desde a última decisão aceita. Depois de uma interrupção ou rotação, a próxima consulta envia novamente a visão completa, o plano e as avaliações armazenadas localmente. A abertura usa o guia compacto nas listas com estudos longos. Após a criação do perfil, as reconstruções usam o plano central e as orientações da fase. O serviço pode contabilizar o histórico acumulado em cada resposta, aumentando o consumo. O registro de eventos da partida continua completo. Os outros executores ChatGPT mantêm as consultas HTTP. [CLI do Antigravity](https://antigravity.google/docs/cli/headless/) · [Planos e créditos](https://antigravity.google/docs/plans/) · [Histórico no Entrar com ChatGPT](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations)

No ensaio local com os provedores reais, o Nexus aceitou uma decisão de `gpt-6-luna` e uma de `gemini-helium-low` na mesma mesa privada de três assentos. O ensaio encerrou após os dois aceites e confirmou a limpeza da mesa. Os testes simulados verificam o isolamento das mãos.

O ensaio misto cria uma mesa privada temporária, pilota dois assentos e encerra depois da primeira decisão aceita de cada provedor. Ele também encerra por prazo se faltar uma das respostas.

```powershell
node .\nexus-bot\tests\mixed-providers-live.mjs --confirm-existing-allowances
```

```powershell
node --test 'nexus-bot/tests/*.test.mjs'
```


## Decisões sem progresso

O controlador interpreta o texto visível das habilidades do objeto oferecido pelo Nexus. Quando falta esse texto, consulta o catálogo Oracle local já carregado para a partida. O catálogo não substitui o estado atual do jogo. O bot distingue o custo à esquerda dos dois-pontos da produção à direita. Para custos simples escolhe entre fontes oferecidas e preserva habilidades alternativas. Custos condicionais, híbridos e efeitos ambíguos podem exigir decisão do modelo.

Cada assento mantém até 64 situações da etapa atual em memória. O controle compara custos, opções, alvos, recursos, zonas e combate. Uma cobrança repetida sem progresso permite cancelar o pagamento. Outras repetições levam a passar, concluir ou cancelar quando a alternativa estiver disponível. Se não houver saída segura ou a própria saída se repetir, o bot pausa com o código `no_progress`. O log registra o método e a ação de recuperação. A memória de comparação fica no processo, sem gravar mãos no log.

## Biblioteca do XMage Nexus

O iniciador consulta a biblioteca local do perfil padrão do XMage Nexus no Windows ao abrir e ao expandir o menu Deck. As listas de Commander com 100 cartas e comandante identificado aparecem com o prefixo **XMage**. Antes do estudo e da conexão, a janela verifica alterações na biblioteca. A descoberta não usa a franquia e não inicia treinamento.

A leitura usa o formato IndexedDB da instalação local, em modo somente leitura. As cópias de trabalho ficam em `nexus-bot/build/xmage-decks`. Um deck removido do Nexus sai do menu na atualização seguinte. O formato interno pode mudar em versões futuras do Nexus. Arquivos locais e a opção **Outro arquivo** continuam disponíveis.

## Esforço de raciocínio por bot

Cada aba tem dois pares independentes de modelo e esforço. O piloto começa em Baixo e o estudo em Médio quando disponíveis. A janela consulta o catálogo da conta 1 na abertura e pelo botão **Atualizar modelos**. Só aparecem modelos com níveis informados. Ao trocar o modelo, a janela mantém o nível compatível ou usa o padrão da função, recorrendo ao primeiro nível disponível se necessário.

A conexão valida todos os pares antes de ocupar vagas. O esforço do piloto não altera o guia salvo. O esforço do estudo vale para a próxima geração concluída e fica registrado no guia daquele deck, compartilhado pelos bots que usam a mesma lista. **Ver guia** continua disponível offline. O limite de consulta por decisão permanece em dez segundos, sujeito ao relógio da mesa. Níveis maiores podem aumentar a latência e o consumo da franquia.
## Análise e montagem local

O botão **Analisar lista** calcula a curva e a distribuição de terrenos na abertura de sete. Dispensa guia, servidor e chamada ao modelo. A aba **Ver guia** continua dedicada ao estudo já salvo. As cinco listas experimentais estão em [variantes](docs/variantes/). O Nexus valida a lista ao ensinar e uma variante exige guia próprio.

O montador de linha de comando recebe o original, um arquivo novo e pares de nomes de cartas que saem e entram. Preserva a edição das cartas mantidas, recusa sobrescrita e verifica as adições pelo catálogo local de Commander. A verificação é conservadora sobre cópias adicionais de cartas não básicas. A validação final das edições e do formato pertence ao Nexus.

```powershell
node src/main/js/montar-deck.mjs decks/adeline-humanos.txt
node src/main/js/montar-deck.mjs decks/adeline-humanos.txt minha-variante.txt "Darien, King of Kjeldor" "Thraben Inspector"
python tests/audit-matches.py
node tests/replay-27-12.mjs
```

A auditoria lê os arquivos locais. O replay usa três arquivos específicos de 27/12/2026 e verifica 19 decisões históricas sem acessar o serviço. [Análise das partidas e das variantes](docs/analise-27-12.md)
