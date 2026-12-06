"""Pool audit: how efficiently each bot's pool teaches, for any pool on disk — the repo bots' and the VM bots' alike.

The repo bots are held to this in CI (test_ecosystem.DiversityTest); the VM bots' code lives on the VM, so their pools are
measured here instead. One command, read-only, filters nothing (the NO LIMITS ruling stands):

  cd nexus-llm/curriculum && python3 -m ecosystem.pool_audit ~/workspace/ecosystem/pools ~/workspace/<vm pools> [--json]

Per bot (provenance.source, else the file name): rows; distinct prompts; prompts new in each cycle (provenance.cycle) that
no earlier cycle wrote; the share of the last cycle's prompts already seen before it; the family that repeats most;
prompts whose lines put an asking lead in front of a question or statement ("can you how do I ..."); and rows over 630
tokens by the stdlib estimate CI uses. Rows without provenance or cycle still count, under one cycle.
"""
import argparse
import glob
import json
import os
import re
import sys

from . import grammar

GARBLED = re.compile(r"(?i)^(can you|could you|please|pls|i need you to|go ahead and) (how|what|what's|where|where's|when|why|who|"
                     r"which|is|are|does|did|can|could|should|i|i'm|has|have|will|my|it's|there's)\b")
MAX_TOKENS = 630


def _paths(args):
    out = []
    for a in args:
        a = os.path.expanduser(a)
        out += sorted(glob.glob(os.path.join(a, '*.jsonl'))) if os.path.isdir(a) else [a]
    return out


def _rows(path):
    with open(path, encoding='utf-8') as f:
        for line in f:
            if line.strip():
                try:
                    yield json.loads(line)
                except ValueError:
                    continue


def audit(paths, max_tokens=MAX_TOKENS):
    bots = {}
    for path in paths:
        stem = os.path.basename(path)[:-len('.jsonl')] if path.endswith('.jsonl') else os.path.basename(path)
        for r in _rows(path):
            prov = r.get('provenance') or {}
            name = (prov.get('source') or stem).rsplit('/', 1)[-1]
            prompt = r.get('prompt') or (r.get('text') or '').split('\n', 1)[0]
            b = bots.setdefault(name, {'rows': 0, 'cycles': {}, 'families': {}, 'garbled': 0, 'over': 0})
            b['rows'] += 1
            b['cycles'].setdefault(prov.get('cycle') or 'all', []).append(prompt)
            fam = b['families'].setdefault(prov.get('family') or '-', [0, set()])
            fam[0] += 1
            fam[1].add(prompt)
            b['garbled'] += any(GARBLED.match(line) for line in prompt.split('\n'))
            tokens = r.get('tokens') if isinstance(r.get('tokens'), int) else grammar.estimate_len(prompt, r.get('text', ''))
            b['over'] += tokens > max_tokens
    report = {}
    for name, b in sorted(bots.items()):
        seen, new = set(), []
        for cyc in sorted(b['cycles']):
            ps = set(b['cycles'][cyc])
            new.append(len(ps - seen))
            seen |= ps
        last = sorted(b['cycles'])[-1]
        last_ps = set(b['cycles'][last])
        before = {p for c in b['cycles'] if c != last for p in b['cycles'][c]}
        worst = min(b['families'].items(), key=lambda kv: len(kv[1][1]) / kv[1][0])
        repeats = len(worst[1][1]) < worst[1][0]
        report[name] = {'rows': b['rows'], 'distinct_prompts': len(seen), 'cycles': len(b['cycles']), 'new_prompts_per_cycle': new,
                        'last_cycle_seen_before': round(len(last_ps & before) / len(last_ps), 3) if last_ps else 0.0,
                        'most_repeated_family': {'family': worst[0], 'rows': worst[1][0], 'distinct': len(worst[1][1])} if repeats else None,
                        'garbled_leads': b['garbled'], 'over_max_tokens': b['over']}
    return report


def main(argv=None):
    ap = argparse.ArgumentParser(description='Audit how varied and well-formed each bot\'s pool is (read-only).')
    ap.add_argument('pools', nargs='+', help='pool files or directories of *.jsonl pools')
    ap.add_argument('--json', action='store_true')
    a = ap.parse_args(argv)
    rep = audit(_paths(a.pools))
    if a.json:
        print(json.dumps(rep, indent=2))
        return 0
    print(f"{'bot':18} {'rows':>6} {'distinct':>8} {'seen-before':>11} {'garbled':>7} {'over':>5}  new per cycle / most repeated family")
    for name, v in rep.items():
        f = v['most_repeated_family']
        worst = f"{f['family']} {f['distinct']}/{f['rows']}" if f else 'none'
        print(f"{name:18} {v['rows']:6} {v['distinct_prompts']:8} {v['last_cycle_seen_before']:11.0%} {v['garbled_leads']:7} "
              f"{v['over_max_tokens']:5}  {v['new_prompts_per_cycle'][-6:]} / {worst}")
    return 0


if __name__ == '__main__':
    sys.exit(main())
