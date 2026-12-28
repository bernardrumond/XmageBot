# Nexus Bot 0.9 · XmageBot

[English](#english) · [Português](#português)

## English

Nexus Bot is an experimental Windows companion for AI-assisted Commander playtesting on private XMage Nexus tables. Study a deck, save a strategy guide and let an AI pilot a seat. Each bot can use its own provider and model.

### Download

- [Windows installer](downloads/NexusBot-Setup.exe)
- [Portable Windows ZIP](downloads/NexusBot-Windows.zip)
- [Detailed Windows guide](nexus-bot/docs/windows-installation.md)

The installer and ZIP require XMage Nexus with its local server running, Node.js 24+, Python 3.10+ with Tcl/Tk and JDK 17+. Ensure `node`, `python`, `java` and `javac` are on PATH.

### Getting started

1. Install the app or extract the entire ZIP and open **Iniciar Bots.cmd**.
2. Choose a provider for each bot and authenticate with your own account or API key.
3. Select a deck and generate a guide if it does not already have one.
4. Create a private Commander table in Nexus with one Human seat per bot.
5. Enter the table name and password in the bot, connect and start the match in Nexus.

### Features

- Deck study, saved strategy guides and local deck statistics.
- Match review that can save lessons for future pilot decisions.
- Separate study and pilot models for each seat.
- Providers include ChatGPT, Gemini through Antigravity, Kimi, Claude and OpenAI-compatible APIs.
- Five studied decks and their guides are included: Adeline, Ezuri, Yuriko, Urza and Meren.

### ChatGPT usage

HTTP is the default connection. WebSocket maintains an open connection and may consume more of your allowance depending on the context. Usage depends on the selected model, reasoning effort and tokens processed. Check your account's usage settings and limits. API providers may charge for requests.

### Privacy and feedback

Use your own credentials. ChatGPT authorization is stored locally under the Windows account; provider requests send relevant deck or seat context to the selected service. Avoid sharing passwords, keys or private logs. Report bugs in [Issues](https://github.com/bernardrumond/XmageBot/issues), including reproduction steps and the provider used.

This is an independent experimental project. It is not affiliated with XMage Nexus or Wizards of the Coast. Card data comes from Scryfall and Magic rules belong to their respective owners.

---

## Português

O Nexus Bot é um aplicativo experimental para Windows que auxilia testes de Commander com IA em mesas privadas do XMage Nexus. Estude um deck, salve um guia estratégico e deixe uma IA pilotar um assento. Cada bot pode usar seu próprio provedor e modelo.

### Download

- [Instalador Windows](downloads/NexusBot-Setup.exe)
- [ZIP portátil para Windows](downloads/NexusBot-Windows.zip)
- [Guia detalhado em português](nexus-bot/docs/instalacao-windows.md)

O instalador e o ZIP exigem XMage Nexus com servidor local ativo, Node.js 24+, Python 3.10+ com Tcl/Tk e JDK 17+. Verifique se `node`, `python`, `java` e `javac` estão no PATH.

### Como começar

1. Instale o aplicativo ou extraia todo o ZIP e abra **Iniciar Bots.cmd**.
2. Escolha o provedor de cada bot e autentique sua própria conta ou chave de API.
3. Selecione um deck e gere o guia caso ainda não tenha um.
4. Crie uma mesa privada de Commander no Nexus com uma vaga Humano por bot.
5. Informe o nome e a senha da mesa no bot, conecte e inicie a partida no Nexus.

### Recursos

- Estudo de decks, guias estratégicos salvos e estatísticas locais.
- Revisão de partidas com lições que podem orientar o piloto futuramente.
- Modelos separados para estudo e pilotagem em cada assento.
- Provedores disponíveis incluem ChatGPT, Gemini via Antigravity, Kimi, Claude e APIs compatíveis com OpenAI.
- Cinco decks estudados acompanham seus guias: Adeline, Ezuri, Yuriko, Urza e Meren.

### Consumo do ChatGPT

HTTP é a conexão padrão. O WebSocket mantém uma conexão aberta e pode consumir mais franquia conforme o contexto. O consumo depende do modelo selecionado, do esforço de raciocínio e dos tokens processados. Confira as configurações de uso e os limites da sua conta. Provedores de API podem cobrar pelas consultas.

### Privacidade e feedback

Use suas próprias credenciais. A autorização do ChatGPT fica armazenada localmente na conta Windows; as consultas enviam o contexto relevante do deck ou assento ao serviço escolhido. Evite compartilhar senhas, chaves e logs privados. Relate problemas em [Issues](https://github.com/bernardrumond/XmageBot/issues), com os passos para reproduzir e o provedor utilizado.

Este projeto é independente e experimental. Não possui afiliação com XMage Nexus ou Wizards of the Coast. Os dados de cartas vêm do Scryfall e as regras de Magic pertencem aos respectivos titulares.
