# Nexus Bot 0.9 (XmageBot)

Unofficial AI-assisted Commander playtesting for private XMage Nexus tables.

O Nexus Bot permite estudar decks e pilotar assentos de Commander em mesas privadas do XMage Nexus. Cada assento pode usar um provedor e modelo diferentes.

## Começar no Windows

Baixe o [instalador](downloads/NexusBot-Setup.exe) ou o [ZIP portátil](downloads/NexusBot-Windows.zip). Para executar pelo código-fonte, instale Node.js 24+, Python 3.10+ com Tcl/Tk e JDK 17+, disponíveis no PATH. Abra o XMage Nexus com o servidor local ativo e execute `Iniciar Bots.cmd`.

1. Escolha o provedor e configure sua própria conta na aba do bot.
2. Selecione um deck e gere o guia de estudo.
3. Crie uma mesa privada de Commander com uma vaga Humano por bot.
4. Conecte os bots e inicie a partida no Nexus.

[Guia de instalação](nexus-bot/docs/instalacao-windows.md) · [Windows guide](nexus-bot/docs/windows-installation.md) · [Código e detalhes](nexus-bot/README.md)

## Provedores

ChatGPT, Gemini via Antigravity, Kimi, Claude e APIs compatíveis com OpenAI Chat Completions. Consultas podem consumir créditos ou franquias do provedor. Use suas próprias credenciais e nunca as publique.

## Testes e feedback

A versão 0.9 é experimental. Use mesas privadas e abra uma issue com o provedor, a fase da partida e passos para reproduzir problemas. Remova chaves, senhas e dados privados dos logs antes de compartilhá-los.

Projeto independente, sem afiliação oficial com XMage Nexus ou Wizards of the Coast. Dados de cartas do Scryfall e regras de Magic da Wizards of the Coast pertencem aos respectivos titulares.


## Decks incluídos com estudo

Adeline - Aggro (Humanos), Ezuri - Aggro (Elfos), Yuriko - Tempo (Ninjas), Urza - Artifacts (Midrange) e Meren - Aristocrats (Midrange). Os guias correspondentes acompanham as listas.


## ChatGPT connection and usage

HTTP is the default. WebSocket keeps a connection open and may consume more of your allowance depending on the conversation context. Usage depends on the selected model, reasoning effort and tokens processed. Check your account's usage settings and limits before playing.

## Conexão e consumo do ChatGPT

HTTP é o padrão. O WebSocket mantém uma conexão aberta e pode consumir mais franquia conforme o contexto da conversa. O consumo depende do modelo selecionado, do esforço de raciocínio e dos tokens processados. Confira as configurações de uso e os limites da sua conta antes de jogar.

