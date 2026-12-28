"""One Groq Free request through a Nexus test seat, using a private terminal."""

import argparse
import getpass
from pathlib import Path
import subprocess
import sys
import warnings


def main():
    parser = argparse.ArgumentParser(description="Testa uma decisão sintética do Nexus no Groq Free.")
    parser.add_argument("--free", action="store_true", help="Confirma que a chave pertence a uma organização Groq Free.")
    parser.add_argument("--nexus", action="store_true", help="Usa o servidor Nexus local e dois assentos de teste.")
    args = parser.parse_args()
    if not args.free:
        parser.error("Use --free após conferir o plano da organização no console do Groq.")
    if not sys.stdin.isatty():
        parser.error("Abra um terminal interativo para inserir a chave sem eco.")

    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", getpass.GetPassWarning)
            key = getpass.getpass("Chave Groq: ")
        if not key:
            parser.error("Credencial vazia.")
        command = ["node", str(Path(__file__).with_suffix(".mjs"))]
        if args.nexus:
            command.append("--nexus")
        return subprocess.run(
            command, input=key, text=True, encoding="utf-8", timeout=90 if args.nexus else 20, check=False,
        ).returncode
    except getpass.GetPassWarning:
        parser.error("A proteção contra eco não está disponível neste terminal.")
    except FileNotFoundError:
        parser.error("Node.js 24 indisponível no PATH.")
    except subprocess.TimeoutExpired:
        parser.exit(1, "O teste excedeu o prazo de execução.\n")
    except (KeyboardInterrupt, EOFError):
        parser.exit(1, "Entrada cancelada.\n")


if __name__ == "__main__":
    sys.exit(main())
