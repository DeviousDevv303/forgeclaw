"""Coverage scout: counts what the pools actually teach — calls per tool, rows per route — and tells the owning bot when a
tool is under-taught (coverage.gap). Reads any number of pool files, the VM bots' included."""
import glob
import json
import os
import re

from . import grammar
from .bus import tool_teachers

_NAME = re.compile(r'<\|call\|>\{"name":\s*"([^"]+)"')
_ROUTE = re.compile(r'^<\|route:(\w+)\|>')


def count(pool_paths):
    tools, routes, rows = {}, {}, 0
    for path in pool_paths:
        with open(path, encoding='utf-8') as f:
            for line in f:
                if not line.strip():
                    continue
                text = json.loads(line).get('text', '')
                rows += 1
                for n in _NAME.findall(text):
                    tools[n] = tools.get(n, 0) + 1
                m = _ROUTE.match(text)
                if m:
                    routes[m.group(1)] = routes.get(m.group(1), 0) + 1
    return {'rows': rows, 'tools': tools, 'routes': routes}


def gaps(counts, graph, min_share=0.005, min_calls=20):
    """Tools under min(min_calls, min_share of all calls), grouped by every bot that teaches them (owner and helpers).
    Unowned tools are listed separately."""
    total = sum(counts['tools'].values())
    floor = max(min_calls, int(total * min_share)) if total else min_calls
    teachers = tool_teachers(graph)
    untaught = {t for v in graph['nodes'].values() for t in v.get('untaught', {})}
    by_bot, unowned = {}, []
    for tool in sorted(grammar.TOOLS):
        n = counts['tools'].get(tool, 0)
        if n >= floor or tool in untaught:
            continue
        if teachers.get(tool):
            for bot in teachers[tool]:
                by_bot.setdefault(bot, []).append({'tool': tool, 'calls': n})
        else:
            unowned.append(tool)
    return by_bot, unowned, floor


def scout(bus, pool_paths, graph, run_id=None, **kw):
    counts = count(pool_paths)
    by_bot, unowned, floor = gaps(counts, graph, **kw)
    for bot, items in by_bot.items():
        bus.publish('coverage_scout', 'coverage.gap', {'tools': [i['tool'] for i in items], 'detail': items, 'floor': floor},
                    to=bot, run_id=run_id)
    return {'counts': counts, 'gaps': by_bot, 'unowned': unowned, 'floor': floor}


def pools_in(*dirs):
    out = []
    for d in dirs:
        out += sorted(glob.glob(os.path.join(os.path.expanduser(d), '*.jsonl')))
    return out
