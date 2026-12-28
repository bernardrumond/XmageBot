# Nexus Bot for Windows

Nexus Bot pilots Commander decks at private XMage Nexus tables. Each bot can use a different provider and model.

## Installation

Run **NexusBot-Setup.exe** to install Nexus Bot for your Windows account. It installs to `%LOCALAPPDATA%\Programs\NexusBot` and adds **Nexus Bot** to the Start menu. If you use the portable ZIP, extract the entire archive and run **Iniciar Bots.cmd** from the extracted folder.

The launcher needs XMage Nexus with its local server running, Node.js 24 or later, Python 3.10 or later with Tcl/Tk, and JDK 17 or later. Make sure `node`, `python`, `java`, and `javac` are on PATH. The releases include the required Node.js package.

The app starts in English. **Settings → App language** switches between **English** and **Português** and saves your preference for next time.

## Connect a provider

Choose the **Bot provider** on each bot tab. Study and play share that provider. You can choose separate models for studying and piloting.

| Provider | Connection |
| --- | --- |
| ChatGPT | Select **Sign in with ChatGPT** and complete authorization in your browser. Confirm that Nexus Bot uses only the allowance included in your plan, then select the corresponding checkbox. [Manage ChatGPT usage](https://chatgpt.com/settings/usage) |
| Gemini (Antigravity) | Sign in with the official Antigravity CLI, authorize account usage in Nexus Bot, and select **Test connection**. [Antigravity CLI documentation](https://antigravity.google/docs/cli/headless/) |
| Kimi (API) | Enter your Kimi developer API key and model. Choose the base URL for your account. |
| Claude (API) | Enter your Claude developer API key and model ID. |
| Other compatible API | Enter the base URL and model ID for an OpenAI Chat Completions-compatible provider. Enter an API key if required. |

The API providers use developer API credentials. **Test connection** sends a small test request, and provider usage limits and charges apply. Nexus Bot appends `/chat/completions` to compatible base URLs.

## Prepare a deck and play

1. Under **Study a deck**, choose a sample, select a list from the Nexus library, open a deck file, or paste a list. Commander decks contain 100 cards. Put the commander first, mark it with `*CMDR*`, or name it in the import dialog. Use `Commander` and `Deck` sections for two commanders.
2. Choose a study model and select **Generate guide**. Nexus validates the deck before the model creates its guide. **View guide** opens a saved guide offline.
3. Under **Play with a prepared deck**, choose a deck with a guide and select the pilot model. **Use study deck** copies the current deck selection from the study area.
4. Create a private Commander table in Nexus with a **Human** seat for each bot. Enter the table name and password in Nexus Bot and select **Connect to table**. Start the match in Nexus when everyone is seated.
5. If a bot pauses, open its tab, choose an option, and select **Submit choice**. The tab shows whether the choice was accepted.

**Review match** opens the completed matches for the deck. The study model can review the selected bot's decisions and save lessons locally. Saved guides and reviews keep their original text when you switch languages.

## Local data

The app keeps API keys in memory while the window is open. ChatGPT sign-in uses protected Windows account storage. The app sends deck information and rules for study, and only the pilot seat's filtered game view during play. Decks, guides, and match logs are stored in the installation folder.

Card data comes from Scryfall. The Magic rules come from Wizards of the Coast. [Scryfall data](https://scryfall.com/docs/api/bulk-data) · [Magic rules](https://magic.wizards.com/en/rules)
