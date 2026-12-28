"""Offline smoke test for the stable Windows launcher and seat selection."""
import json
from io import StringIO
import runpy
from pathlib import Path
from tempfile import TemporaryDirectory
import tkinter as tk
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
GUI = Path(__file__).with_name('chatgpt-multiplayer-gui.py')


class LauncherTest(unittest.TestCase):
    def test_switch_language_keeps_setup_and_persists_preference(self):
        root = tk.Tk()
        root.withdraw()
        self.addCleanup(root.destroy)
        window_class = runpy.run_path(str(GUI))['Window']
        window = window_class(root, 'en')
        window.set_catalog([{'slug': 'gpt-6.2-sol', 'efforts': ['low', 'medium']}])
        window.table.set('Commander practice')
        window.password.insert(0, 'test-password')
        panel = window.panels[0]
        panel['study_deck'].set('ezuri-elfos')
        panel['pilot_effort'].set('Medium')
        self.assertEqual(window.settings_button.cget('text'), 'Settings')
        self.assertEqual(window.start_button.cget('text'), 'Connect to table')
        window.events.put({'type': 'match_notice', 'bot': 0, 'kind': 'fallback', 'code': 'quota_exhausted'})
        window.poll()
        self.assertIn('allowance or credits have run out', window.activity.get())
        with TemporaryDirectory() as directory:
            settings = Path(directory) / 'settings.json'
            with patch.dict(window_class.saved_language.__globals__, SETTINGS_PATH=settings):
                window.change_language('pt')
                self.assertEqual(window_class.saved_language(), 'pt')
                self.assertEqual(window.settings_button.cget('text'), 'Configurações')
                self.assertEqual(window.panels[0]['pilot_effort'].get(), 'Médio')
                self.assertEqual(window.panels[0]['study_deck'].get(), 'ezuri-elfos')
                self.assertEqual(window.table.get(), 'Commander practice')
                self.assertEqual(window.password.get(), 'test-password')
                window.change_language('en')
                self.assertEqual(window_class.saved_language(), 'en')
                self.assertEqual(window.panels[0]['pilot_effort'].get(), 'Medium')

    def test_study_uses_separate_model_and_no_table_credentials(self):
        root = tk.Tk()
        root.withdraw()
        self.addCleanup(root.destroy)
        window = runpy.run_path(str(GUI))['Window'](root, 'pt')
        window.set_catalog([{'slug': 'gpt-6-luna', 'efforts': ['low','medium']},
                            {'slug': 'professor', 'efforts': ['medium','high','ultra']}])
        panel = window.panels[1]
        panel['teacher'].set('professor')
        panel['study_effort'].set('Alto')
        self.assertEqual(window.effort(window.panels[0], True), 'medium')
        self.assertEqual(window.effort(panel, False), 'low')
        window.password.insert(0, 'privado')
        with patch('subprocess.Popen') as process, patch('threading.Thread'), patch('tkinter.messagebox.showerror'):
            window.study(1, 'teach')
            process.assert_not_called()
            window.confirm.set(True)
            window.study(1, 'teach')
            config = json.loads(process.return_value.stdin.write.call_args.args[0])
            self.assertEqual(config['model'], 'professor')
            self.assertEqual(config['reasoningEffort'], 'high')
            self.assertNotIn('password', config)
            self.assertEqual(window.password.get(), 'privado')
            self.assertTrue(window.start_button.instate(['disabled']))
            window.events.put({'type': 'guide', 'text': 'teste', 'model': 'professor'})
            window.events.put({'type': 'exited'})
            window.poll()
            self.assertIn('professor', panel['status'].get())
            self.assertFalse(window.start_button.instate(['disabled']))

    def test_entry_point(self):
        launcher = (ROOT / 'Iniciar Bots.cmd').read_text()
        self.assertIn('%~dp0', launcher)
        self.assertIn(str(GUI.relative_to(ROOT)), launcher)

    def test_study_selection_changes_the_pilot_deck_only_on_request(self):
        root = tk.Tk()
        root.withdraw()
        self.addCleanup(root.destroy)
        window = runpy.run_path(str(GUI))['Window'](root, 'pt')
        panel = window.panels[0]
        original = panel['deck'].get()
        panel['study_deck'].set('ezuri-elfos')
        with patch.object(window, 'launch') as launch:
            window.study(0, 'view')
            self.assertEqual(Path(launch.call_args.args[1]['path']), window.decks['ezuri-elfos'])
        self.assertEqual(panel['deck'].get(), original)
        window.use_study_deck(0)
        self.assertEqual(panel['deck'].get(), 'ezuri-elfos')

    def test_match_displays_quota_network_and_rejected_choice(self):
        root = tk.Tk()
        root.withdraw()
        self.addCleanup(root.destroy)
        window = runpy.run_path(str(GUI))['Window'](root, 'pt')
        panel = window.panels[1]
        for event in (
            {'type': 'match_notice', 'bot': 1, 'kind': 'fallback', 'code': 'quota_exhausted'},
            {'type': 'status', 'bot': 1, 'message': 'Partida em andamento'},
        ):
            window.events.put(event)
        window.poll()
        self.assertIn('créditos', window.activity.get())
        self.assertIn('estratégia local', panel['issue'].get())
        window.events.put({'type': 'pause', 'bot': 1, 'id': 4, 'code': 'unavailable',
                           'answer': 'alternative', 'options': ['Sim', 'Não'], 'notice': 'rejected'})
        window.poll()
        self.assertIn('conexão com ChatGPT falhou', window.activity.get())
        self.assertIn('não foi realizada', window.activity.get())
        self.assertEqual(panel['choices'].get(0, tk.END), ('Sim', 'Não'))
        self.assertEqual(panel['intervention'].winfo_manager(), 'pack')

    def test_executor_exit_without_result_is_visible(self):
        root = tk.Tk()
        root.withdraw()
        self.addCleanup(root.destroy)
        window = runpy.run_path(str(GUI))['Window'](root, 'pt')
        with patch('subprocess.Popen') as process:
            process.return_value.stdout = StringIO('{"type":"finished","bot":0}\n')
            process.return_value.wait.return_value = 0
            window.read(process.return_value, 2, False)
        window.poll()
        self.assertIn('executor encerrou sem confirmar o resultado', window.activity.get())

    def test_mixed_providers_send_independent_pilot_settings(self):
        root = tk.Tk()
        root.withdraw()
        self.addCleanup(root.destroy)
        window = runpy.run_path(str(GUI))['Window'](root, 'pt')
        models = [{'slug': 'gpt-6-luna', 'efforts': ['low']}]
        window.set_catalog(models)
        panel = window.panels[1]
        panel['provider'].set('Gemini (Antigravity)')
        window.change_provider(panel)
        window.set_catalog(models)
        self.assertEqual(panel['model'].get(), 'gemini-helium')
        self.assertFalse(panel['pilot_effort'].instate(['disabled']))
        self.assertEqual(panel['pilot_effort']['values'], ('Baixo', 'Médio', 'Alto', 'Muito alto'))
        self.assertEqual(panel['pilot_effort'].get(), 'Baixo')
        self.assertEqual(panel['teacher'].get(), 'gemini-helium')
        self.assertFalse(panel['study_effort'].instate(['disabled']))
        self.assertEqual(panel['study_effort'].get(), 'Médio')
        self.assertEqual(window.provider_settings(panel)['model'], 'gemini-helium-low')
        self.assertEqual(window.provider_settings(panel, study=True)['model'], 'gemini-helium-medium')
        panel['pilot_effort'].set('Alto')
        panel['teacher'].set('gemini-4-hydrogen')
        panel['study_effort'].set('Muito alto')
        self.assertEqual(window.provider_settings(panel)['model'], 'gemini-helium-high')
        self.assertEqual(window.provider_settings(panel, study=True)['model'], 'gemini-4-hydrogen-xhigh')
        panel['model'].set('gemini-helium-medium')
        self.assertEqual(panel['pilot_effort'].get(), 'Médio')
        self.assertEqual(window.provider_settings(panel)['model'], 'gemini-helium-medium')
        panel['model'].set('gemini-helium')
        panel['pilot_effort'].set('Alto')
        window.table.set('Mesa de teste')
        window.password.insert(0, 'test')
        window.confirm.set(True)
        with patch.object(window, 'launch') as launch, patch('tkinter.messagebox.showerror'):
            window.start()
            launch.assert_not_called()
            window.antigravity_confirm.set(True)
            window.start()
            config = launch.call_args.args[1]
            self.assertEqual([bot['provider'] for bot in config['bots']], ['chatgpt-plan', 'antigravity'])
            self.assertEqual([bot['model'] for bot in config['bots']], ['gpt-6-luna', 'gemini-helium-high'])
            self.assertEqual([bot['reasoningEffort'] for bot in config['bots']], ['low', 'high'])
            self.assertTrue(config['antigravityConfirmed'])

    def test_api_provider_can_study_and_play_without_chatgpt(self):
        root = tk.Tk()
        root.withdraw()
        self.addCleanup(root.destroy)
        window = runpy.run_path(str(GUI))['Window'](root, 'pt')
        window.count.set('1')
        window.resize(True)
        panel = window.panels[0]
        panel['provider'].set('Kimi (API)')
        window.change_provider(panel)
        panel['api_fields']['kimi'][1].set('chave-ficticia')
        panel['teacher'].set('estudo-kimi')
        window.api_confirm.set(True)
        with patch.object(window, 'launch') as launch:
            window.study(0, 'teach')
            config = launch.call_args.args[1]
            self.assertEqual(config['provider'], 'kimi')
            self.assertEqual(config['model'], 'estudo-kimi')
            self.assertEqual(config['apiKey'], 'chave-ficticia')
            self.assertNotIn('password', config)
            window.table.set('Mesa de teste')
            window.password.insert(0, 'senha-de-teste')
            window.start()
            self.assertEqual(launch.call_args.args[1]['bots'][0]['provider'], 'kimi')
            self.assertFalse(launch.call_args.args[1]['confirmed'])
            panel['provider'].set('Claude (API)')
            window.change_provider(panel)
            self.assertEqual(window.provider_settings(panel)['apiKey'], '')
            panel['provider'].set('Kimi (API)')
            window.change_provider(panel)
            self.assertEqual(window.provider_settings(panel, study=True)['model'], 'estudo-kimi')

    def test_seats(self):
        root = tk.Tk()
        root.withdraw()
        self.addCleanup(root.destroy)
        window = runpy.run_path(str(GUI))['Window'](root, 'pt')
        window.set_catalog([{'slug': 'gpt-6-luna', 'efforts': ['low','medium']},
                            {'slug': 'professor', 'efforts': ['medium','high','ultra']}])
        self.assertIn('jodah-caos', window.decks)
        self.assertIn('ezuri-elfos', window.decks)
        window.panels[1]['deck'].set('jodah-caos')
        for count in (1, 2, 3, 7):
            window.count.set(str(count))
            window.resize(True)
            self.assertEqual(len(window.tabs.tabs()), count)
            self.assertEqual(window.mode.get(), count > 1)
        window.confirm.set(True)
        window.panels[1]['model'].set('professor')
        window.panels[1]['pilot_effort'].set('Ultra')
        self.assertEqual(window.panels[1]['pilot_effort']['values'], ('Médio','Alto','Ultra'))
        window.table.set('Mesa de teste')
        window.password.insert(0, 'test')
        with patch('subprocess.Popen') as process, patch('threading.Thread'):
            window.start()
            config = json.loads(process.return_value.stdin.write.call_args.args[0])
            self.assertEqual(len(config['bots']), 7)
            self.assertEqual([b['reasoningEffort'] for b in config['bots'][:2]], ['low','ultra'])
            self.assertEqual(Path(config['bots'][1]['deck']), ROOT / 'decks/jodah-caos.txt')
            window.events.put({'type': 'pause', 'bot': 6, 'id': 12})
            window.poll()
            self.assertEqual(window.panels[6]['pause']['id'], 12)


if __name__ == '__main__':
    unittest.main()
