import importlib.util
import unittest
from pathlib import Path

path = Path(__file__).with_name('chatgpt-multiplayer-gui.py')
spec = importlib.util.spec_from_file_location('bot_gui', path)
gui = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gui)

class Field:
    def __init__(self, value): self.value = value
    def get(self): return self.value

class GuiTransportTest(unittest.TestCase):
    def test_start_forwards_transport_and_enables_full_log(self):
        for transport in ('HTTP', 'WebSocket'):
            with self.subTest(transport=transport):
                window = gui.Window.__new__(gui.Window)
                panel = {key: Field(value) for key, value in {
                    'provider': 'ChatGPT', 'name': 'Luna', 'model': 'gpt-6-luna',
                    'deck': 'Adeline'}.items()}
                window.panels = [panel]
                panel['active_provider'] = 'chatgpt-plan'
                window.count, window.confirm, window.antigravity_confirm = Field('1'), Field(True), Field(False)
                window.api_confirm = Field(False)
                window.loading, window.effort = False, lambda p, teacher: 'medium'
                window.table, window.password, window.mode = Field('Duel'), Field('test'), Field(False)
                window.transport = Field(transport)
                window.refresh = lambda: None
                window.decks = {'Adeline': gui.ROOT / 'nexus-bot/decks/adeline-humanos.txt'}
                output = []
                window.launch = lambda script, config: output.append(config)
                window.start()
                self.assertEqual(len(output), 1)
                self.assertEqual(output[0]['chatgptWebsocket'], transport == 'WebSocket')
                self.assertTrue(output[0]['fullLog'])
                self.assertEqual(output[0]['bots'][0]['reasoningEffort'], 'medium')

if __name__ == '__main__':
    unittest.main()
