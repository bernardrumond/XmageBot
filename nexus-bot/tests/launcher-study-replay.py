"""Local integration check. Needs Nexus running and an existing Adeline guide."""
import json
from pathlib import Path
import runpy
import shutil
import tempfile
import time
import tkinter as tk
from unittest.mock import patch

BOT = Path(__file__).resolve().parents[1]
DECK = 'adeline-humanos'
GUI = BOT / 'tests/chatgpt-multiplayer-gui.py'


def run():
    original = next(p for p in (BOT / 'guides').glob('*.json')
                    if not p.name.endswith('.draft.json') and
                    'Adeline, Resplendent Cathar' in p.read_text('utf8'))
    saved = json.loads(original.read_text('utf8'))['record']
    with tempfile.TemporaryDirectory() as tmp:
        bot = Path(tmp) / 'nexus-bot'
        shutil.copytree(BOT / 'src', bot / 'src')
        (bot / 'tests').mkdir()
        (bot / 'decks').mkdir()
        shutil.copy(GUI, bot / 'tests')
        shutil.copy(BOT / 'decks' / (DECK + '.txt'), bot / 'decks')
        js = bot / 'src/main/js'
        # Only the isolated copy gets a local provider. No account, request or credentials.
        (js / 'response.json').write_text(json.dumps(saved['guide']), 'utf8')
        (js / 'chatgpt-plan-session.mjs').write_text("""
import { readFileSync } from 'node:fs';
const text = readFileSync(new URL('./response.json', import.meta.url), 'utf8');
export async function withChatGPTPlanSession(run) {
  return run({useProfile: () => ({
    checkUsage() {}, getToken: () => 'fixture',
    fetch(url, req) {
      if (req.method === 'GET') return Response.json({models:[{slug:'gpt-6.2-sol',visibility:'list',supported_reasoning_levels:[{effort:'medium'}]}]});
      const event = {type:'response.completed', response:{status:'completed',output:[
        {type:'message',role:'assistant',content:[{type:'output_text',text}]}]}};
      return new Response('data: '+JSON.stringify(event)+'\\n\\n', {headers:{'Content-Type':'text/event-stream'}});
    }
  })});
}
""", 'utf8')
        root = tk.Tk()
        root.withdraw()
        try:
            window = runpy.run_path(str(bot / 'tests' / GUI.name))['Window'](root)
            window.set_catalog([{'slug':'gpt-6.2-sol','efforts':['medium']}])
            window.confirm.set(True)
            window.tabs.select(1)
            panel = window.panels[1]
            panel['study_deck'].set(DECK)
            panel['teacher'].set('gpt-6.2-sol')
            with patch('tkinter.messagebox.showerror') as error:
                for button in (4, 5):
                    window.study_controls[button].invoke()
                    deadline = time.monotonic() + 160
                    while window.process and time.monotonic() < deadline:
                        root.update()
                        time.sleep(.025)
                    assert not error.called, error.call_args
                    assert window.process is None
                    assert window.tabs.index('current') == 1
                    assert not window.start_button.instate(['disabled'])
                    popup, = [x for x in root.winfo_children() if isinstance(x, tk.Toplevel)]
                    view, = [x for frame in popup.winfo_children() for x in frame.winfo_children() if isinstance(x, tk.Text)]
                    content = view.get('1.0', 'end-1c')
                    assert saved['guide']['piloto'] in content
                    assert all(role in content for role in saved['guide']['papeis'].values())
                    print(window.study_controls[button]['text'], len(content), 'OK')
                    popup.destroy()
        finally:
            root.destroy()


if __name__ == '__main__':
    run()
