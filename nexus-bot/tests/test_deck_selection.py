"""Verifica os decks selecionados sem modificar os arquivos de origem."""
from collections import Counter
from hashlib import sha256
import json
from pathlib import Path
import re
import unittest

ROOT = Path(__file__).resolve().parents[2]


def read_deck(path):
    counts = Counter()
    for line in path.read_text(encoding="utf-8-sig").splitlines():
        if not line.strip():
            continue
        match = re.fullmatch(r"(\d+) (.+)", line.strip())
        if not match:
            raise ValueError(f"Linha inválida em {path}")
        counts[match[2]] += int(match[1])
    return counts


class DeckSelectionTest(unittest.TestCase):
    def test_originals_unchanged(self):
        manifest = json.loads((ROOT / "nexus-bot/decks/originais-sha256.json").read_text(encoding="utf-8"))
        for name, digest in manifest.items():
            with self.subTest(name=name):
                self.assertEqual(sha256((ROOT / name).read_bytes()).hexdigest(), digest)

    def test_selected_lists(self):
        for name, commander, basics in [
            ("nexus-bot/decks/mono-verde-simples.txt", "Terrian, World Tyrant", {"Forest"}),
            ("decks/jodah-caos.txt", "Jodah, Archmage Eternal", {"Forest", "Island", "Mountain", "Plains", "Swamp"}),
        ]:
            with self.subTest(name=name):
                counts = read_deck(ROOT / name)
                self.assertEqual(sum(counts.values()), 100)
                self.assertEqual(counts[commander], 1)
                self.assertTrue(all(n == 1 for card, n in counts.items() if card not in basics))


if __name__ == "__main__":
    unittest.main()
