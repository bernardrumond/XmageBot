"""Local multi-seat Commander launcher. Credentials remain in the local pipe."""
from datetime import datetime
import json
import os
import re
import secrets
from pathlib import Path
from queue import Queue, Empty
import subprocess
import threading
import tkinter as tk
from tkinter import ttk, filedialog, messagebox
from tkinter.scrolledtext import ScrolledText

ROOT = Path(__file__).resolve().parents[2]
TRANSLATIONS = json.loads((ROOT / 'nexus-bot/src/main/js/ui-translations.json').read_text(encoding='utf-8'))
LANGUAGES = {'en': 'English', 'pt': 'Português'}
SETTINGS_PATH = Path(os.environ.get('LOCALAPPDATA') or Path.home()) / 'NexusBot' / 'settings.json'
EFFORTS = {'none': 'Nenhum', 'minimal': 'Mínimo', 'low': 'Baixo', 'medium': 'Médio',
           'high': 'Alto', 'xhigh': 'Muito alto', 'max': 'Máximo', 'ultra': 'Ultra', 'persistent': 'Persistente'}

BOT_COUNTS = tuple(range(1, 8))
PROVIDERS = {'ChatGPT': 'chatgpt-plan', 'Gemini (Antigravity)': 'antigravity',
             'Kimi (API)': 'kimi', 'Claude (API)': 'claude', 'Outra API compatível': 'compatible'}
GEMINI_MODELS = ('gemini-helium', 'gemini-4-hydrogen')
GEMINI_EFFORTS = ('low', 'medium', 'high', 'xhigh')
GEMINI_CATALOG = {model: GEMINI_EFFORTS for model in GEMINI_MODELS}
API_MODELS = {'kimi': 'kimi-k3.1-pro', 'claude': 'claude-haiku-5-5', 'compatible': ''}

INK = '#192c2b'
MUTED = '#49615d'
PAPER = '#f4f5ef'
STUDY = '#f9efe0'
PILOT = '#edf5f0'
ERROR = '#902e26'
WARNING = '#704c17'

MATCH_STOPS = {
    'connect': 'Não foi possível conectar ao XMage Nexus. Abra o Nexus e confirme que a ponte local está ativa.',
    'find_table': 'Não foi possível localizar a mesa privada. Confira o nome e o formato no Nexus.',
    'join_table': 'O bot não conseguiu ocupar a vaga. Confira a senha, o deck e se há uma vaga configurada como Humano.',
    'start': 'O bot não conseguiu entrar na partida. Confira se a mesa ainda existe e se foi iniciada no Nexus.',
    'initial_view': 'O Nexus não enviou o estado inicial da partida.',
    'play': 'A sessão foi interrompida durante a partida. Confira o estado da mesa no Nexus.',
    'result': 'O Nexus não confirmou o resultado da partida.',
}


def launcher_style(root):
    root.configure(background=PAPER)
    style = ttk.Style(root)
    style.theme_use('clam')
    style.configure('.', font=('Segoe UI', 10), foreground=INK)
    style.configure('TFrame', background=PAPER)
    style.configure('TLabel', background=PAPER)
    style.configure('TCheckbutton', background=PAPER, padding=(0, 2))
    style.configure('TRadiobutton', background=PAPER, padding=(0, 3))
    style.configure('TButton', width=0, padding=(10, 4), background='#ffffff', bordercolor='#9bada4')
    style.map('TButton', background=[('disabled', '#e5e9e3'), ('active', '#dae8e0')],
              bordercolor=[('focus', '#1b6a55')])
    for role, color, hover in (('Study', '#80501f', '#663e17'), ('Pilot', '#1b604e', '#144b3c')):
        style.configure(f'{role}.TButton', background=color, foreground='white', bordercolor=color)
        style.map(f'{role}.TButton', background=[('disabled', '#dde3dc'), ('active', hover)],
                  foreground=[('disabled', '#50605a')], bordercolor=[('focus', INK)])
    for widget in ('TEntry', 'TCombobox'):
        style.configure(widget, padding=4, fieldbackground='white', bordercolor='#9bada4',
                        selectbackground='#cce4d6', selectforeground=INK)
        style.map(widget, fieldbackground=[('disabled', '#e5e9e3'), ('readonly', 'white')],
                  bordercolor=[('focus', '#1b6a55')])
    style.configure('TNotebook', background=PAPER, borderwidth=0)
    style.configure('TNotebook.Tab', padding=(17, 7), background='#e2e8df')
    style.map('TNotebook.Tab', background=[('selected', '#ffffff'), ('active', '#d3e5d9')])


def caption(parent, text, widget, row, column=0, span=1):
    label_style = parent.cget('style').replace('TFrame', 'TLabel') or 'TLabel'
    ttk.Label(parent, text=text, style=label_style).grid(
        row=row, column=column, columnspan=span, sticky='w', pady=(5, 2))
    widget.grid(row=row + 1, column=column, columnspan=span, sticky='ew')


def work_area(parent, role, title, body, color):
    area = tk.Frame(parent, background=color, padx=15, pady=10)
    tk.Label(area, text=title, background=color, foreground=INK,
             font=('Segoe UI Semibold', 15)).pack(anchor='w')
    tk.Label(area, text=body, background=color, foreground=MUTED,
             font=('Segoe UI', 10), justify='left', anchor='w', wraplength=375).pack(fill='x', pady=(2, 4))
    fields = ttk.Frame(area, style=f'{role}.TFrame')
    style = ttk.Style(parent)
    style.configure(f'{role}.TFrame', background=color)
    style.configure(f'{role}.TLabel', background=color)
    fields.pack(fill='x')
    return area, fields

class Window:
    def __init__(self, root, language=None):
        self.language = language or self.saved_language()
        self.providers = {self.tr(label): code for label, code in PROVIDERS.items()}
        self.root, self.process, self.events = root, None, Queue()
        self.panels = []
        self.study_controls = []
        self.deck_controls = []
        self.studying = None
        self.connecting = None
        self.catalog = {}
        self.effort_controls = []
        self.loading = False
        suffix = secrets.token_hex(3)
        root.title('Nexus Bot — Commander')
        root.geometry('1080x820')
        root.minsize(940, 760)
        root.protocol('WM_DELETE_WINDOW', self.close)
        launcher_style(root)
        masthead = tk.Frame(root, background='#203b35', padx=22, pady=8)
        masthead.pack(fill='x')
        tk.Label(masthead, text='Nexus Bot', background='#203b35', foreground='#ffffff',
                 font=('Segoe UI Semibold', 20)).pack(side='left')
        tk.Label(masthead, text='Commander', background='#203b35', foreground='#cef0dd',
                 font=('Segoe UI', 11)).pack(side='left', padx=14, pady=(6, 0))
        self.settings_button = ttk.Button(masthead, text=self.tr('Configurações'), command=self.open_settings)
        self.settings_button.pack(side='right', pady=4)

        frame = ttk.Frame(root, padding=(20, 12))
        frame.pack(fill='both', expand=True)
        footer = ttk.Frame(frame)
        footer.pack(side='bottom', fill='x', pady=(8, 0))
        self.activity = tk.StringVar()
        self.feedback = tk.Label(footer, textvariable=self.activity, font=('Segoe UI', 10),
                                 background=PAPER, foreground=MUTED, justify='left', anchor='w')
        self.feedback.pack(side='left', fill='x', expand=True, padx=(0, 14))
        self.feedback.bind('<Configure>', self.wrap_label)
        self.start_button = ttk.Button(footer, text=self.tr('Conectar à mesa'), style='Pilot.TButton', command=self.start)
        self.start_button.pack(side='right')
        self.report(self.tr('Configure a mesa e escolha o deck e o piloto de cada bot.'))

        table_row = ttk.Frame(frame)
        table_row.pack(fill='x')
        self.count = tk.StringVar(value='2')
        self.selector = ttk.Combobox(table_row, textvariable=self.count, values=BOT_COUNTS, state='readonly', width=5)
        self.selector.bind('<<ComboboxSelected>>', self.resize)
        self.table = tk.StringVar()
        self.password = ttk.Entry(table_row, show='•', width=20)
        self.table_entry = ttk.Entry(table_row, textvariable=self.table)
        caption(table_row, self.tr('Mesa privada'), self.table_entry, 0)
        caption(table_row, self.tr('Senha da mesa'), self.password, 0, 2)
        caption(table_row, 'Bots', self.selector, 0, 4)
        table_row.columnconfigure(0, weight=1)
        table_row.columnconfigure((1, 3, 5), minsize=12)
        self.mode = tk.BooleanVar(value=True)
        self.ffa = ttk.Checkbutton(table_row, text='Commander Free For All', variable=self.mode, command=self.update_hint)
        self.ffa.grid(row=1, column=6, sticky='w')
        self.hint = tk.StringVar()
        ttk.Label(frame, textvariable=self.hint, foreground=MUTED).pack(anchor='w', pady=(4, 5))

        accounts = ttk.Frame(frame)
        accounts.pack(fill='x')
        self.confirm = tk.BooleanVar()
        self.antigravity_confirm = tk.BooleanVar()
        self.api_confirm = tk.BooleanVar()
        self.account_controls = [
            ttk.Checkbutton(accounts, variable=self.confirm, text=self.tr('ChatGPT · Confirmo o uso exclusivo da franquia incluída')),
            ttk.Checkbutton(accounts, variable=self.antigravity_confirm, text=self.tr('Antigravity · Autorizo o uso da franquia e dos créditos da minha conta pessoal')),
            ttk.Checkbutton(accounts, variable=self.api_confirm, text=self.tr('APIs · Autorizo as consultas pela minha conta, sujeitas à cobrança do provedor')),
        ]
        for widget in self.account_controls:
            widget.pack(anchor='w')
        bar = ttk.Frame(frame)
        bar.pack(fill='x', pady=(4, 6))
        ttk.Label(bar, text=self.tr('Conexão ChatGPT')).pack(side='left', padx=(0, 6))
        self.transport = tk.StringVar(value='HTTP')
        self.transport_box = ttk.Combobox(bar, textvariable=self.transport,
                                          values=('HTTP', 'WebSocket'), state='readonly', width=11)
        self.transport_box.pack(side='left')
        self.catalog_status = tk.StringVar()
        self.reload = ttk.Button(bar, text=self.tr('Atualizar modelos'), command=self.load_catalog)
        self.reload.pack(side='right')
        self.catalog_label = ttk.Label(bar, textvariable=self.catalog_status, foreground=MUTED)
        self.catalog_label.pack(side='left', fill='x', expand=True, padx=10)
        self.catalog_label.bind('<Configure>', self.wrap_label)
        ttk.Label(frame, text=self.tr('WebSocket pode consumir mais franquia conforme o contexto. O consumo varia com o modelo, o esforço e os tokens usados.'), foreground=MUTED, wraplength=900).pack(anchor='w', pady=(0, 5))

        self.log_path = tk.StringVar()
        log_row = ttk.Frame(frame)
        ttk.Label(log_row, text=self.tr('Log da partida')).pack(side='left', padx=(0, 8))
        ttk.Entry(log_row, textvariable=self.log_path, state='readonly').pack(side='left', fill='x', expand=True)
        self.log_row = log_row
        self.tabs = ttk.Notebook(frame)
        self.tabs.pack(fill='both', expand=True)
        self.tabs.enable_traversal()
        self.decks = {}
        self.nexus_labels = set()
        self.nexus_signature = None
        self.library = tk.StringVar()
        self.library_label = ttk.Label(frame, textvariable=self.library, foreground=MUTED)
        self.library_label.pack(before=self.tabs, anchor='w', pady=(0, 4))
        self.inputs = []
        self.deck_boxes = []
        self.refresh()
        for index in range(len(BOT_COUNTS)):
            tab = ttk.Frame(self.tabs)
            canvas = tk.Canvas(tab, background=PAPER, highlightthickness=0)
            scroll = ttk.Scrollbar(tab, orient='vertical', command=canvas.yview)
            canvas.pack(side='left', fill='both', expand=True)
            canvas.configure(yscrollcommand=lambda first, last, bar=scroll: self.sync_scroll(bar, first, last))
            group = ttk.Frame(canvas, padding=(0, 7, 0, 0))
            content = canvas.create_window(0, 0, window=group, anchor='nw')
            canvas.bind('<Configure>', lambda event, item=content: event.widget.itemconfigure(item, width=event.width))
            group.bind('<Configure>', lambda _, view=canvas: view.configure(scrollregion=view.bbox('all')))
            provider_row = ttk.Frame(group)
            provider_row.pack(fill='x', pady=(0, 8))
            ttk.Label(provider_row, text=self.tr('Provedor do bot')).pack(side='left', padx=(0, 8))
            provider = tk.StringVar(value='ChatGPT')
            provider_box = ttk.Combobox(provider_row, textvariable=provider, values=tuple(self.providers), state='readonly', width=23)
            provider_box.pack(side='left')
            connect = ttk.Button(provider_row, text=self.tr('Entrar com ChatGPT'), command=lambda i=index: self.connect_provider(i))
            connect.pack(side='left', padx=8)
            api_row = ttk.Frame(group)
            endpoint_label = ttk.Label(api_row, text=self.tr('URL base'))
            endpoint = ttk.Combobox(api_row, width=34)
            key_label = ttk.Label(api_row, text=self.tr('Chave de API'))
            api_key = ttk.Entry(api_row, show='•', width=25)
            for widget in (endpoint_label, endpoint, key_label, api_key):
                widget.pack(side='left', padx=3)

            workspace = ttk.Frame(group)
            workspace.pack(fill='x')
            workspace.columnconfigure((0, 2), weight=1, uniform='work')
            workspace.columnconfigure(1, minsize=12)
            workspace.rowconfigure(0, weight=1)
            study_area, study_fields = work_area(workspace, 'Study', self.tr('Aprender um deck'),
                self.tr('Escolha uma lista e gere um guia para a IA jogar com ela.'), STUDY)
            pilot_area, pilot_fields = work_area(workspace, 'Pilot', self.tr('Jogar com um deck pronto'),
                self.tr('Escolha o deck com guia e o modelo que vai pilotá-lo.'), PILOT)
            study_area.grid(row=0, column=0, sticky='nsew')
            pilot_area.grid(row=0, column=2, sticky='nsew')

            name = tk.StringVar(value=f'Luna{index + 1}_{suffix}')
            model = tk.StringVar(value='gpt-6.2-sol')
            teacher = tk.StringVar(value='gpt-6.3-astra')
            defaults = ['adeline-humanos', 'ezuri-elfos', 'mono-verde-simples']
            default = defaults[index % len(defaults)]
            initial_deck = default if default in self.decks else next(iter(self.decks), '')
            deck = tk.StringVar(value=initial_deck)
            study_deck = tk.StringVar(value=initial_deck)
            status = tk.StringVar()
            study_deck.trace_add('write', lambda *_, s=status: s.set(''))

            study_box = ttk.Combobox(study_fields, textvariable=study_deck, state='readonly',
                                     postcommand=self.refresh, width=19)
            teacher_box = ttk.Combobox(study_fields, textvariable=teacher, state='readonly', width=18)
            study_effort = ttk.Combobox(study_fields, state='readonly', width=13)
            study_fields.columnconfigure(0, weight=1)
            study_fields.columnconfigure(1, minsize=8)
            caption(study_fields, self.tr('Deck para estudar'), study_box, 0, span=3)
            caption(study_fields, self.tr('Modelo de estudo'), teacher_box, 3)
            caption(study_fields, self.tr('Esforço'), study_effort, 3, 2)

            import_row = ttk.Frame(study_fields, style='Study.TFrame')
            import_row.grid(row=2, column=0, columnspan=3, sticky='w', pady=(5, 0))
            browse_study = ttk.Button(import_row, text=self.tr('Abrir arquivo…'), command=lambda var=study_deck: self.choose(var))
            paste = ttk.Button(import_row, text=self.tr('Colar lista…'), command=lambda i=index: self.paste_list(i))
            browse_study.pack(side='left')
            paste.pack(side='left', padx=5)

            actions = ttk.Frame(study_fields, style='Study.TFrame')
            actions.grid(row=5, column=0, columnspan=3, sticky='w', pady=(10, 0))
            teach = ttk.Button(actions, text=self.tr('Gerar guia'), style='Study.TButton',
                               command=lambda i=index: self.study(i, 'teach'))
            guide = ttk.Button(actions, text=self.tr('Ver guia'), command=lambda i=index: self.study(i, 'view'))
            stats = ttk.Button(actions, text=self.tr('Analisar'), command=lambda i=index: self.study(i, 'stats'))
            improve = ttk.Button(actions, text=self.tr('Melhorar…'), command=lambda i=index: self.study(i, 'matches'))
            for button in (teach, guide, stats, improve):
                button.pack(side='left', padx=(0, 4))

            pilot_fields.columnconfigure(0, weight=1)
            pilot_fields.columnconfigure(1, minsize=8)
            pilot_box = ttk.Combobox(pilot_fields, textvariable=model, state='readonly', width=18)
            pilot_effort = ttk.Combobox(pilot_fields, state='readonly', width=13)
            name_box = ttk.Entry(pilot_fields, textvariable=name)
            deck_box = ttk.Combobox(pilot_fields, textvariable=deck, state='readonly',
                                    postcommand=self.refresh, width=19)
            caption(pilot_fields, self.tr('Deck da partida'), deck_box, 0, span=3)
            deck_actions = ttk.Frame(pilot_fields, style='Pilot.TFrame')
            deck_actions.grid(row=2, column=0, columnspan=3, sticky='w', pady=(5, 0))
            browse_pilot = ttk.Button(deck_actions, text=self.tr('Abrir arquivo…'), command=lambda var=deck: self.choose(var))
            use_study = ttk.Button(deck_actions, text=self.tr('Usar deck do estudo'),
                                   command=lambda i=index: self.use_study_deck(i))
            browse_pilot.pack(side='left')
            use_study.pack(side='left', padx=5)
            caption(pilot_fields, self.tr('Modelo piloto'), pilot_box, 3)
            caption(pilot_fields, self.tr('Esforço'), pilot_effort, 3, 2)
            caption(pilot_fields, self.tr('Nome do bot no Nexus'), name_box, 5, span=3)
            self.inputs.extend((name_box, pilot_box))
            self.deck_boxes.extend((study_box, deck_box))
            self.study_controls.extend((teacher_box, teach, guide, stats))
            self.deck_controls.extend((browse_study, paste, improve, browse_pilot, use_study))
            self.effort_controls.extend((pilot_effort, study_effort))

            panel_status = ttk.Label(group, textvariable=status, foreground=MUTED)
            panel_status.pack(fill='x', pady=(6, 2))
            panel_status.bind('<Configure>', self.wrap_label)
            pilot_summary = ttk.Label(group, font=('Segoe UI Semibold', 12))
            pilot_summary.bind('<Configure>', self.wrap_label)
            issue = tk.StringVar()
            issue_label = ttk.Label(group, textvariable=issue, foreground=WARNING)
            issue_label.bind('<Configure>', self.wrap_label)
            intervention = ttk.Frame(group)
            choices = tk.Listbox(intervention, height=3, exportselection=False, font=('Segoe UI', 10))
            value = ttk.Entry(intervention)
            panel = {'tab': tab, 'canvas': canvas, 'name': name, 'model': model, 'deck': deck, 'study_deck': study_deck,
                     'status': status, 'status_label': panel_status, 'choices': choices, 'value': value,
                     'pause': None, 'intervention': intervention, 'issue': issue, 'issue_label': issue_label,
                     'workspace': workspace, 'pilot_summary': pilot_summary}
            panel['answer_button'] = ttk.Button(intervention, text=self.tr('Enviar escolha'),
                                                command=lambda p=panel, i=index: self.answer(p, i))
            panel['answer_button'].pack(side='right', padx=(8, 0))
            value.bind('<Return>', lambda _, p=panel, i=index: self.answer(p, i))
            panel.update(teacher=teacher, pilot_effort=pilot_effort, study_effort=study_effort,
                         pilot_box=pilot_box, teacher_box=teacher_box,
                         provider=provider, provider_box=provider_box, connect=connect,
                         active_provider='chatgpt-plan', provider_row=provider_row, api_row=api_row,
                         endpoint=endpoint, endpoint_label=endpoint_label, api_key=api_key, key_label=key_label,
                         models={'chatgpt-plan': (model.get(), teacher.get()),
                                 'antigravity': (GEMINI_MODELS[0], GEMINI_MODELS[0]),
                                 **{p: (m, '') for p, m in API_MODELS.items()}},
                         api_fields={p: (tk.StringVar(value='https://api.moonshot.ai/v1' if p == 'kimi' else ''),
                                         tk.StringVar()) for p in API_MODELS})
            provider_box.bind('<<ComboboxSelected>>', lambda _, p=panel: self.change_provider(p))
            model.trace_add('write', lambda *_, p=panel: self.update_levels(p, False))
            teacher.trace_add('write', lambda *_, p=panel: self.update_levels(p, True))
            self.panels.append(panel)
        self.refresh()
        self.resize()
        self.poll_id = root.after(100, self.poll)
        self.destroy_binding = root.bind('<Destroy>', self.cancel_poll, add='+')
        self.focus_binding = root.bind('<FocusIn>', self.reveal_focused_input, add='+')

    def tr(self, text):
        return TRANSLATIONS.get(text, text) if self.language == 'en' else text

    @staticmethod
    def saved_language():
        try:
            language = json.loads(SETTINGS_PATH.read_text(encoding='utf-8')).get('language')
            return language if language in LANGUAGES else 'en'
        except (OSError, ValueError, AttributeError, TypeError):
            return 'en'

    def worker_environment(self):
        return {**os.environ, 'NEXUS_BOT_LANGUAGE': self.language}

    def open_settings(self):
        if self.process or self.loading:
            return
        popup = tk.Toplevel(self.root)
        popup.title(self.tr('Configurações'))
        popup.transient(self.root)
        popup.grab_set()
        content = ttk.Frame(popup, padding=16)
        content.pack(fill='both', expand=True)
        ttk.Label(content, text=self.tr('Idioma do aplicativo')).pack(anchor='w')
        selected = tk.StringVar(value=self.language)
        for code, label in LANGUAGES.items():
            option = ttk.Radiobutton(content, text=label, variable=selected, value=code)
            option.pack(anchor='w', padx=(0, 60))
            if code == self.language:
                option.focus_set()

        def apply():
            language = selected.get()
            if language != self.language:
                try:
                    self.change_language(language)
                except OSError:
                    messagebox.showerror(self.tr('Configurações'), self.tr('Não foi possível salvar o idioma.'), parent=popup)
            else:
                popup.destroy()

        ttk.Button(content, text=self.tr('Aplicar'), command=apply).pack(anchor='e', pady=(8, 0))

    def change_language(self, language):
        if language not in LANGUAGES or language == self.language or self.loading or self.process:
            return
        SETTINGS_PATH.parent.mkdir(parents=True, exist_ok=True)
        temporary = SETTINGS_PATH.with_suffix('.' + secrets.token_hex(6) + '.tmp')
        try:
            temporary.write_text(json.dumps({'language': language}), encoding='utf-8')
            temporary.replace(SETTINGS_PATH)
        finally:
            temporary.unlink(missing_ok=True)
        table = self.table.get()
        password = self.password.get()
        count, mode, transport = self.count.get(), self.mode.get(), self.transport.get()
        confirmations = [var.get() for var in (self.confirm, self.antigravity_confirm, self.api_confirm)]
        selected = self.tabs.index('current')
        decks, catalog = self.decks.copy(), self.catalog.copy()
        snapshots = []
        for panel in self.panels:
            snapshots.append({
                'provider': panel['active_provider'],
                'models': {**panel['models'], panel['active_provider']: (panel['model'].get(), panel['teacher'].get())},
                'values': {key: panel[key].get() for key in ('name', 'deck', 'study_deck')},
                'api': {key: tuple(field.get() for field in fields) for key, fields in panel['api_fields'].items()},
                'efforts': (self.effort(panel, False), self.effort(panel, True)),
                'draft': panel.get('draft', ''), 'commander': panel.get('commander', ''),
            })
        root = self.root
        root.after_cancel(self.poll_id)
        root.unbind('<Destroy>', self.destroy_binding)
        root.unbind('<FocusIn>', self.focus_binding)
        geometry = root.winfo_geometry()
        for widget in root.winfo_children():
            widget.destroy()
        self.__init__(root, language)
        root.geometry(geometry)
        self.table.set(table)
        self.password.insert(0, password)
        self.count.set(count)
        self.mode.set(mode)
        self.transport.set(transport)
        for var, value in zip((self.confirm, self.antigravity_confirm, self.api_confirm), confirmations):
            var.set(value)
        self.decks.update(decks)
        if catalog:
            self.set_catalog([{'slug': slug, 'efforts': levels} for slug, levels in catalog.items()])
        for panel, snapshot in zip(self.panels, snapshots):
            panel['models'].update(snapshot['models'])
            panel['model'].set(panel['models']['chatgpt-plan'][0])
            panel['teacher'].set(panel['models']['chatgpt-plan'][1])
            panel['provider'].set(next(label for label, code in self.providers.items() if code == snapshot['provider']))
            self.change_provider(panel)
            for key, fields in snapshot['api'].items():
                for var, value in zip(panel['api_fields'][key], fields):
                    var.set(value)
            for key, value in snapshot['values'].items():
                panel[key].set(value)
            for box, level in zip((panel['pilot_effort'], panel['study_effort']), snapshot['efforts']):
                if level:
                    box.set(self.tr(EFFORTS.get(level, level)))
            panel.update(draft=snapshot['draft'], commander=snapshot['commander'])
        self.refresh()
        self.resize()
        self.tabs.select(selected)
        if not catalog:
            self.load_catalog()

    def cancel_poll(self, event):
        if event.widget is self.root:
            self.root.after_cancel(self.poll_id)

    @staticmethod
    def wrap_label(event):
        event.widget.configure(wraplength=max(80, event.width - 6))

    @staticmethod
    def sync_scroll(bar, first, last):
        bar.set(first, last)
        if float(first) > 0 or float(last) < 1:
            if not bar.winfo_manager():
                bar.pack(side='right', fill='y')
        elif bar.winfo_manager():
            bar.pack_forget()

    def reveal_focused_input(self, event):
        widget = event.widget
        if not isinstance(widget, tk.Misc):
            return
        view = widget
        while view and not isinstance(view, tk.Canvas):
            view = view.master
        if not view or view.yview() == (0.0, 1.0):
            return
        y = widget.winfo_rooty() - view.winfo_rooty()
        bottom = y + widget.winfo_height() - view.winfo_height()
        if y < 0 or bottom > 0:
            offset = y if y < 0 else bottom
            view.yview_moveto((view.canvasy(0) + offset) / max(1, view.bbox('all')[3]))

    def report(self, message, level='info', panel=None):
        foreground, background, prefix = {
            'info': (MUTED, PAPER, ''),
            'success': ('#175341', '#e1efe6', ''),
            'warning': (WARNING, '#f8ecd7', self.tr('Atenção · ')),
            'error': (ERROR, '#fae9e5', self.tr('Erro · ')),
        }[level]
        self.activity.set(prefix + message)
        self.feedback.configure(background=background, foreground=foreground)
        if panel is not None:
            panel['status'].set(message)
            panel['status_label'].configure(foreground=foreground)

    def use_study_deck(self, index):
        panel = self.panels[index]
        label = panel['study_deck'].get()
        path = self.decks.get(label)
        if not path or not path.is_file():
            return self.report(self.tr('Selecione um arquivo existente na área de estudo.'), 'error', panel)
        panel['deck'].set(label)
        self.report(self.tr('Bot {0} · Deck da partida selecionado · {1}').format(index + 1, label), 'success', panel)


    def load_catalog(self):
        if self.process or self.loading:
            return
        self.loading = True
        self.reload.state(['disabled'])
        self.settings_button.state(['disabled'])
        self.catalog_status.set(self.tr('Consultando os modelos e esforços da conta ChatGPT…'))
        self.catalog_label.configure(foreground=MUTED)
        def worker():
            try:
                result = subprocess.run(['node', str(ROOT / 'nexus-bot/src/main/js/plan-catalog.mjs')],
                    capture_output=True, encoding='utf-8', timeout=40, check=True, env=self.worker_environment(),
                    creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
                data = json.loads(result.stdout)
                if not isinstance(data, dict) or not isinstance(data.get('models', []), list):
                    raise ValueError(self.tr('Catálogo inválido'))
            except subprocess.TimeoutExpired:
                data = {'error': self.tr('O ChatGPT demorou para responder. Use Atualizar modelos para tentar novamente.')}
            except (OSError, ValueError, subprocess.SubprocessError):
                data = {'error': self.tr('Falha ao consultar modelos do ChatGPT. Use Atualizar modelos para tentar novamente.')}
            self.events.put({'type': 'catalog', **data})
        threading.Thread(target=worker, daemon=True).start()

    def set_catalog(self, models, error=None):
        self.loading = False
        if not self.process:
            self.reload.state(['!disabled'])
            self.settings_button.state(['!disabled'])
        self.catalog = {m['slug']: m['efforts'] for m in models if m.get('efforts')}
        for p in self.panels:
            if p['active_provider'] != 'chatgpt-plan':
                continue
            for var, box in (('teacher', 'teacher_box'), ('model', 'pilot_box')):
                p[box].configure(values=list(self.catalog))
                current = p[var].get()
                p[var].set(current if current in self.catalog or not self.catalog else next(iter(self.catalog)))
        error = error or (None if self.catalog else self.tr('Nenhum modelo com esforço disponível. Atualize os modelos.'))
        self.catalog_status.set(f'ChatGPT · {error}' if error else self.tr('ChatGPT · {0} modelos disponíveis').format(len(self.catalog)))
        self.catalog_label.configure(foreground=ERROR if error else MUTED)

    def change_provider(self, panel):
        provider = self.providers[panel['provider'].get()]
        panel['models'][panel['active_provider']] = (panel['model'].get(), panel['teacher'].get())
        panel['active_provider'] = provider
        chatgpt = provider == 'chatgpt-plan'
        values = list(self.catalog) if chatgpt else GEMINI_MODELS if provider == 'antigravity' else ()
        for var, box, effort_box, saved in zip(('model', 'teacher'), ('pilot_box', 'teacher_box'),
                                               ('pilot_effort', 'study_effort'), panel['models'][provider]):
            panel[effort_box].set('')
            panel[box].configure(values=values, state='readonly' if chatgpt else 'normal')
            panel[var].set(next(iter(values)) if chatgpt and values and saved not in values else saved)
            self.update_levels(panel, var == 'teacher')
        panel['connect'].configure(text=self.tr('Entrar com ChatGPT') if chatgpt else self.tr('Testar conexão'))
        panel['api_row'].pack_forget()
        if provider in API_MODELS:
            endpoint, key = panel['api_fields'][provider]
            panel['api_key'].configure(textvariable=key)
            panel['key_label'].configure(text=self.tr('Chave de API (se exigida)') if provider == 'compatible' else self.tr('Chave de API'))
            panel['endpoint'].configure(textvariable=endpoint,
                values=('https://api.moonshot.ai/v1', 'https://api.moonshot.cn/v1') if provider == 'kimi' else (),
                state='readonly' if provider == 'kimi' else 'normal')
            if provider == 'claude':
                panel['endpoint_label'].pack_forget()
                panel['endpoint'].pack_forget()
            else:
                panel['endpoint_label'].pack(side='left', padx=3, before=panel['key_label'])
                panel['endpoint'].pack(side='left', padx=3, before=panel['key_label'])
            panel['api_row'].pack(fill='x', pady=(0, 5), after=panel['provider_row'])

    def gemini_model_parts(self, model):
        if model in GEMINI_CATALOG:
            return model, None
        for base, levels in GEMINI_CATALOG.items():
            prefix = f'{base}-'
            if model.startswith(prefix):
                level = model[len(prefix):]
                if level in levels:
                    return base, level
        return None, None

    def update_levels(self, panel, study):
        model = panel['teacher' if study else 'model'].get().strip()
        box = panel['study_effort' if study else 'pilot_effort']
        provider = panel['active_provider']
        if provider == 'chatgpt-plan':
            levels = self.catalog.get(model, [])
            preset = None
        elif provider == 'antigravity':
            base, preset = self.gemini_model_parts(model)
            levels = GEMINI_CATALOG.get(base, ())
            if not base:
                box.configure(values=(), state='disabled')
                box.set(self.tr('Pelo modelo'))
                return
        else:
            box.configure(values=(), state='disabled')
            box.set(self.tr('Pelo modelo'))
            return
        box.configure(state='readonly')
        labels = [self.tr(EFFORTS.get(level, level)) for level in levels]
        current = box.get()
        box.configure(values=labels)
        default = self.tr('Médio') if study or model == 'gpt-6.2-sol' else self.tr('Baixo')
        preset_label = self.tr(EFFORTS.get(preset, preset)) if preset else None
        box.set(preset_label if preset_label in labels else current if current in labels else default if default in labels else next(iter(labels), ''))
        if self.process:
            box.state(['disabled'])

    def effort(self, panel, study):
        model = panel['teacher' if study else 'model'].get().strip()
        box = panel['study_effort' if study else 'pilot_effort']
        provider = panel['active_provider']
        if provider == 'chatgpt-plan':
            levels = self.catalog.get(model, [])
        elif provider == 'antigravity':
            base, _ = self.gemini_model_parts(model)
            levels = GEMINI_CATALOG.get(base, ())
        else:
            return None
        return next((e for e in levels if self.tr(EFFORTS.get(e, e)) == box.get()), None)

    def provider_settings(self, panel, study=False):
        provider = panel['active_provider']
        model = panel['model'].get().strip()
        selected = (panel['teacher'].get().strip() or model) if study else model
        if provider == 'antigravity':
            base, _ = self.gemini_model_parts(selected)
            level = self.effort(panel, study)
            if base and level:
                selected = f'{base}-{level}'
        settings = {'provider': provider, 'model': selected}
        if provider in API_MODELS:
            endpoint, key = panel['api_fields'][provider]
            settings.update(baseUrl=endpoint.get().strip(), apiKey=key.get().strip())
        return settings

    def confirmed(self, provider):
        return {'chatgpt-plan': self.confirm, 'antigravity': self.antigravity_confirm}.get(provider, self.api_confirm).get()

    def valid_api_settings(self, config):
        return ((config['provider'] == 'compatible' and config['baseUrl']) or
                (config['provider'] != 'compatible' and config['apiKey']))

    def connect_provider(self, index):
        panel = self.panels[index]
        config = self.provider_settings(panel)
        provider = config['provider']
        if self.loading or self.process:
            return
        if provider in API_MODELS and (not self.api_confirm.get() or not config['model'] or not self.valid_api_settings(config)):
            return self.report(self.tr('Informe o modelo e os dados da API e autorize o uso da conta.'), 'error', panel)
        self.connecting = panel
        self.report(self.tr('Conclua a autorização do ChatGPT no navegador…') if provider == 'chatgpt-plan'
                    else self.tr('Testando a conexão com o provedor…'), panel=panel)
        self.launch(ROOT / 'nexus-bot/src/main/js/connect-provider.mjs', {**config, 'confirmed': self.confirmed(provider)})

    def update_hint(self):
        n = int(self.count.get())
        self.hint.set(self.tr('Free For All · {0} ou mais jogadores · deixe {1} vaga(s) de Humano para os bots.').format(max(3, n + 1), n)
                      if self.mode.get() else self.tr('Commander 1x1 · você e um bot · deixe a segunda vaga como Humano.'))

    def resize(self, event=None):
        n = int(self.count.get())
        if n > 1:
            self.mode.set(True)
        elif event:
            self.mode.set(False)
        self.ffa.configure(state='disabled' if n > 1 else 'normal')
        self.update_hint()
        for tab in self.tabs.tabs():
            self.tabs.forget(tab)
        for i, panel in enumerate(self.panels[:n]):
            self.tabs.add(panel['tab'], text=f'Bot {i+1}')

    def refresh(self):
        for folder in (ROOT / 'nexus-bot' / 'decks', ROOT / 'decks'):
            for path in sorted(folder.glob('*.txt')):
                if path.is_file():
                    self.register(path)
        self.refresh_library()
        for widget in self.deck_boxes:
            widget.configure(values=[k for k, path in self.decks.items() if path.is_file()])

    def refresh_library(self):
        folder = Path(os.environ.get('LOCALAPPDATA', '')) / 'today.xmage.nexus/EBWebView/Default/IndexedDB/http_tauri.localhost_0.indexeddb.leveldb'
        cache = ROOT / 'nexus-bot/build/xmage-decks'
        try:
            signature = tuple(sorted((p.name, p.stat().st_size, p.stat().st_mtime_ns)
                                     for p in folder.glob('*') if p.suffix in ('.log', '.ldb')))
            if signature == self.nexus_signature and all(self.decks[k].is_file() for k in self.nexus_labels):
                return
            found = {}
            skipped = 0
            if signature:
                result = subprocess.run(['node', str(ROOT / 'nexus-bot/src/main/js/nexus-library.mjs')],
                    capture_output=True, encoding='utf-8', check=True, timeout=5,
                    creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
                data = json.loads(result.stdout)
                skipped = data['skipped']
                cache.mkdir(parents=True, exist_ok=True)
                for item in data['decks']:
                    label = item['label']
                    if label in found or (label in self.decks and label not in self.nexus_labels):
                        label += ' · ' + item['id'][:8]
                    path = cache / (item['id'] + '.txt')
                    content = item['text'].encode('utf-8')
                    if not path.exists() or path.read_bytes() != content:
                        temp = path.with_suffix('.' + secrets.token_hex(6) + '.tmp')
                        temp.write_bytes(content)
                        temp.replace(path)
                    found[label] = path
            for label in self.nexus_labels:
                self.decks.pop(label, None)
            self.decks.update(found)
            self.nexus_labels = set(found)
            self.nexus_signature = signature
            self.library.set(self.tr('XMage Nexus · {0} deck(s) de Commander encontrados').format(len(found))
                             + (self.tr(' · {0} lista(s) incompatíveis ou incompletas').format(skipped) if skipped else ''))
            self.library_label.configure(foreground=WARNING if skipped else MUTED)
        except (OSError, ValueError, subprocess.SubprocessError):
            self.library.set(self.tr('Biblioteca do Nexus indisponível. Abra a lista para tentar novamente.'))
            self.library_label.configure(foreground=ERROR)

    def register(self, path):
        label = path.stem
        if self.decks.get(label, path) != path:
            label = str(path)
        self.decks[label] = path
        return label

    def choose(self, var):
        path = filedialog.askopenfilename(initialdir=ROOT / 'decks', filetypes=[(self.tr('Deck em texto'), '*.txt'), (self.tr('Todos'), '*')])
        if path: var.set(self.register(Path(path)))

    def paste_list(self, index):
        panel = self.panels[index]
        popup = tk.Toplevel(self.root)
        popup.title(self.tr('Importar deck Commander'))
        popup.transient(self.root)
        popup.grab_set()
        ttk.Label(popup, text=self.tr('Cole 100 cartas, uma por linha, com ou sem quantidade. Exemplo  ·  36 Plains')).pack(anchor='w', padx=12, pady=8)
        ttk.Label(popup, text=self.tr('Use Commander e Deck, marque *CMDR* ou coloque o comandante primeiro.')).pack(anchor='w', padx=12)
        ttk.Label(popup, text=self.tr('Se estiver em outra posição, informe o nome do comandante aqui.')).pack(anchor='w', padx=12)
        commander = ttk.Entry(popup)
        commander.pack(fill='x', padx=12, pady=6)
        cards = ScrolledText(popup, width=74, height=22, wrap='none')
        cards.pack(fill='both', expand=True, padx=12)
        cards.insert('1.0', panel.get('draft', ''))
        commander.insert(0, panel.get('commander', ''))
        cards.focus_set()

        def save():
            panel.update(draft=cards.get('1.0', 'end-1c'), commander=commander.get().strip())
            popup.destroy()
            self.studying = panel
            self.report(self.tr('Conferindo a lista colada…'), panel=panel)
            self.launch(ROOT / 'nexus-bot/src/main/js/teach-deck.mjs',
                        {'action': 'import', 'text': panel['draft'], 'commander': panel['commander']})

        ttk.Button(popup, text=self.tr('Salvar e selecionar deck'), command=save).pack(pady=10)

    def choose_match(self, panel, matches):
        if not matches:
            self.report(self.tr('Nenhuma partida concluída encontrada para este deck.'), 'warning', panel)
            return
        self.report(self.tr('Escolha uma partida para revisar.'), panel=panel)
        popup = tk.Toplevel(self.root)
        popup.title(self.tr('Melhorar · ') + panel['study_deck'].get())
        popup.transient(self.root)
        popup.grab_set()
        ttk.Label(popup, text=self.tr('Selecione a partida e o assento que o bot deve estudar.')).pack(anchor='w', padx=12, pady=8)
        columns = (self.tr('Data local'), 'Bot', self.tr('Piloto'), self.tr('Resultado'), self.tr('Outros bots'))
        table = ttk.Treeview(popup, columns=columns, show='headings', selectmode='browse', height=10)
        for column, width in zip(columns, (145, 48, 145, 105, 300)):
            table.heading(column, text=column)
            table.column(column, width=width)
        results = {'bot_win': self.tr('Vitória'), 'opponent_win': self.tr('Derrota'), 'draw': self.tr('Empate')}
        for number, match in enumerate(matches):
            try:
                date_format = '%Y-%m-%d %H:%M' if self.language == 'en' else '%d/%m/%Y %H:%M'
                date = datetime.fromisoformat(match['at'].replace('Z', '+00:00')).astimezone().strftime(date_format)
            except (KeyError, ValueError, AttributeError):
                date = match['file'][:16]
            table.insert('', 'end', iid=str(number), values=(date, match['bot'], match.get('model', ''),
                         results.get(match.get('status'), self.tr('Fim')) + (' ✓' if match.get('reviewed') else ''), match.get('opponents', '')))
        scroll = ttk.Scrollbar(popup, orient='vertical', command=table.yview)
        table.configure(yscrollcommand=scroll.set)
        footer = ttk.Frame(popup)
        footer.pack(side='bottom', fill='x', padx=12, pady=10)
        scroll.pack(side='right', fill='y')
        table.pack(fill='both', expand=True, padx=12)
        detail = tk.StringVar()
        ttk.Label(footer, textvariable=detail).pack(side='left')

        def select(event):
            if table.selection():
                match = matches[int(table.selection()[0])]
                detail.set(match['file'] + (self.tr(' · lista antiga identificada pelo arquivo') if match.get('legacy') else ''))
                run.configure(text=self.tr('Ver revisão') if match.get('reviewed') else self.tr('Melhorar'))
                run.state(['!disabled'])

        def review():
            if not table.selection() or self.process:
                return
            match = matches[int(table.selection()[0])]
            popup.destroy()
            self.study(self.panels.index(panel), 'review' if match.get('reviewed') else 'improve', match)

        run = ttk.Button(footer, text=self.tr('Melhorar'), state='disabled', command=review)
        run.pack(side='right')
        table.bind('<<TreeviewSelect>>', select)

    def study(self, index, action, match=None):
        if self.process:
            return
        self.refresh()
        panel = self.panels[index]
        path = self.decks.get(panel['study_deck'].get())
        config = self.provider_settings(panel, study=True)
        provider = config['provider']
        confirmed = self.confirmed(provider)
        if not path or not path.is_file():
            return self.report(self.tr('Selecione um arquivo existente na área de estudo.'), 'error', panel)
        uses_model = action in ('teach', 'improve')
        if uses_model and (not confirmed or not config['model']):
            return self.report(self.tr('Autorize o uso do provedor e informe o modelo de estudo.'), 'error', panel)
        if uses_model and provider in API_MODELS and not self.valid_api_settings(config):
            return self.report(self.tr('Preencha os dados da API para estudar esta lista.'), 'error', panel)
        effort = self.effort(panel, True)
        if uses_model and provider == 'chatgpt-plan' and (self.loading or not effort):
            return self.report(self.tr('Atualize os modelos do ChatGPT e selecione o esforço de estudo.'), 'error', panel)
        self.studying = panel
        self.report(self.tr('Consultando a lista de estudo…'), panel=panel)
        self.launch(ROOT / 'nexus-bot/src/main/js/teach-deck.mjs', {
            'action': action, 'multiplayer': self.mode.get(), 'path': str(path),
            **({**config, 'confirmed': confirmed, 'reasoningEffort': effort} if uses_model else {}),
            **({'file': match['file'], 'bot': match['bot']} if match else {})})

    def show_guide(self, event):
        title = self.tr('Análise local') if event.get('stats') else self.tr('Revisão da partida') if event.get('review') else self.tr('Guia de pilotagem')
        self.report(title + ' · ' + (event.get('model') or self.tr('Disponível')), 'success', self.studying)
        popup = tk.Toplevel(self.root)
        popup.title(title + ' · ' + self.studying['study_deck'].get())
        text = ScrolledText(popup, wrap='word', width=86, height=32, padx=18, pady=14, font=('Segoe UI', 11))
        text.pack(fill='both', expand=True)
        text.insert('1.0', event['text'])
        text.configure(state='disabled')

    def start(self):
        if self.process:
            return
        self.refresh()
        panels = self.panels[:int(self.count.get())]
        bots = [{**self.provider_settings(p), 'reasoningEffort': self.effort(p, False),
                 'name': p['name'].get().strip(), 'deck': str(self.decks.get(p['deck'].get(), ''))}
                for p in panels]
        if not self.table.get().strip():
            return self.report(self.tr('Informe o nome da mesa privada.'), 'error')
        if not self.password.get() or len(self.password.get()) > 260:
            return self.report(self.tr('Informe a senha da mesa privada com até 260 caracteres.'), 'error')
        names = set()
        for index, (bot, panel) in enumerate(zip(bots, panels)):
            provider = bot['provider']
            if not re.fullmatch(r'[A-Za-z0-9_]{1,14}', bot['name']):
                message = self.tr('Use até 14 letras sem acento, números ou sublinhados no nome.')
            elif bot['name'].lower() in names:
                message = self.tr('O nome já foi usado por outro bot. Escolha um nome diferente.')
            elif not Path(bot['deck']).is_file():
                message = self.tr('Selecione um arquivo existente em Deck da partida.')
            elif not bot['model']:
                message = self.tr('Selecione ou informe o modelo piloto.')
            elif provider == 'chatgpt-plan' and (self.loading or not bot['reasoningEffort']):
                message = self.tr('Atualize os modelos do ChatGPT e selecione o esforço do piloto.')
            elif not self.confirmed(provider):
                message = self.tr('Confirme o uso da conta em {0}.').format(panel['provider'].get())
            elif provider in API_MODELS and not self.valid_api_settings(bot):
                message = self.tr('Preencha os dados da API para conectar o piloto.')
            else:
                names.add(bot['name'].lower())
                continue
            self.tabs.select(index)
            return self.report(f'Bot {index + 1} · {message}', 'error', panel)
        for panel in panels:
            panel['issue_label'].pack_forget()
            panel['issue'].set('')
            panel['status'].set('')
        self.log_path.set('')
        self.log_row.pack_forget()
        self.report(self.tr('Conectando os bots à mesa do Nexus…'))
        self.launch(Path(__file__).with_name('chatgpt-multiplayer.mjs'),
            {'confirmed': self.confirm.get(), 'antigravityConfirmed': self.antigravity_confirm.get(),
             'apiConfirmed': self.api_confirm.get(),
             'multiplayer': self.mode.get(), 'table': self.table.get().strip(), 'password': self.password.get(), 'bots': bots,
             'chatgptWebsocket': self.transport.get() == 'WebSocket', 'fullLog': True})

    def match_controls(self):
        return [self.start_button, self.settings_button, self.selector, self.transport_box, self.table_entry, self.password, *self.inputs,
                *self.deck_boxes, *self.study_controls, *self.deck_controls, *self.effort_controls,
                *self.account_controls, *(p[control] for p in self.panels for control in
                                           ('provider_box', 'connect', 'endpoint', 'api_key')), self.reload]

    def launch(self, script, config):
        process = None
        try:
            process = subprocess.Popen(['node', str(script)],
                stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, encoding='utf-8',
                env=self.worker_environment(),
                creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
            self.process = process
            self.send(config)
            if self.studying or self.connecting:
                self.process.stdin.close()
            else:
                self.password.delete(0, tk.END)
                for panel, bot in zip(self.panels, config['bots']):
                    panel['canvas'].yview_moveto(0)
                    panel['workspace'].pack_forget()
                    panel['provider_row'].pack_forget()
                    panel['api_row'].pack_forget()
                    panel['pilot_summary'].configure(text=f"{bot['name']} · {panel['deck'].get()} · {bot['model']}")
                    panel['pilot_summary'].pack(fill='x', before=panel['status_label'], pady=(6, 8))
            for widget in [*self.match_controls(), self.ffa]:
                widget.state(['disabled'])
            expected = 1 if self.studying or self.connecting else len(config['bots'])
            threading.Thread(target=self.read, args=(process, expected, bool(self.studying or self.connecting)), daemon=True).start()
        except OSError:
            if process:
                for stream in (process.stdin, process.stdout):
                    try:
                        stream.close()
                    except OSError:
                        pass
            self.studying = self.connecting = self.process = None
            self.report(self.tr('Não foi possível iniciar o executor. Confira se o Node.js está disponível e tente novamente.'), 'error')

    def send(self, value):
        self.process.stdin.write(json.dumps(value) + '\n'); self.process.stdin.flush()

    def read(self, process, expected, one_request):
        finished = set()
        reported_error = False
        exit_code = None
        try:
            with process.stdout:
                for line in process.stdout:
                    try:
                        event = json.loads(line)
                    except ValueError:
                        continue
                    if not isinstance(event, dict):
                        continue
                    kind = event.get('type')
                    if kind == 'error':
                        reported_error = True
                    elif one_request and kind in ('guide', 'provider_ready', 'imported', 'matches'):
                        finished.add(0)
                    elif kind == 'finished' and type(event.get('bot')) is int:
                        finished.add(event['bot'])
                    self.events.put(event)
            exit_code = process.wait()
        except (OSError, UnicodeError):
            pass
        finally:
            if not reported_error and (exit_code != 0 or len(finished) < expected):
                self.events.put({'type': 'error', 'message':
                    self.tr('O executor encerrou sem confirmar o resultado. Confira o Nexus e tente novamente.')})
            self.events.put({'type': 'exited'})

    def decision_issue(self, panel, code):
        provider = panel['provider'].get()
        reconnect = self.tr('Use Entrar com ChatGPT.') if provider == 'ChatGPT' else self.tr('Confira a conta e teste a conexão.')
        return {
            'quota_exhausted': self.tr('A franquia ou os créditos de {0} acabaram. Confira o saldo e os limites da conta.').format(provider),
            'budget_exhausted': self.tr('O limite de consultas do bot nesta partida foi atingido.'),
            'unavailable': self.tr('A conexão com {0} falhou durante a consulta.').format(provider),
            'timeout': self.tr('{0} não respondeu dentro do prazo.').format(provider),
            'rate_limited': self.tr('{0} limitou as consultas. Aguarde a liberação da conta.').format(provider),
            'invalid_key': self.tr('A sessão ou a chave de {0} foi recusada. {1}').format(provider, reconnect),
            'sign_in_required': self.tr('{0} exige autenticação. {1}').format(provider, reconnect),
            'plan_disabled': self.tr('A conta do ChatGPT não autorizou o Nexus a usar o plano. Use Entrar com ChatGPT.'),
            'confirmation_required': self.tr('Confirme o uso da franquia incluída do ChatGPT.'),
            'access_denied': self.tr('A conta não tem acesso ao modelo escolhido em {0}.').format(provider),
            'request_rejected': self.tr('{0} rejeitou a consulta.').format(provider),
            'unsupported_capability': self.tr('O modelo de {0} recusou um recurso usado na consulta.').format(provider),
            'missing_cli': self.tr('O Antigravity não está disponível. Confira a instalação e teste a conexão.'),
            'storage_failed': self.tr('Não foi possível acessar a sessão salva do ChatGPT.'),
            'refusal': self.tr('O modelo de {0} recusou a solicitação.').format(provider),
            'invalid_response': self.tr('{0} devolveu uma resposta inválida.').format(provider),
            'incomplete': self.tr('A resposta de {0} veio incompleta.').format(provider),
            'incomplete_priority': self.tr('O Nexus ainda não enviou todas as opções desta jogada.'),
            'incomplete_choice': self.tr('O Nexus enviou uma lista incompleta de escolhas.'),
            'invalid_choice': self.tr('A decisão recebida não é válida para a jogada atual.'),
            'no_progress': self.tr('O Nexus repetiu a mesma jogada e o bot não conseguiu avançar.'),
            'stale': self.tr('A jogada mudou antes que o bot pudesse responder.'),
        }.get(code, self.tr('O bot não conseguiu concluir esta jogada.'))

    def match_issue(self, panel, index, message, level='warning'):
        panel['issue'].set((self.tr('Erro · ') if level == 'error' else self.tr('Atenção · ')) + message)
        panel['issue_label'].configure(foreground=ERROR if level == 'error' else WARNING)
        panel['issue_label'].pack(fill='x', before=panel['status_label'], pady=(6, 0))
        self.report(f'Bot {index + 1} · {message}', level)

    def dismiss_pause(self, panel, index):
        panel['pause'] = None
        panel['intervention'].pack_forget()
        self.tabs.tab(index, text=f'Bot {index + 1}')

    def match_event(self, panel, index, event):
        kind = event['type']
        if kind == 'match_notice':
            code, notice = event.get('code'), event.get('kind')
            if notice == 'stopped':
                message = {
                    'lobby_timeout': self.tr('Tempo de espera esgotado. Confira a mesa e inicie a partida no Nexus.'),
                    'bridge_closed': self.tr('A conexão com o XMage Nexus caiu. Confira se o Nexus e a ponte local continuam abertos.'),
                    'bridge_send_failed': self.tr('A ponte local do Nexus não recebeu o comando. Confira a conexão.'),
                    'command_timeout': self.tr('O Nexus não confirmou o comando dentro do prazo.'),
                }.get(code, self.tr(MATCH_STOPS.get(event.get('stage'), 'A sessão foi interrompida. Confira o Nexus.')))
                self.match_issue(panel, index, message, 'error')
            elif notice == 'fallback':
                self.match_issue(panel, index, self.decision_issue(panel, code) + self.tr(' O bot recorreu à estratégia local.'))
            elif notice == 'rejected':
                self.match_issue(panel, index, self.tr('O Nexus recusou uma jogada do bot. Ela não foi realizada.'))
        elif kind == 'status':
            message = event.get('message', '')
            if panel['issue'].get().startswith(self.tr('Atenção · Bot pausado.')):
                paused_notice = self.tr('Atenção · Bot {0} · {1}').format(index + 1, panel['issue'].get().removeprefix(self.tr('Atenção · ')))
                panel['issue_label'].pack_forget()
                panel['issue'].set('')
                if self.activity.get() == paused_notice:
                    self.report(f'Bot {index + 1} · {message}')
            self.dismiss_pause(panel, index)
            if not message.startswith(self.tr('Ensaio interrompido na etapa ')):
                panel['status'].set(message)
            panel['status_label'].configure(foreground=MUTED)
        elif kind == 'pause':
            self.tabs.tab(index, text=self.tr('Bot {0} · Pausa').format(index + 1))
            panel['pause'] = event
            reason = self.decision_issue(panel, event.get('code'))
            answer = event.get('answer')
            expired = event.get('expired')
            notice = {
                'invalid': self.tr('Escolha inválida. Confira as opções ou os valores e tente novamente.'),
                'rejected': self.tr('O Nexus recusou a escolha. A jogada não foi realizada.'),
            }.get(event.get('notice'), '')
            action = (self.tr('O prazo desta escolha acabou. Aguarde a próxima jogada no Nexus.') if expired else
                      self.tr('Selecione uma opção e envie a escolha.') if answer == 'alternative' else
                      self.tr('Digite um número inteiro e envie a escolha.') if answer == 'integer' else
                      self.tr('Digite os valores separados por espaços e envie a escolha.') if answer == 'allocation' else
                      self.tr('Nenhuma escolha manual está disponível para esta jogada.'))
            self.match_issue(panel, index, self.tr('Bot pausado. {0} {1}').format(reason, notice or action))
            panel['status'].set(' '.join(part for part in (event.get('message'), event.get('detail'),
                                                         action if notice else '') if part))
            panel['status_label'].configure(foreground=INK)
            panel['choices'].pack_forget()
            panel['value'].pack_forget()
            panel['choices'].delete(0, tk.END)
            panel['value'].delete(0, tk.END)
            if answer and not expired:
                if answer == 'alternative':
                    for option in event.get('options', []):
                        panel['choices'].insert(tk.END, option)
                    panel['choices'].pack(side='left', fill='x', expand=True)
                else:
                    panel['value'].pack(side='left', fill='x', expand=True)
                panel['intervention'].pack(fill='x', pady=4)
            else:
                panel['intervention'].pack_forget()
        elif kind == 'submitting':
            panel['pause'] = None
            panel['intervention'].pack_forget()
            panel['status'].set(self.tr('Enviando escolha ao Nexus…'))
        elif kind == 'finished':
            self.dismiss_pause(panel, index)
            status = event.get('status')
            if status == 'incomplete':
                if not panel['issue'].get().startswith(self.tr('Erro')):
                    self.match_issue(panel, index, self.tr('A partida terminou sem resultado confirmado.'), 'error')
                return
            result = {'bot_win': self.tr('Vitória'), 'opponent_win': self.tr('Derrota'), 'draw': self.tr('Empate')}.get(status, self.tr('Partida encerrada'))
            panel['status'].set(self.tr('{0} · {1} decisões do modelo').format(result, event.get('modelDecisions', 0)))
            if event.get('cleanupConfirmed') is False:
                self.match_issue(panel, index, self.tr('O Nexus não confirmou a saída do bot. Confira a vaga na mesa.'))
            elif not self.activity.get().startswith((self.tr('Erro'), self.tr('Atenção'))):
                self.report(f'Bot {index + 1} · {result}', 'success')

    def poll(self):
        self.root.after_cancel(self.poll_id)
        try:
            while True:
                event = self.events.get_nowait()
                kind, index = event.get('type'), event.get('bot')
                if type(index) is int and 0 <= index < len(self.tabs.tabs()):
                    self.match_event(self.panels[index], index, event)
                elif kind == 'log':
                    self.log_path.set(event.get('path', self.tr('indisponível')))
                    self.log_row.pack(fill='x', before=self.library_label, pady=(0, 4))
                elif kind == 'catalog':
                    self.set_catalog(event.get('models', []), event.get('error'))
                elif kind == 'study' and self.studying:
                    self.report(event['message'], panel=self.studying)
                elif kind == 'guide' and self.studying:
                    self.show_guide(event)
                elif kind == 'imported' and self.studying:
                    self.studying['study_deck'].set(self.register(Path(event['path'])))
                    self.studying.update(draft='', commander='')
                    self.report(self.tr('Lista salva no estudo. Use Gerar guia para preparar o deck.'),
                                'success', self.studying)
                elif kind == 'matches' and self.studying:
                    self.choose_match(self.studying, event['matches'])
                elif kind == 'provider_ready' and self.connecting:
                    level = 'warning' if event.get('planEnabled') is False else 'success'
                    self.report(event['message'], level, self.connecting)
                elif kind == 'error':
                    self.report(event.get('message') or self.tr('A operação falhou. Tente novamente.'), 'error',
                                self.studying or self.connecting)
                elif kind == 'exited':
                    self.process = None
                    refresh_catalog = self.connecting and self.connecting['active_provider'] == 'chatgpt-plan'
                    self.studying = self.connecting = None
                    for widget in self.match_controls():
                        widget.state(['!disabled'])
                    if self.loading:
                        self.reload.state(['disabled'])
                        self.settings_button.state(['disabled'])
                    self.ffa.state(['disabled' if int(self.count.get()) > 1 else '!disabled'])
                    for index, panel in enumerate(self.panels):
                        if not panel['workspace'].winfo_manager():
                            panel['pilot_summary'].pack_forget()
                            anchor = panel['issue_label'] if panel['issue_label'].winfo_manager() else panel['status_label']
                            panel['provider_row'].pack(fill='x', before=anchor, pady=(0, 8))
                            if panel['active_provider'] in API_MODELS:
                                panel['api_row'].pack(fill='x', pady=(0, 5), after=panel['provider_row'])
                            panel['workspace'].pack(fill='x', after=panel['api_row'] if
                                                    panel['active_provider'] in API_MODELS else panel['provider_row'])
                        self.update_levels(panel, False)
                        self.update_levels(panel, True)
                        if index < len(self.tabs.tabs()):
                            self.dismiss_pause(panel, index)
                    if refresh_catalog:
                        self.load_catalog()
        except Empty:
            pass
        finally:
            self.poll_id = self.root.after(100, self.poll)

    def answer(self, panel, index):
        pause = panel['pause']
        if not pause or not self.process or pause.get('expired'):
            return
        if pause.get('answer') == 'alternative':
            selected = panel['choices'].curselection()
            value = str(selected[0] + 1) if selected else ''
        else:
            value = panel['value'].get().strip()
        if not value:
            return self.report(self.tr('Selecione uma opção ou preencha o valor antes de enviar a escolha.'), 'error')
        if len(value) > 1600:
            return self.report(self.tr('A escolha é longa demais. Digite somente os valores pedidos pelo Nexus.'), 'error')
        try:
            self.send({'type': 'answer', 'bot': index, 'id': pause['id'], 'input': value})
        except (OSError, ValueError):
            return self.report(self.tr('Não foi possível enviar a escolha. O executor perdeu a conexão.'), 'error')
        panel['pause'] = None
        panel['intervention'].pack_forget()
        panel['status'].set(self.tr('Aguardando confirmação do Nexus…'))


    def close(self):
        if self.process and self.connecting:
            if not messagebox.askyesno(self.tr('Conexão'), self.tr('Cancelar a conexão e fechar a janela?')): return
            self.process.terminate()
            self.root.destroy()
            return
        if self.process and self.studying:
            messagebox.showinfo(self.tr('Estudo'), self.tr('Aguarde o término do estudo antes de fechar.'))
            return
        if self.process and not messagebox.askyesno(self.tr('Encerrar'), self.tr('Os bots podem abandonar a partida. Encerrar?')): return
        if self.process:
            try: self.send({'type': 'cancel'})
            except OSError: pass
        self.root.destroy()

if __name__ == '__main__':
    window = tk.Tk(); app = Window(window); app.load_catalog(); window.mainloop()

