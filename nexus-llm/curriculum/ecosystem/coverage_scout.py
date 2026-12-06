"""Coverage scout: counts what the pools actually teach — calls per tool, rows per route — and tells the owning bot when a
tool is under-taught (coverage.gap). Reads any number of pool files, the VM bots' included."""
import glob
import hashlib
import json
import os
import re

from . import grammar
from .bus import tool_teachers

_NAME = re.compile(r'<\|call\|>\{"name":\s*"([^"]+)"')
_ROUTE = re.compile(r'^<\|route:(\w+)\|>')


def _tally(lines, tools, routes):
    rows = 0
    for line in lines:
        if not line.strip():
            continue
        text = json.loads(line).get('text', '')
        rows += 1
        for n in _NAME.findall(text):
            tools[n] = tools.get(n, 0) + 1
        m = _ROUTE.match(text)
        if m:
            routes[m.group(1)] = routes.get(m.group(1), 0) + 1
    return rows


_TAIL = 4096  # bytes before the cached offset that must be unchanged for the cache to stand (pools are append-only)


def _tail_sha(f, offset):
    f.seek(max(0, offset - _TAIL))
    return hashlib.sha1(f.read(min(offset, _TAIL))).hexdigest()


def _count_one(path, cache_dir):
    """One pool's counts. With a cache_dir, the counts so far and the byte offset they reach are kept in
    `<cache_dir>/.counts-<hash of the pool path>.json`, and only rows appended since are read: the scout's cost stops
    growing with the pool. The cache stands only while the pool is at least as long and the 4 KB before the offset are
    unchanged; a rewritten or truncated pool is counted again from the start."""
    cache = None
    if cache_dir:
        cache = os.path.join(cache_dir, '.counts-' + hashlib.sha1(os.path.abspath(path).encode()).hexdigest()[:16] + '.json')
    with open(path, 'rb') as f:
        size = os.fstat(f.fileno()).st_size
        start, tools, routes, rows = 0, {}, {}, 0
        if cache and os.path.exists(cache):
            try:
                with open(cache, encoding='utf-8') as c:
                    k = json.load(c)
                if k['offset'] <= size and _tail_sha(f, k['offset']) == k['tail_sha']:
                    start, tools, routes, rows = k['offset'], k['tools'], k['routes'], k['rows']
            except (OSError, ValueError, KeyError, TypeError):
                pass
        f.seek(start)
        data = f.read()
    # The cache covers whole lines only; a last line with no newline yet is counted now and read again next time.
    end = data.rfind(b'\n') + 1 if cache else len(data)
    rows += _tally(data[:end].decode('utf-8').splitlines(), tools, routes)
    offset = start + end
    tail = data[end:].decode('utf-8').strip()
    if cache:
        try:
            with open(path, 'rb') as f:
                sha = _tail_sha(f, offset)
            with open(cache, 'w', encoding='utf-8') as c:
                json.dump({'pool': os.path.abspath(path), 'offset': offset, 'tail_sha': sha, 'rows': rows, 'tools': tools,
                           'routes': routes}, c)
        except OSError:
            pass
    if tail:
        tools, routes = dict(tools), dict(routes)
        rows += _tally([tail], tools, routes)
    return rows, tools, routes


def count(pool_paths, cache_dir=None):
    tools, routes, rows = {}, {}, 0
    for path in pool_paths:
        n, t, r = _count_one(path, cache_dir)
        rows += n
        for k, v in t.items():
            tools[k] = tools.get(k, 0) + v
        for k, v in r.items():
            routes[k] = routes.get(k, 0) + v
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


def scout(bus, pool_paths, graph, run_id=None, cache_dir=None, **kw):
    counts = count(pool_paths, cache_dir)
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
