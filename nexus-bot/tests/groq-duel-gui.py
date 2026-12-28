"""Local Nexus duel console with masked credentials and live intervention."""

import argparse
import json
from pathlib import Path
from queue import Empty, Queue
import re
import subprocess
import threading
import tkinter as tk
from tkinter import filedialog, messagebox, ttk
import webbrowser


class DuelWindow:
    def __init__(self, root, table, bot, profile=None, model=None):
        self.root = root
        self.chatgpt = profile is not None
        provider = '--included-usage-only' if self.chatgpt else '--free'
        self.command = ['node', str(Path(__file__).with_name('groq-duel.mjs')), provider, table, bot, '--interactive']
        if self.chatgpt:
            self.command.extend([profile, model])
        self.events = Queue()
        self.process = None
        self.active = False
        self.closing = False
        self.pause = None
        root.title('Nexus — Plano ChatGPT' if self.chatgpt else 'Nexus — Teste Groq Free')
        root.minsize(560, 430)
        root.protocol('WM_DELETE_WINDOW', self.close)

        frame = ttk.Frame(root, padding=18)
        frame.pack(fill='both', expand=True)
        ttk.Label(frame, text=f'Conectar o bot à mesa {table}', font=('Segoe UI', 13, 'bold')).pack(anchor='w')
        self.deck = tk.StringVar(value=str(Path(__file__).resolve().parents[1] / 'decks' / 'mono-verde-simples.txt'))
        ttk.Button(frame, text='Escolher deck', command=self.choose_deck).pack(anchor='w')
        ttk.Label(frame, textvariable=self.deck, wraplength=520).pack(anchor='w')
        self.key = None
        self.included = tk.BooleanVar(value=False)
        if self.chatgpt:
            ttk.Label(frame, text=f'Plano ChatGPT · Conta {profile} · {model}').pack(anchor='w', pady=(12, 4))
            ttk.Button(frame, text='Gerenciar uso no ChatGPT', command=self.manage_usage).pack(anchor='w')
            self.confirm = ttk.Checkbutton(frame, variable=self.included,
                                           text='Confirmei que o Nexus só pode usar a franquia incluída.')
            self.confirm.pack(anchor='w', pady=(10, 0))
        else:
            ttk.Label(frame, text='Chave Groq Free').pack(anchor='w', pady=(12, 4))
            self.key = ttk.Entry(frame, show='•', width=60)
            self.key.pack(fill='x')
            self.key.focus_set()
        ttk.Label(frame, text='Senha temporária da mesa').pack(anchor='w', pady=(12, 4))
        self.password = ttk.Entry(frame, show='•', width=32)
        self.password.pack(anchor='w')
        self.connect = ttk.Button(frame, text='Conectar' if self.chatgpt else 'Confirmar plano Free e conectar',
                                  command=self.start)
        self.connect.pack(anchor='w', pady=12)

        self.status = tk.StringVar(value='Aguardando a confirmação e a senha.' if self.chatgpt
                                   else 'Aguardando a chave e a senha.')
        ttk.Label(frame, textvariable=self.status, wraplength=520, justify='left').pack(anchor='w')
        self.panel = ttk.Frame(frame)
        self.question = tk.StringVar()
        ttk.Label(self.panel, textvariable=self.question, wraplength=520, justify='left').pack(anchor='w', pady=(0, 6))
        self.choice_frame = ttk.Frame(self.panel)
        self.options = tk.Listbox(self.choice_frame, height=7, exportselection=False, activestyle='none')
        self.options.pack(side='left', fill='both', expand=True)
        scrollbar = ttk.Scrollbar(self.choice_frame, orient='vertical', command=self.options.yview)
        scrollbar.pack(side='right', fill='y')
        self.options.configure(yscrollcommand=scrollbar.set)
        self.value = ttk.Entry(self.panel)
        self.send = ttk.Button(self.panel, text='Enviar escolha', command=self.send_answer, state='disabled')
        self.options.bind('<<ListboxSelect>>', self.update_send)
        self.value.bind('<KeyRelease>', self.update_send)
        self.value.bind('<Return>', self.send_answer)
        self.root.after(80, self.poll_events)

    def manage_usage(self):
        webbrowser.open('https://chatgpt.com/settings/usage')

    def choose_deck(self):
        path = filedialog.askopenfilename(filetypes=[('Deck em texto', '*.txt'), ('Todos', '*')])
        if path:
            self.deck.set(path)

    def start(self):
        key, password = self.key.get().strip() if self.key else '', self.password.get()
        if self.chatgpt and not self.included.get():
            messagebox.showerror('Franquia do plano', 'Confira os limites de uso e confirme a franquia incluída.')
            return
        if not self.chatgpt and not re.fullmatch(r'gsk_[A-Za-z0-9_-]{1,256}', key):
            messagebox.showerror('Chave inválida', 'Confira se a chave Groq foi colada por completo.')
            return
        if not password or len(password) > 260 or '\n' in password or '\r' in password:
            messagebox.showerror('Senha inválida', 'Confira a senha temporária da mesa.')
            return
        if not Path(self.deck.get()).is_file():
            messagebox.showerror('Deck inválido', 'Escolha um arquivo de deck existente.')
            return
        if self.chatgpt:
            self.confirm.configure(state='disabled')
        for field in filter(None, (self.key, self.password)):
            field.delete(0, tk.END)
            field.configure(state='disabled')
        self.connect.configure(state='disabled')
        self.active = True
        self.status.set('Conectando o bot à mesa privada…')
        threading.Thread(target=self.run, args=(key, password, self.deck.get()), daemon=True).start()

    def run(self, key, password, deck):
        try:
            with subprocess.Popen(self.command + ['--deck', deck], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                  stderr=subprocess.DEVNULL, text=True, encoding='utf-8',
                                  creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0)) as process:
                try:
                    process.stdin.write(f'{key}\n{password}\n')
                    process.stdin.flush()
                finally:
                    key = password = None
                self.events.put({'type': 'started', 'process': process})
                for line in process.stdout:
                    try:
                        event = json.loads(line)
                    except ValueError:
                        continue
                    if isinstance(event, dict):
                        self.events.put(event)
        except (OSError, UnicodeError):
            pass
        finally:
            self.events.put({'type': 'exited'})

    def poll_events(self):
        while True:
            try:
                event = self.events.get_nowait()
            except Empty:
                break
            action = event.get('type')
            if action == 'started':
                self.process = event['process']
                if self.closing:
                    self.write_command({'type': 'cancel'})
            elif action == 'pause' and not self.closing:
                self.show_pause(event)
            elif action == 'status' and not self.closing:
                self.clear_pause()
                self.status.set(event['message'])
            elif action == 'submitting' and not self.closing:
                self.clear_pause()
                self.status.set('Aguardando a confirmação da ponte…')
            elif action == 'finished':
                self.clear_pause()
                if event['status'] == 'incomplete':
                    self.status.set('O ensaio foi interrompido. O relatório foi salvo.')
                elif event['modelDecisions'] == 0:
                    self.status.set('A partida terminou sem decisões aceitas do modelo. O relatório foi salvo.')
                else:
                    self.status.set('A partida terminou e o relatório foi salvo.')
                self.active = False
            elif action == 'error' and not self.closing:
                self.clear_pause()
                self.status.set(event['message'])
                self.active = False
            elif action == 'exited':
                self.process = None
                self.clear_pause()
                if self.closing:
                    self.root.destroy()
                    return
                if self.active:
                    self.status.set('O executor encerrou antes de confirmar o relatório.')
                self.active = False
        self.root.after(80, self.poll_events)

    def clear_pause(self):
        self.pause = None
        self.options.delete(0, tk.END)
        self.value.delete(0, tk.END)
        self.question.set('')
        self.panel.pack_forget()
        self.choice_frame.pack_forget()
        self.value.pack_forget()
        self.send.pack_forget()

    def show_pause(self, event):
        self.clear_pause()
        self.pause = event
        self.status.set(f"Bot pausado ({event['code']}). O relógio do Nexus pode continuar correndo.")
        instructions = [event['message'], event['detail']]
        if event.get('notice') == 'rejected':
            instructions.append('A resposta anterior não foi aceita. Confira as opções atuais.')
        if event.get('notice') == 'invalid':
            instructions.append('O valor anterior estava fora das opções ou dos limites exibidos.')
        kind = event['answer']
        if event['expired']:
            instructions.append('O prazo da pergunta terminou. Aguardando atualização do Nexus.')
        elif not kind:
            instructions.append('Aguardando uma pergunta com opções que podem ser confirmadas neste painel.')
        elif kind == 'alternative':
            instructions.append('Selecione uma opção do bot para enviar ao Nexus.')
        else:
            limits = event['limits']
            if kind == 'integer':
                instructions.append(f"Informe um inteiro de {limits['min']} a {limits['max']}.")
            else:
                instructions.append(f"Separe os valores por espaços. O total vai de {limits['min']} a {limits['max']}.")
                for i, part in enumerate(event['parts'], 1):
                    label = part['label'] or f'Parcela {i}'
                    instructions.append(f"{label} ({part['min']} a {part['max']})")
        self.question.set('\n'.join(filter(None, instructions)))
        self.panel.pack(fill='both', expand=True, pady=12)
        if kind == 'alternative':
            self.choice_frame.pack(fill='both', expand=True)
            for i, label in enumerate(event['options'], 1):
                self.options.insert(tk.END, f'{i}. {label}')
        elif kind:
            self.value.pack(anchor='w')
        if kind:
            self.send.pack(anchor='w', pady=(8, 0))
            self.update_send()

    def answer_input(self):
        if not self.pause:
            return None
        if self.pause['answer'] == 'alternative':
            indices = self.options.curselection()
            return str(indices[0] + 1) if indices else None
        return self.value.get().strip() or None

    def update_send(self, _event=None):
        self.send.configure(state='normal' if self.answer_input() else 'disabled')

    def send_answer(self, _event=None):
        answer = self.answer_input()
        if answer and self.write_command({'type': 'answer', 'id': self.pause['id'], 'input': answer}):
            self.send.configure(state='disabled')
            self.pause = None
            self.status.set('Validando a escolha…')

    def write_command(self, command):
        try:
            self.process.stdin.write(json.dumps(command) + '\n')
            self.process.stdin.flush()
            return True
        except (AttributeError, OSError, ValueError):
            self.status.set('O canal local com o executor fechou.')
            return False

    def close(self):
        if self.closing:
            return
        if not self.active:
            self.root.destroy()
            return
        if messagebox.askyesno('Encerrar o ensaio?', 'Encerrar pode fazer o bot abandonar a partida. Deseja encerrar?'):
            self.closing = True
            self.clear_pause()
            self.status.set('Encerrando o ensaio…')
            if self.process:
                self.write_command({'type': 'cancel'})


def main():
    parser = argparse.ArgumentParser(description='Executa um duelo no Nexus local com Groq Free ou com seu plano ChatGPT.')
    parser.add_argument('--table', default='T31 Groq Free')
    parser.add_argument('--bot')
    parser.add_argument('--chatgpt-plan', action='store_true')
    parser.add_argument('--profile')
    parser.add_argument('--model')
    args = parser.parse_args()
    if args.chatgpt_plan and (not re.fullmatch(r'[1-9]\d{0,5}', args.profile or '', re.ASCII) or not args.model):
        parser.error('Informe --profile e --model conforme o comando chatgpt-plan.mjs modelos.')
    if not args.chatgpt_plan and (args.profile or args.model):
        parser.error('As opções de conta e modelo se aplicam ao plano ChatGPT.')
    root = tk.Tk()
    bot = args.bot or ('ChatGPTNexus' if args.chatgpt_plan else 'GroqT31')
    DuelWindow(root, args.table, bot, args.profile, args.model)
    root.mainloop()


if __name__ == '__main__':
    main()
