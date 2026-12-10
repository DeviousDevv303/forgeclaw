#!/usr/bin/env python3
"""Seat check — the owner's seat rule, enforced in code.

PER-SUBJECT SEAT (owner ruling 2026-12-09, relayed by Muse on #235, comment 7574132339; seat.mode = "per_subject"; it
replaces the frozen gate): no frozen benchmark gate. Every completed run moves the weights (trainer.warm_start =
"previous_run", wait_for_grade = false). The best run takes the seat per subject: a run that does better on a subject than
that subject's seat holder becomes the latest seat for that subject, with no waiting. Benchmarks are measurement and
reporting, not a gate.
  - Subjects come from the seat-set cases (field seat.subject_field, "subject"). A case without one is an input error:
    a subject is never guessed.
  - The baseline is the seat BOARD: per item, the result of the run that holds that item's subject (rows may name it in
    "model"). --write-board writes the next board: the candidate's rows for the subjects it won, the old rows elsewhere.
  - A subject is won when the candidate beats its holder there by at least seat.min_gain items on the clean items.
  - Kept floors (amendment 2026-12-10: the no-gate ruling governs the seat decision, not these): the seal (the seat set never
    trains; a leaked item is dropped from both sides when on_leak = "exclude") and fabrication at most
    seat.max_fabrication across the whole seat set.
  - The DEFAULT (the checkpoint that answers anything with no subject or an unheld subject) is the best WHOLE-SET holder
    (amendment 2026-12-10, owner via Muse): a run becomes the default only by beating the default's own per-item results
    (--default-results) on the whole seat set by at least seat.min_gain items (takes_default). Subject winners serve only
    their subjects. Without --default-results the default does not move, and the notes say so.
  - Verdict SEAT when at least one subject is won or the default is taken; HOLD otherwise.
seat.mode = "whole_set" restores the earlier whole-set rule, described below.

WHOLE-SET RULE (owner order 2026-12-06, superseded 2026-12-09; kept selectable):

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

  python3 nexus-llm/curriculum/seat_check.py --seat-set <bench-v2 cases.jsonl> --baseline <seat board results.jsonl> \\
      --candidate <runN per-item results.jsonl> --mix <runN data.jsonl> --candidate-model nexus-runN --write-board <next board>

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


def decide(seat_cases, baseline, candidate, mix_rows, seat_cfg, default_results=None):
    """SEAT or HOLD under seat.mode: 'per_subject' (owner ruling 2026-12-09) or 'whole_set' (the default when unset).

    default_results (per_subject only): the default checkpoint's own per-item results, to decide takes_default."""
    mode = seat_cfg.get('mode', 'whole_set')
    if mode == 'per_subject':
        return _decide_per_subject(seat_cases, baseline, candidate, mix_rows, seat_cfg, default_results)
    if mode != 'whole_set':
        raise ValueError(f"seat.mode {mode!r}: 'per_subject' or 'whole_set'")
    v = _decide_whole_set(seat_cases, baseline, candidate, mix_rows, seat_cfg)
    v['mode'] = 'whole_set'
    return v


def _covered(seat_cases, baseline, candidate):
    """Item ids and the two result maps, or ValueError when either side does not cover the seat set exactly."""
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
    return ids, base, cand


def subjects_of(seat_cases, field):
    """{item id: subject}. Every case must carry a non-empty subject: a missing one is an input error, never a guess."""
    out, missing = {}, []
    for c in seat_cases:
        subj = c.get(field)
        if not isinstance(subj, str) or not subj.strip():
            missing.append(c.get('id'))
        else:
            out[c['id']] = subj.strip()
    if missing:
        raise ValueError(f'{len(missing)} seat case(s) have no "{field}" (e.g. {missing[:5]}); per-subject seating needs every '
                         f'case tagged with its subject')
    return out


def _decide_per_subject(seat_cases, baseline, candidate, mix_rows, seat_cfg, default_results=None):
    ids, base, cand = _covered(seat_cases, baseline, candidate)
    dflt = _covered(seat_cases, default_results, candidate)[1] if default_results is not None else None
    subject = subjects_of(seat_cases, seat_cfg.get('subject_field', 'subject'))
    reasons, notes = [], []
    leaked = leaks(seat_cases, mix_rows)
    on_leak = seat_cfg.get('on_leak', 'hold')
    drop = set()
    if leaked and on_leak == 'exclude':
        drop = set(leaked)
        notes.append(f'{len(leaked)} leaked seat item(s) excluded from both sides of the comparison (e.g. {leaked[:5]}); '
                     f'judged on the {len(ids) - len(drop)} clean items')
    elif leaked:
        reasons.append(f'seat set not sealed: {len(leaked)} seat item(s) are in the training mix (e.g. {leaked[:5]})')

    n = len(ids)
    fab = sum(cand[i]['fabrication'] for i in ids) / n   # the served checkpoint: fabrication counts on every item
    if fab > seat_cfg['max_fabrication']:
        reasons.append(f'fabrication {fab:.1%} on the seat set; the bar is {seat_cfg["max_fabrication"]:.1%}')

    table, won = {}, []
    for subj in sorted(set(subject.values())):
        items = [i for i in ids if subject[i] == subj]
        scored = [i for i in items if i not in drop]
        bp = sum(base[i]['pass'] for i in scored)
        cp = sum(cand[i]['pass'] for i in scored)
        b = sum(cand[i]['pass'] and not base[i]['pass'] for i in scored)
        c = sum(base[i]['pass'] and not cand[i]['pass'] for i in scored)
        p = mcnemar_one_sided(b, c)
        holders = sorted({str(base[i].get('model') or 'seated') for i in items})
        gain = cp - bp
        better = bool(scored) and gain >= seat_cfg['min_gain'] and (seat_cfg['alpha'] >= 1 or p < seat_cfg['alpha'])
        table[subj] = {'items': len(items), 'scored_items': len(scored), 'holder': holders[0] if len(holders) == 1 else holders,
                       'baseline_pass': bp, 'candidate_pass': cp, 'gain': gain, 'fixed': b, 'broke': c,
                       'p_value': round(p, 6), 'won': better}
        if better:
            won.append(subj)
    scored_all = [i for i in ids if i not in drop]
    default = None
    if dflt is None:
        notes.append('no default results given: the default checkpoint does not move on this decision')
    else:
        dp = sum(dflt[i]['pass'] for i in scored_all)
        kp = sum(cand[i]['pass'] for i in scored_all)
        fb = sum(cand[i]['pass'] and not dflt[i]['pass'] for i in scored_all)
        br = sum(dflt[i]['pass'] and not cand[i]['pass'] for i in scored_all)
        dp_val = mcnemar_one_sided(fb, br)
        takes = kp - dp >= seat_cfg['min_gain'] and (seat_cfg['alpha'] >= 1 or dp_val < seat_cfg['alpha'])
        default = {'baseline_pass': dp, 'candidate_pass': kp, 'gain': kp - dp, 'fixed': fb, 'broke': br,
                   'p_value': round(dp_val, 6), 'scored_items': len(scored_all), 'takes_default': takes}
    takes_default = bool(default and default['takes_default'])
    if not won and not takes_default:
        reasons.append(f'no subject improved by at least {seat_cfg["min_gain"]} item(s) over its seat holder ('
                       + ', '.join(f'{k} {t["gain"]:+d}' for k, t in table.items()) + ')'
                       + ('' if default is None else f', and the whole set {default["gain"]:+d} vs the default does not take it'))

    bp = sum(base[i]['pass'] for i in scored_all)
    cp = sum(cand[i]['pass'] for i in scored_all)
    b = sum(cand[i]['pass'] and not base[i]['pass'] for i in scored_all)
    c = sum(base[i]['pass'] and not cand[i]['pass'] for i in scored_all)
    return {'verdict': 'HOLD' if reasons else 'SEAT', 'mode': 'per_subject', 'reasons': reasons, 'notes': notes,
            'subjects_won': won if not reasons else [], 'subjects': table,
            'takes_default': takes_default and not reasons, 'default': default,
            'seat_set_items': n, 'scored_items': len(scored_all), 'baseline_pass': bp, 'candidate_pass': cp, 'gain': cp - bp,
            'fixed': b, 'broke': c, 'p_value': round(mcnemar_one_sided(b, c), 6), 'fabrication': fab, 'leaked': leaked,
            'rule': {**{k: seat_cfg[k] for k in ('min_gain', 'alpha', 'max_fabrication')}, 'on_leak': on_leak,
                     'mode': 'per_subject', 'subject_field': seat_cfg.get('subject_field', 'subject')}}


def next_board(seat_cases, baseline, candidate, decision, candidate_model):
    """The seat board after this decision: the candidate's rows (tagged with its model) for every subject it won."""
    won = set(decision.get('subjects_won') or []) if decision.get('verdict') == 'SEAT' else set()
    base = {r['id']: r for r in baseline}
    cand = {r['id']: r for r in candidate}
    if decision.get('mode') == 'per_subject':
        subject = {c['id']: str(c.get(decision['rule']['subject_field'], '')).strip() for c in seat_cases}
        take = {c['id'] for c in seat_cases if subject[c['id']] in won}
    else:
        take = {c['id'] for c in seat_cases} if decision.get('verdict') == 'SEAT' else set()
    return [{**cand[c['id']], 'model': candidate_model} if c['id'] in take else base[c['id']] for c in seat_cases]


def _decide_whole_set(seat_cases, baseline, candidate, mix_rows, seat_cfg):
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
    ap.add_argument('--candidate-model', default='candidate', help='the candidate\'s model name, written into the next board')
    ap.add_argument('--write-board', help='write the next seat board (per-item results of each subject\'s holder) here')
    ap.add_argument('--default-results', help='the default checkpoint\'s own per-item results (per_subject: decides takes_default)')
    ap.add_argument('--write-default', help='write the next default\'s per-item results here (the candidate\'s if it takes the default)')
    a = ap.parse_args(argv)
    cfg = check_bots.load_config(a.config)
    errs = check_bots.validate(cfg)
    if errs:
        print('\n'.join(f'ERROR {e}' for e in errs), file=sys.stderr)
        return 1
    try:
        cases_, base_, cand_ = read_jsonl(a.seat_set), read_jsonl(a.baseline), read_jsonl(a.candidate)
        dflt_ = read_jsonl(a.default_results) if a.default_results else None
        v = decide(cases_, base_, cand_, read_jsonl(a.mix), cfg['seat'], dflt_)
    except (ValueError, KeyError, json.JSONDecodeError) as e:
        print(f'ERROR {e}', file=sys.stderr)
        return 1
    v['seat_set_sha256'] = sha256(a.seat_set)
    v['config_sha256'] = check_bots.config_sha256(a.config)
    pinned = cfg['seat'].get('seat_set_sha256')
    if pinned and pinned != v['seat_set_sha256']:
        v['verdict'] = 'HOLD'
        v['reasons'].append(f'seat set file changed: sha256 {v["seat_set_sha256"][:12]} is not the pinned {pinned[:12]}')
    if a.write_default:
        if dflt_ is None:
            print('ERROR --write-default needs --default-results', file=sys.stderr)
            return 1
        keep = cand_ if v['verdict'] == 'SEAT' and v.get('takes_default') else dflt_
        with open(a.write_default, 'w', encoding='utf-8') as f:
            for row in keep:
                f.write(json.dumps(row) + '\n')
    if a.write_board:
        if v['verdict'] != 'SEAT':
            v['subjects_won'] = []
        with open(a.write_board, 'w', encoding='utf-8') as f:
            for row in next_board(cases_, base_, cand_, v, a.candidate_model):
                f.write(json.dumps(row) + '\n')
    print(json.dumps(v, indent=2))
    return 0 if v['verdict'] == 'SEAT' else 2


if __name__ == '__main__':
    sys.exit(main())
