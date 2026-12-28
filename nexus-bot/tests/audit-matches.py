"""Resumo local por sessão e assento. Não exporta mãos, nomes de usuários ou IDs de cartas."""
from collections import Counter, defaultdict
from datetime import datetime
import json
from pathlib import Path
from statistics import median
from math import ceil

def lines(path):
    with path.open('rb') as source:
        yield from source

def summarize(path):
    seats = defaultdict(Counter)
    calls = defaultdict(list)
    questions = {}
    transport = '?'
    start = end = None
    for line in lines(path):
        if b'"type":"bridge_' in line[:65]:
            continue
        try:
            event = json.loads(line)
        except ValueError:
            raise ValueError(f'Linha de log inválida em {path.name}')
        if not isinstance(event, dict) or 'at' not in event:
            continue
        end = datetime.fromisoformat(event['at'].replace('Z','+00:00'))
        start = start or end
        kind = event.get('type')
        if kind == 'match_setup':
            transport = event.get('chatgptTransport', '?')
        bot = event.get('bot')
        if not bot:
            continue
        stats = seats[bot]
        if kind == 'question':
            decision = event['decision']
            questions[bot, decision['key']['questionId']] = (
                end, decision.get('combat') or decision['method'], event.get('turn') or 0)
            stats['turn'] = max(stats['turn'], event.get('turn') or 0)
        if kind == 'model_usage':
            if any(event.get(k) is None for k in ('inputTokens','outputTokens','cachedTokens','totalTokens')):
                stats['partial'] += 1
            if event.get('reasoningTokens') is not None:
                stats['reasoningEvents'] += 1
                stats['reasoning'] += event['reasoningTokens']
            for key in ('inputTokens', 'cachedTokens', 'outputTokens', 'totalTokens'):
                stats[key] += event.get(key) or 0
            when, method, turn = questions.get((bot,event['questionId']), (None,'?',0))
            calls[bot].append((event.get('totalTokens') or 0, event['questionId'], method, turn,
                               (end-when).total_seconds() if when else None))
        if kind == 'selection':
            stats[event['source']] += 1
        if kind == 'answer' and event.get('accepted'):
            stats['accepted'] += 1
        stats[kind] += 1
    if not questions:
        return
    print(path.stem,transport,end-start)
    for bot, s in sorted(seats.items()):
        print(bot, *(s[k] for k in 'turn question accepted model forced local pause manual payment_cancel no_progress'.split()))
        if not calls[bot]:
            print('sem telemetria de tokens')
            continue
        if s['partial']:
            print('contadores incompletos em',s['partial'],'chamadas, totais parciais')
        if s['reasoningEvents']:
            print('raciocínio incluído na saída',s['reasoning'],'em',s['reasoningEvents'],'chamadas')
        times = sorted(c[4] for c in calls[bot] if c[4] is not None)
        methods = Counter()
        for cost, _, method, _, _ in calls[bot]:
            methods[method] += cost
        print('uso',s['model_usage'],s['inputTokens'],s['cachedTokens'],s['outputTokens'],s['totalTokens'],
              'pico',max(calls[bot]),'mediana/p95 (s)', (median(times),times[ceil(.95*len(times))-1]) if times else '?')
        print(dict(methods.most_common()))

if __name__ == '__main__':
    print('bot turno perguntas aceitas modelo forçadas locais pausas manuais sem_fonte sem_progresso')
    print('uso consultas entrada cache saída total')
    for path in sorted((Path(__file__).resolve().parents[1]/'logs').glob('*.jsonl')):
        summarize(path)
