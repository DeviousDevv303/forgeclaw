#!/usr/bin/env python3
"""Seat check — the owner's seat rule, enforced in code (owner order 2026-12-06).

  Seat whatever improves. Never seat what doesn't. Whatever doesn't improve gets adjusted and fixed so the next one does.

"Improves" is decided on the SEAT SET (bench-v2), per the owner's rulings of 2026-12-05 20:14 CST and 2026-12-06:
  1. Sealed: the seat instrument never trains. No seat-set item may be in the candidate's training mix. Everything else
     trains (the exam guard stays off); only the 200 seat items are held back, so the grade that seats a model is a
     measurement, not memorization.
  2. Any improvement seats: the candidate must beat the then-seated baseline on the same items by at least seat.min_gain
     items (1 by the owner's order of 2026-12-06, which replaced the +6 margin: against Run 38's 52/200 the bar is 53), with
     fabrication at or below seat.max_fabrication (0.0%).
  3. A leak does not void the run (owner ruling 2026-12-06, Run 39; seat.on_leak = "exclude"): a seat item found in the
     training mix is dropped from BOTH sides and the run is judged on the clean rest, with the excluded ids reported.
     Fabrication still counts on every item. seat.on_leak = "hold" restores the old behaviour (any leak holds the run).
  Optional, off by the ruling (seat.alpha = 1.0): a one-sided paired exact (McNemar) test at seat.alpha. The p-value is
  always reported, so the owner and the ledger can see how much of a gain could be noise.

  python3 nexus-llm/curriculum/seat_check.py --seat-set <bench-v2 cases.jsonl> --baseline <run38 per-item results.jsonl> \\
      --candidate <runN per-item results.jsonl> --mix <runN data.jsonl>

Per-item results: one JSON object per line with "id", "pass" (bool) and "fabrication" (bool). Cases and mix rows need
"prompt" (cases also "id"). Exit 0 = SEAT, 2 = HOLD (reasons printed), 1 = the inputs are wrong. Prints a JSON verdict.
"""
import argparse
import hashlib
import json
import math
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import check_bots  # noqa: E402

MIN_CONTAIN = 40  # a seat prompt this long (normalized) counts as leaked if it appears inside a mix prompt


def norm(text):
    return re.sub(r'\s+', ' ', str(text)).strip().lower()


def read_jsonl(path):
    with open(path, encoding='utf-8') as f:
        return [json.loads(line) for line in f if line.strip()]


def sha256(path):
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for chunk in iter(lambda: f.read(1 << 20), b''):
            h.update(chunk)
    return h.hexdigest()


def leaks(seat_cases, mix_rows):
    """Seat items whose prompt is in the mix: exact after normalization, or contained in a mix prompt when long enough."""
    mix = [norm(r.get('prompt', '')) for r in mix_rows]
    exact = set(mix)
    out = []
    for c in seat_cases:
        p = norm(c.get('prompt', ''))
        if not p:
            continue
        if p in exact or (len(p) >= MIN_CONTAIN and any(p in m for m in mix)):
            out.append(c.get('id'))
    return out


def mcnemar_one_sided(b, c):
    """P(X >= b) for X ~ Binomial(b + c, 0.5): chance of at least this many candidate-only wins if the models were equal."""
    n = b + c
    if n == 0:
        return 1.0
    return sum(math.comb(n, k) for k in range(b, n + 1)) / 2 ** n


def decide(seat_cases, baseline, candidate, mix_rows, seat_cfg):
    reasons = []
    ids = [c['id'] for c in seat_cases]
    if len(set(ids)) != len(ids):
        raise ValueError('seat set has duplicate ids')
    base = {r['id']: r for r in baseline}
    cand = {r['id']: r for r in candidate}
    for name, d in (('baseline', base), ('candidate', cand)):
        missing, extra = set(ids) - set(d), set(d) - set(ids)
        if missing or extra:
            raise ValueError(f'{name} results do not cover the seat set exactly: {len(missing)} missing, {len(extra)} extra')
        for r in d.values():
            if not isinstance(r.get('pass'), bool) or not isinstance(r.get('fabrication'), bool):
                raise ValueError(f'{name} item {r.get("id")}: needs boolean "pass" and "fabrication"')

    leaked = leaks(seat_cases, mix_rows)
    notes = []
    on_leak = seat_cfg.get('on_leak', 'hold')
    scored = ids
    if leaked and on_leak == 'exclude':
        # Owner ruling 2026-12-06 (Run 39): a leaked item stops counting on BOTH sides; the run is judged on the clean rest.
        drop = set(leaked)
        scored = [i for i in ids if i not in drop]
        notes.append(f'{len(leaked)} leaked seat item(s) excluded from both sides of the comparison (e.g. {leaked[:5]}); '
                     f'judged on the {len(scored)} clean items')
    elif leaked:
        reasons.append(f'seat set not sealed: {len(leaked)} seat item(s) are in the training mix (e.g. {leaked[:5]})')

    n = len(ids)
    bp = sum(base[i]['pass'] for i in scored)
    cp = sum(cand[i]['pass'] for i in scored)
    b = sum(cand[i]['pass'] and not base[i]['pass'] for i in scored)   # candidate fixed
    c = sum(base[i]['pass'] and not cand[i]['pass'] for i in scored)   # candidate broke
    p = mcnemar_one_sided(b, c)
    fab = sum(cand[i]['fabrication'] for i in ids) / n   # fabrication counts on every item, leaked or not
    gain = cp - bp

    if gain < seat_cfg['min_gain']:
        reasons.append(f'gain {gain:+d} items is below the {seat_cfg["min_gain"]}-item minimum ({cp}/{len(scored)} vs baseline {bp}/{len(scored)})')
    if seat_cfg['alpha'] < 1 and p >= seat_cfg['alpha']:
        reasons.append(f'not significant: paired test p={p:.4f} (fixed {b}, broke {c}); needs p < {seat_cfg["alpha"]}')
    if fab > seat_cfg['max_fabrication']:
        reasons.append(f'fabrication {fab:.1%} on the seat set; the bar is {seat_cfg["max_fabrication"]:.1%}')

    return {'verdict': 'HOLD' if reasons else 'SEAT', 'reasons': reasons, 'notes': notes,
            'seat_set_items': n, 'scored_items': len(scored), 'baseline_pass': bp, 'candidate_pass': cp, 'gain': gain,
            'fixed': b, 'broke': c, 'p_value': round(p, 6), 'fabrication': fab, 'leaked': leaked,
            'rule': {**{k: seat_cfg[k] for k in ('min_gain', 'alpha', 'max_fabrication')}, 'on_leak': on_leak}}


def main(argv=None):
    ap = argparse.ArgumentParser(description='Decide SEAT or HOLD for a candidate run under the owner\'s seat rule.')
    ap.add_argument('--seat-set', required=True, help='seat set cases (bench-v2): jsonl with id, prompt')
    ap.add_argument('--baseline', required=True, help='seated model\'s per-item results on the seat set')
    ap.add_argument('--candidate', required=True, help='candidate\'s per-item results on the seat set')
    ap.add_argument('--mix', required=True, help='the candidate\'s training data.jsonl (to prove the seal)')
    ap.add_argument('--config', default=check_bots.DEFAULT_CONFIG)
    a = ap.parse_args(argv)
    cfg = check_bots.load_config(a.config)
    errs = check_bots.validate(cfg)
    if errs:
        print('\n'.join(f'ERROR {e}' for e in errs), file=sys.stderr)
        return 1
    try:
        v = decide(read_jsonl(a.seat_set), read_jsonl(a.baseline), read_jsonl(a.candidate), read_jsonl(a.mix), cfg['seat'])
    except (ValueError, KeyError, json.JSONDecodeError) as e:
        print(f'ERROR {e}', file=sys.stderr)
        return 1
    v['seat_set_sha256'] = sha256(a.seat_set)
    v['config_sha256'] = check_bots.config_sha256(a.config)
    pinned = cfg['seat'].get('seat_set_sha256')
    if pinned and pinned != v['seat_set_sha256']:
        v['verdict'] = 'HOLD'
        v['reasons'].append(f'seat set file changed: sha256 {v["seat_set_sha256"][:12]} is not the pinned {pinned[:12]}')
    print(json.dumps(v, indent=2))
    return 0 if v['verdict'] == 'SEAT' else 2


if __name__ == '__main__':
    sys.exit(main())
