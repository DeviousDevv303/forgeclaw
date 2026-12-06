"""The ecosystem's message bus: one append-only JSONL file every bot writes to and reads from.

Reference implementation of the wiring in ecosystem.json. A bot may publish only the topics listed for it, and reads only
the topics it subscribes to, addressed to it or to everyone ('*'). The file lives outside the repository (default
~/workspace/ecosystem/bus.jsonl, or $NEXUS_BUS). If the VM already keeps a shared ledger, bridge it to these topics
instead of running two.
"""
import fcntl
import json
import os
import time

HERE = os.path.dirname(os.path.abspath(__file__))
GRAPH_PATH = os.path.join(HERE, 'ecosystem.json')
DEFAULT_BUS = os.environ.get('NEXUS_BUS', os.path.expanduser('~/workspace/ecosystem/bus.jsonl'))


def load_graph(path=GRAPH_PATH):
    with open(path, encoding='utf-8') as f:
        g = json.load(f)
    subjects = [n for n, v in g['nodes'].items() if v['kind'] == 'subject']

    def expand(names):
        out = []
        for n in names:
            out += subjects if n == '@subject' else [n]
        return out

    g['pubs'] = {t: expand(v['pub']) for t, v in g['topics'].items()}
    g['subs'] = {t: expand(v['sub']) for t, v in g['topics'].items()}
    return g


def check_graph(g, bot_names=None):
    """Wiring errors: unknown nodes, topics nobody hears, nodes that are not connected, bots.json drift."""
    errs = []
    nodes = set(g['nodes'])
    for t in g['topics']:
        for side in ('pubs', 'subs'):
            for n in g[side][t]:
                if n not in nodes:
                    errs.append(f'topic {t}: unknown node {n!r}')
        if not g['pubs'][t]:
            errs.append(f'topic {t}: nobody publishes it')
        if not g['subs'][t]:
            errs.append(f'topic {t}: nobody hears it')
    touched = {n for side in ('pubs', 'subs') for t in g['topics'] for n in g[side][t]}
    for n in sorted(nodes - touched):
        errs.append(f'node {n}: not connected to any topic')
    owners = {}
    for n, v in g['nodes'].items():
        if v['kind'] == 'subject' and v['where'] == 'repo' and 'module' not in v:
            errs.append(f'node {n}: repo bot without a module')
        for tool in v.get('tools', []):
            if tool in owners:
                errs.append(f'tool {tool}: owned by both {owners[tool]} and {n}')
            owners[tool] = n
    for n, v in g['nodes'].items():
        for tool in v.get('helps', []):
            if tool in v.get('tools', []):
                errs.append(f'node {n}: {tool} is both owned and helped')
    for n, v in g['nodes'].items():
        for tool in v.get('helps', []):
            if tool not in owners:
                errs.append(f'node {n}: helps {tool}, which no bot owns')
    if bot_names is not None:
        subjects = {n for n, v in g['nodes'].items() if v['kind'] == 'subject'}
        for n in sorted(set(bot_names) - subjects):
            errs.append(f'bots.json bot {n!r} is not a subject node in ecosystem.json')
        for n in sorted(subjects - set(bot_names)):
            errs.append(f'subject node {n!r} has no entry in bots.json')
    return errs


def tool_owner(g):
    return {tool: n for n, v in g['nodes'].items() for tool in v.get('tools', [])}


def tool_teachers(g):
    """{tool: [owner, *helpers]}: every bot that teaches the tool. A 'helps' tool is taught by a bot that does not own it
    (owner order 2026-12-06: as many bots per subject as it takes), so gaps and failures reach all of them."""
    out = {tool: [n] for tool, n in tool_owner(g).items()}
    for n, v in g['nodes'].items():
        for tool in v.get('helps', []):
            out.setdefault(tool, [])
            if n not in out[tool]:
                out[tool].append(n)
    return out


class Bus:
    def __init__(self, path=DEFAULT_BUS, graph=None):
        self.path = path
        self.g = graph or load_graph()
        os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)

    def publish(self, sender, topic, body, to='*', run_id=None):
        if topic not in self.g['topics']:
            raise ValueError(f'unknown topic {topic!r}')
        if sender not in self.g['pubs'][topic]:
            raise PermissionError(f'{sender} may not publish {topic} (ecosystem.json)')
        if to != '*' and to not in self.g['subs'][topic]:
            raise ValueError(f'{to} does not subscribe to {topic}')
        msg = {'ts': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()), 'from': sender, 'topic': topic, 'to': to,
               'run_id': run_id, 'body': body}
        with open(self.path, 'a', encoding='utf-8') as f:
            fcntl.flock(f, fcntl.LOCK_EX)
            try:
                f.write(json.dumps(msg, ensure_ascii=False) + '\n')
            finally:
                fcntl.flock(f, fcntl.LOCK_UN)
        return msg

    def read(self, reader, since=0, topics=None):
        """Messages for `reader` after line `since`. Returns (messages, next_cursor). Each message carries its 'seq'."""
        if not os.path.exists(self.path):
            return [], since
        heard = {t for t, subs in self.g['subs'].items() if reader in subs}
        if topics is not None:
            heard &= set(topics)
        out, n = [], 0
        with open(self.path, encoding='utf-8') as f:
            for n, line in enumerate(f, 1):
                if n <= since or not line.strip():
                    continue
                m = json.loads(line)
                if m['topic'] in heard and m['to'] in ('*', reader):
                    m['seq'] = n
                    out.append(m)
        return out, max(n, since)
