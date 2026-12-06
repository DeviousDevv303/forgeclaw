"""Error miner: reads a graded suite (cases + the model's predictions) and turns misses into failure patterns — expected vs
chosen tool, expected vs chosen route, malformed output — then sends each pattern to the bots that can fix it
(grade.failure). It sends patterns and counts, never the exam prompts themselves."""
import json
import re

from .bus import tool_owner

_ROUTE = re.compile(r'<\|route:(\w+)\|>')
_NAME = re.compile(r'<\|call\|>\s*\{\s*"name"\s*:\s*"([^"]+)"')


def first_move(output):
    r = _ROUTE.search(output or '')
    n = _NAME.search(output or '')
    return (r.group(1) if r else None), (n.group(1) if n else None)


def mine(cases_path, preds_path, suite):
    cases = {}
    with open(cases_path, encoding='utf-8') as f:
        for line in f:
            if line.strip():
                c = json.loads(line)
                if isinstance(c, dict) and 'id' in c and 'expect' in c:
                    cases[c['id']] = c
    patterns = {}
    with open(preds_path, encoding='utf-8') as f:
        for line in f:
            if not line.strip():
                continue
            p = json.loads(line)
            c = cases.get(p.get('id'))
            if not c:
                continue
            exp = c['expect']
            route, tool = first_move(p.get('output', ''))
            if route is None:
                key = ('malformed', c.get('kind'), exp.get('route'), exp.get('tool'), None, None)
            elif route != exp.get('route'):
                key = ('wrong_route', c.get('kind'), exp.get('route'), exp.get('tool'), route, tool)
            elif exp.get('tool') and tool != exp.get('tool'):
                key = ('wrong_tool', c.get('kind'), exp.get('route'), exp.get('tool'), route, tool)
            else:
                continue
            patterns[key] = patterns.get(key, 0) + 1
    return [{'suite': suite, 'pattern': k[0], 'lane': k[1], 'expected_route': k[2], 'expected_tool': k[3],
             'chosen_route': k[4], 'chosen_tool': k[5], 'count': n} for k, n in sorted(patterns.items(), key=lambda kv: -kv[1])]


def recipients(pattern, graph):
    owners = tool_owner(graph)
    out = set(graph.get('lane_owners', {}).get(pattern['lane'] or '', []))
    if pattern['expected_tool'] in owners:
        out.add(owners[pattern['expected_tool']])
    if pattern['pattern'] in ('wrong_tool', 'wrong_route'):
        out.add('confusion_pairs')
    return sorted(out & {n for n, v in graph['nodes'].items() if v['kind'] == 'subject'})


def publish(bus, patterns, graph, run_id=None):
    sent = 0
    for p in patterns:
        for bot in recipients(p, graph):
            bus.publish('error_miner', 'grade.failure', p, to=bot, run_id=run_id)
            sent += 1
    return sent
