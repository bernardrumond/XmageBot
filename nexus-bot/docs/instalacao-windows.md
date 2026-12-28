# Nexus Bot para Windows

Nexus Bot pilota decks de Commander em mesas privadas do XMage Nexus. Cada vaga do bot pode usar um modelo e um provedor diferentes.

## Instalação

Execute **NexusBot-Setup.exe** para instalar o aplicativo na sua conta do Windows e criar um atalho no menu Iniciar. Para usar o ZIP portátil, extraia todo o conteúdo e abra **Iniciar Bots.cmd**. Os dois pacotes incluem a dependência Node.js do bot.

Você precisa do XMage Nexus com o servidor local ativo, Node.js 24 ou superior, Python 3.10 ou superior com Tcl/Tk e JDK 17 ou superior. Os comandos `node`, `python`, `java` e `javac` devem estar no PATH.

O aplicativo inicia em inglês. Em **Settings → App language**, escolha **Português** para mudar a interface e salvar a preferência.

## Conectar um provedor

Em cada aba, escolha o **Provedor do bot**. O estudo usa o provedor da mesma aba e pode usar um modelo diferente. Nos campos editáveis, deixe **Modelo de estudo** vazio para usar o modelo do piloto.

| Provedor | Como conectar |
| --- | --- |
| ChatGPT | Clique em **Entrar com ChatGPT** e conclua a autorização no navegador. Confira o uso exclusivo da franquia incluída e marque a caixa correspondente. [Gerenciar uso do plano](https://chatgpt.com/settings/usage) |
| Gemini (Antigravity) | Instale a CLI oficial, execute `agy login` no terminal e use **Testar conexão** na aba. Marque a autorização do Antigravity antes do estudo ou da partida. [Documentação da CLI](https://antigravity.google/docs/cli/headless/) |
| Kimi (API) | Informe sua chave da plataforma Kimi, o modelo e a URL base da sua conta. O padrão é a plataforma internacional. [Chaves e modelos do Kimi](https://www.kimi.ai/resources/model-api) |
| Claude (API) | Informe uma chave de desenvolvedor da Claude Platform e o identificador do modelo. [Chaves de API do Claude](https://platform.claude.com/docs/en/manage-claude/api-keys) |
| Outra API compatível | Informe a URL base e um modelo de um serviço que implemente OpenAI Chat Completions, como OpenRouter, Groq ou Ollama. Use a chave do serviço se for exigida. Para Ollama local, a URL base comum é `http://localhost:11434/v1`. |

Para as três opções de API, marque a autorização **APIs** e clique em **Testar conexão** para fazer uma pequena consulta com dados fictícios. O bot acrescenta `/chat/completions` à URL base das APIs compatíveis. Use HTTPS para serviços remotos. Os modelos precisam devolver JSON de texto no formato solicitado.

Cada usuário usa a própria conta. O download do bot é gratuito e as consultas seguem preços, franquias e limites do provedor. As opções de API usam chaves da plataforma de desenvolvedores. Estar conectado aos sites de conversa do Kimi ou do Claude no navegador não fornece uma chave ao bot.

## Jogar

1. Em **Aprender um deck**, escolha uma lista de exemplo, uma lista do Nexus ou use **Abrir arquivo**. Em **Colar lista**, cole 100 cartas com uma entrada por linha. O botão **Salvar e selecionar deck** cria um arquivo em `nexus-bot/decks`. Uma linha pode conter `1 Sol Ring`, `1x Sol Ring` ou apenas `Sol Ring`. Coloque o comandante primeiro, marque-o com `*CMDR*` ou informe seu nome no campo. Para dois comandantes, use as seções `Commander` e `Deck`.
2. Use **Gerar guia** para validar a lista no Nexus e criar o guia. Em **Jogar com um deck pronto**, escolha um deck com guia e selecione o **Modelo piloto**. O botão **Usar deck do estudo** seleciona a lista da área de estudo. **Ver guia** funciona offline.
3. No Nexus, crie uma mesa privada de Commander e reserve uma vaga **Humano** por bot. Informe o nome e a senha da mesa no iniciador, clique em **Conectar à mesa** e inicie a partida no Nexus quando as vagas estiverem preenchidas.
4. Quando um bot pedir intervenção, escolha a opção na aba correspondente e clique em **Enviar escolha**.

## Melhorar após uma partida

Na aba do deck, **Melhorar…** abre a lista local de partidas concluídas. Confira a data, o piloto e o assento. Ao clicar em **Melhorar** na janela de seleção, o modelo de estudo recebe as cartas da lista e uma amostra das decisões do assento escolhido. A análise pode consumir franquia ou créditos. O relatório separa acertos, erros e falhas técnicas. Reabrir uma revisão salva reutiliza o resultado.

**Ver guia** mostra as lições salvas em `nexus-bot/guides/learning`. O piloto recebe dicas para a fase e os comandantes adversários da partida. A confiança aumenta quando a mesma lição se repete em partidas distintas. Cada versão da lista tem uma memória própria. Nos logs antigos, a identificação depende do arquivo local e do comandante visível, então uma edição do arquivo original pode dificultar a identificação.

## Dados locais

As chaves de API ficam em memória enquanto a janela estiver aberta. O estudo envia cartas e regras ao provedor selecionado. Durante a partida, cada piloto envia apenas a visão filtrada do seu assento. Os guias e logs locais ficam na pasta do programa. O login do ChatGPT usa o armazenamento protegido da conta Windows.

Dados de cartas provenientes do Scryfall e regras de Magic provenientes da Wizards of the Coast. [Scryfall Bulk Data](https://scryfall.com/docs/api/bulk-data) · [Regras de Magic](https://magic.wizards.com/en/rules)
