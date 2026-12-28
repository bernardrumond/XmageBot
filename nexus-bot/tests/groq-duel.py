"""Start a private Nexus duel from an interactive terminal."""

import argparse
import getpass
from pathlib import Path
import os
import re
import subprocess
import sys
import warnings


def main():
    parser = argparse.ArgumentParser(description="Joga Commander 1x1 no Nexus com Groq Free ou com seu plano ChatGPT.")
    provider = parser.add_mutually_exclusive_group(required=True)
    provider.add_argument("--free", action="store_true", help="Confirma que a chave pertence à organização Groq Free.")
    provider.add_argument("--chatgpt-plan", action="store_true", help="Usa uma conta autorizada via Entrar com ChatGPT.")
    parser.add_argument("--profile", help="Número da conta retornado pelo comando chatgpt-plan.mjs contas.")
    parser.add_argument("--model", help="Identificador retornado pelo catálogo da conta ChatGPT.")
    parser.add_argument("--included-usage-only", action="store_true", help="Confirma que o Nexus só pode usar a franquia incluída no plano ChatGPT.")
    parser.add_argument("--table", required=True, help="Título exato da mesa privada criada no Nexus.")
    parser.add_argument("--bot", help="Nome da conta do bot no Nexus, até 14 caracteres.")
    parser.add_argument("--room-pipe", help=argparse.SUPPRESS)
    args = parser.parse_args()

    if args.chatgpt_plan and (not re.fullmatch(r"[1-9]\d{0,5}", args.profile or "", re.ASCII) or
                              not args.model or not args.included_usage_only):
        parser.error("Informe --profile, --model e --included-usage-only após conferir os limites em https://chatgpt.com/settings/usage.")
    if args.free and (args.profile or args.model or args.included_usage_only):
        parser.error("As opções de conta, modelo e franquia se aplicam ao plano ChatGPT.")
    if not sys.stdin.isatty():
        parser.error("Abra um terminal interativo para inserir os segredos sem eco.")
    if args.room_pipe and (os.name != "nt" or not re.fullmatch(r"[0-9a-f]{24}", args.room_pipe)):
        parser.error("Canal local inválido.")

    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", getpass.GetPassWarning)
            if args.room_pipe:
                try:
                    with open(r"\\.\pipe\codex-nexus-t31-" + args.room_pipe, "rb", buffering=0) as channel:
                        password = channel.read(64).decode("ascii")
                except (OSError, UnicodeError):
                    parser.error("O repasse local da senha expirou. Defina uma nova senha na mesa.")
            else:
                password = getpass.getpass("Senha temporária da mesa: ")
            key = getpass.getpass("Chave Groq Free: ") if args.free else ""
        if (args.free and not key) or not password or '\n' in key + password or '\r' in key + password:
            parser.error("Confira os campos privados.")

        print("O bot vai procurar a mesa privada no Nexus local.", flush=True)
        bot = args.bot or ("GroqT31" if args.free else "ChatGPTNexus")
        confirmation = "--free" if args.free else "--included-usage-only"
        command = ["node", str(Path(__file__).with_suffix(".mjs")), confirmation, args.table, bot]
        if args.chatgpt_plan:
            command.extend(["--terminal", args.profile, args.model])
        return subprocess.run(command, input=f"{key}\n{password}\n", encoding="utf-8", check=False).returncode
    except getpass.GetPassWarning:
        parser.error("A proteção contra eco está indisponível neste terminal.")
    except FileNotFoundError:
        parser.error("Node.js 24 indisponível no PATH.")
    except (KeyboardInterrupt, EOFError):
        parser.exit(1, "Entrada ou partida cancelada.\n")


if __name__ == "__main__":
    sys.exit(main())
