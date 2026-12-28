"""Isolated launcher replay using the real 9812 log and a simulated provider and Nexus."""
from pathlib import Path
import json
import runpy
import shutil
import tempfile
import time
import tkinter as tk
from tkinter import ttk
from unittest.mock import patch

BOT = Path(__file__).resolve().parents[1]
GUI = 'chatgpt-multiplayer-gui.py'


def children(widget):
    for child in widget.winfo_children():
        yield child
        yield from children(child)


def run():
    with tempfile.TemporaryDirectory() as tmp:
        bot = Path(tmp) / 'nexus-bot'
        shutil.copytree(BOT / 'src', bot / 'src')
        for folder in ('tests', 'decks', 'logs'):
            (bot / folder).mkdir()
        (bot.parent / 'rules').mkdir()
        shutil.copy(BOT.parent / 'rules/comprehensive_rules_full.txt', bot.parent / 'rules')
        shutil.copy(BOT / 'tests' / GUI, bot / 'tests')
        shutil.copy(next((BOT / 'logs').glob('*-9812.jsonl')), bot / 'logs')
        original = BOT / 'decks/adeline-humanos.txt'
        shutil.copy(original, bot / 'decks')
        js = bot / 'src/main/js'
        guide = next(json.loads(p.read_text('utf8'))['record']['guide'] for p in (BOT / 'guides').glob('*.json')
                     if not p.name.endswith('.draft.json') and 'Adeline, Resplendent Cathar' in p.read_text('utf8'))
        (js / 'response.json').write_text(json.dumps(guide), 'utf8')
        (js / 'nexus-session.mjs').write_text('export class NexusSession { connect(){} close(){} validateDeckFile(){} }','utf8')
        (js / 'nexus-cards.mjs').write_text("export const nexusCards=rows=>({version:'fixture', faces:rows.map(()=>['ok'])});",'utf8')
        (js / 'chatgpt-plan-session.mjs').write_text("export const withChatGPTPlanSession=run=>run({useProfile:()=>({})});",'utf8')
        (js / 'chatgpt-plan-decision-client.mjs').write_text("""
import {readFileSync} from 'node:fs';
export function studyWithPlan(access,{model,reasoningEffort,data}) {
  if (model!=='gpt-6.3-astra'||reasoningEffort!=='medium') throw Error('model');
  if (!data.amostra) return JSON.parse(readFileSync(new URL('./response.json',import.meta.url)));
  return {resumo:'Revisão simulada',licoes:[{tipo:'acerto',fase:'batalha',adversario:'geral',
    id:data.amostra[0].id,evidencia:'Evidência de teste',dica:'Dica de teste'}]};
}
""",'utf8')
        root = tk.Tk()
        root.withdraw()
        try:
            window = runpy.run_path(str(bot / 'tests' / GUI))['Window'](root)
            window.set_catalog([{'slug':s, 'efforts':['low','medium']} for s in ('gpt-6.2-sol','gpt-6.3-astra')])
            panel = window.panels[0]
            assert window.effort(panel, False) == 'medium'
            def widget(cls, label=None):
                return next(x for x in children(root) if isinstance(x,cls) and (not label or x['text']==label))
            def finish():
                deadline = time.monotonic()+45
                while window.process and time.monotonic()<deadline:
                    root.update()
                    time.sleep(.02)
                assert not error.called, error.call_args
                assert window.process is None
            with patch('tkinter.messagebox.showerror') as error:
                widget(ttk.Button,'Colar lista…').invoke()
                widget(tk.Text).insert('1.0',original.read_text('utf8'))
                widget(ttk.Button,'Salvar e selecionar deck').invoke()
                finish()
                assert 'Adeline' in panel['deck'].get()
                window.confirm.set(True)
                widget(ttk.Button,'Criar deck com o bot').invoke()
                finish()
                assert guide['piloto'] in widget(tk.Text).get('1.0','end')
                widget(tk.Toplevel).destroy()
                widget(ttk.Button,'Melhorar…').invoke()
                finish()
                table = widget(ttk.Treeview)
                assert table.item('0','values')[1] == '2'
                table.selection_set('0')
                root.update()
                widget(ttk.Button,'Melhorar').invoke()
                finish()
                assert 'Revisão simulada' in widget(tk.Text).get('1.0','end')
                widget(tk.Toplevel).destroy()
                widget(ttk.Button,'Ver guia').invoke()
                finish()
                assert 'Dica de teste' in widget(tk.Text).get('1.0','end')
                widget(tk.Toplevel).destroy()
                window.confirm.set(False)
                widget(ttk.Button,'Melhorar…').invoke()
                finish()
                widget(ttk.Treeview).selection_set('0')
                root.update()
                widget(ttk.Button,'Ver revisão').invoke()
                finish()
                assert 'já analisada' in widget(tk.Text).get('1.0','end')
                print('Import, teach, select Adeline seat 2, review 9812 and reopen guide OK')
        finally:
            root.destroy()


if __name__ == '__main__':
    run()
