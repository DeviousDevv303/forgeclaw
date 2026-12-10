"""Publish a seated checkpoint to the app: the last link of the training loop, with no hand-edited pull request.

When seat_check.py says SEAT, the VM's chain runs this with the candidate checkpoint and that decision:

    python3 seat_publish.py --checkpoint ~/workspace/run39/model.pt --run 39 --decision run39-seat.json \\
        --graded run39-graded.json --push

It writes the checkpoint as base64 parts under .github/nexus-runtime/ and the manifest beside them (seat.json), which is
the only place the workflows and the app read the served model's name, hash and grades from (nexus_seat.py, nexusSeat.ts).
So a seat changes no source file. With --push it commits that to a branch seat/run<N>, opens a pull request and turns on
auto-merge: the build gate (every test, including the reassembled-parts hash and the seat rule in nexusModelState.test.ts)
is the last check, and the deploy runs on merge. Rollback is reverting that one commit.

Refuses, and writes nothing, unless the decision is SEAT and meets the seat rule in bots.json as it stands now (min_gain,
max_fabrication): the rule is checked again here, not trusted from the decision file.

PER-SUBJECT SEATS (owner ruling 2026-12-09, #235 comment 7574132339; seat.mode = "per_subject"). The best run per subject
holds that subject's seat, so the manifest serves more than one checkpoint:
  - seat.json "subjects": {subject: {model, run, sha256, pass, n, seated}}: who holds each subject's seat.
  - seat.json "checkpoints": {model: {run, sha256, bytes, dir}}: every checkpoint that holds a subject, other than the
    default, stored as base64 parts under .github/nexus-runtime/<dir>/ (dir = checkpoints/<model>).
  - The top-level model/sha256 and the root parts are the DEFAULT: the best WHOLE-SET holder (amendment 2026-12-10, owner
    via Muse). A run becomes the default only when seat_check.py says takes_default (it beat the default's own results on
    the whole seat set); a run that only wins subjects is stored under checkpoints/ and routes only those subjects. Every
    existing reader keeps working unchanged; a request with no subject, or a subject no one holds, goes to the default,
    and route() says so.
  - When a run takes the default, the previous default's parts move to checkpoints/<previous model>/ if it still holds a
    subject. A checkpoint that holds no subject any more is removed. Every stored checkpoint must reassemble to its
    recorded sha256 or the manifest is not written.
  - "latest_run" is the newest run published either way (a run must be newer); "last_decision" records it. "seat_check",
    "seated_by" and "graded" describe the default's own seat.
"""
import argparse
import base64
import datetime
import hashlib
import json
import os
import pathlib
import subprocess
import sys
import shutil
import urllib.request

import check_bots

ROOT = pathlib.Path(__file__).resolve().parents[2]
RUNTIME = ROOT / '.github' / 'nexus-runtime'
PART_CHARS = 400_000
PART_PREFIX = 'model.pt.b64.part-'
REPO = 'DeviousDevv303/forgeclaw'
GRADED_KEYS = ('on', 'verdict', 'gate', 'v1', 'domains', 'closed_loop', 'fabrication', 'source')
# Who writes a text answer under the Nexus provider (owner ruling 2026-12-06, "Qwen answers, Nexus learns"; nexusSeat.ts).
# Carried forward from the seated manifest unless --direct-answers names it.
DIRECT_ANSWERS = ('qwen', 'nexus')


class SeatRefused(Exception):
    pass


CHECKPOINTS = 'checkpoints'


def check_decision(decision, seat_cfg):
    """The decision as stored in seat.json, or SeatRefused. Re-checks the owner's rule instead of trusting the file."""
    if decision.get('verdict') != 'SEAT':
        raise SeatRefused(f'decision is {decision.get("verdict")!r}, not SEAT: {decision.get("reasons")}')
    mode = seat_cfg.get('mode', 'whole_set')
    if decision.get('mode', 'whole_set') != mode:
        raise SeatRefused(f'decision was made under seat mode {decision.get("mode", "whole_set")!r}; bots.json says {mode!r}')
    if mode == 'per_subject':
        return _check_per_subject(decision, seat_cfg)
    gain = decision['candidate_pass'] - decision['baseline_pass']
    if gain != decision.get('gain'):
        raise SeatRefused(f'decision gain {decision.get("gain")} does not match its counts ({decision["candidate_pass"]} - {decision["baseline_pass"]})')
    if gain < seat_cfg['min_gain']:
        raise SeatRefused(f'gain {gain:+d} is below the seat rule ({seat_cfg["min_gain"]})')
    if decision['fabrication'] > seat_cfg['max_fabrication']:
        raise SeatRefused(f'fabrication {decision["fabrication"]:.1%} is above the seat rule ({seat_cfg["max_fabrication"]:.1%})')
    return {
        'verdict': 'SEAT', 'suite': seat_cfg['seat_set'], 'incumbent_model': decision.get('incumbent_model', ''),
        'scored_items': decision['scored_items'], 'baseline_pass': decision['baseline_pass'],
        'candidate_pass': decision['candidate_pass'], 'gain': gain, 'fabrication': decision['fabrication'],
        'leaked': len(decision.get('leaked') or []), 'seat_set_sha256': decision.get('seat_set_sha256'),
        'config_sha256': decision.get('config_sha256'),
    }


def _check_per_subject(decision, seat_cfg):
    table = decision.get('subjects') or {}
    won = decision.get('subjects_won') or []
    takes_default = bool(decision.get('takes_default'))
    if not won and not takes_default:
        raise SeatRefused('per-subject SEAT names no subject won and does not take the default')
    for subj in won:
        t = table.get(subj)
        if not t:
            raise SeatRefused(f'subject {subj!r} is listed as won but has no counts')
        gain = t['candidate_pass'] - t['baseline_pass']
        if gain != t.get('gain'):
            raise SeatRefused(f'{subj}: gain {t.get("gain")} does not match its counts ({t["candidate_pass"]} - {t["baseline_pass"]})')
        if gain < seat_cfg['min_gain'] or not t.get('won'):
            raise SeatRefused(f'{subj}: gain {gain:+d} is below the seat rule ({seat_cfg["min_gain"]})')
    default = decision.get('default')
    if takes_default:
        if not default:
            raise SeatRefused('takes_default without the whole-set comparison against the default')
        gain = default['candidate_pass'] - default['baseline_pass']
        if gain != default.get('gain') or gain < seat_cfg['min_gain'] or not default.get('takes_default'):
            raise SeatRefused(f'default: whole-set gain {default.get("gain")} ({default["candidate_pass"]} - {default["baseline_pass"]}) '
                              f'does not take the default under the seat rule ({seat_cfg["min_gain"]})')
    if decision['fabrication'] > seat_cfg['max_fabrication']:
        raise SeatRefused(f'fabrication {decision["fabrication"]:.1%} is above the seat rule ({seat_cfg["max_fabrication"]:.1%})')
    return {
        'verdict': 'SEAT', 'mode': 'per_subject', 'suite': seat_cfg['seat_set'],
        'incumbent_model': decision.get('incumbent_model', ''), 'subjects_won': list(won), 'takes_default': takes_default,
        'default': default,
        'subjects': {k: {f: t[f] for f in ('scored_items', 'baseline_pass', 'candidate_pass', 'gain', 'won', 'holder')}
                     for k, t in table.items()},
        'scored_items': decision['scored_items'], 'baseline_pass': decision['baseline_pass'],
        'candidate_pass': decision['candidate_pass'], 'gain': decision['candidate_pass'] - decision['baseline_pass'],
        'fabrication': decision['fabrication'], 'leaked': len(decision.get('leaked') or []),
        'seat_set_sha256': decision.get('seat_set_sha256'), 'config_sha256': decision.get('config_sha256'),
    }


def route(seat, subject=None):
    """Which checkpoint answers a request on this subject: {model, run, sha256, dir, route}. dir '' = the root parts.

    route is 'subject' when the subject's seat holder answers, 'default' when no subject was given, nobody holds it, or the
    holder is the default itself. Never raises for an unknown subject: the default answers and the route says why."""
    default = {'model': seat['model'], 'run': seat['run'], 'sha256': seat['sha256'], 'dir': ''}
    holder = (seat.get('subjects') or {}).get(subject) if subject else None
    if not holder:
        return {**default, 'route': 'default', 'why': 'no subject given' if not subject else f'no seat holder for {subject!r}'}
    if holder['model'] == seat['model']:
        return {**default, 'route': 'subject', 'why': f'{subject}: held by the default'}
    ck = (seat.get('checkpoints') or {}).get(holder['model'])
    if not ck:
        raise SeatRefused(f'seat.json: {subject} is held by {holder["model"]} but no stored checkpoint is listed for it')
    return {'model': holder['model'], 'run': ck['run'], 'sha256': ck['sha256'], 'dir': ck['dir'], 'route': 'subject',
            'why': f'{subject}: seat holder'}


def subject_seats(previous, decision, run, sha, today):
    """The subjects map after this seat: the won subjects go to the candidate, the rest stay with their holders."""
    model = f'nexus-run{run}'
    subjects = {k: dict(v) for k, v in (previous.get('subjects') or {}).items()}
    for subj, t in (decision.get('subjects') or {}).items():
        if subj in decision['subjects_won']:
            subjects[subj] = {'model': model, 'run': run, 'sha256': sha, 'pass': t['candidate_pass'], 'n': t['scored_items'],
                              'seated': today}
        elif subj not in subjects:  # first per-subject seat: the subject's holder is the model served until now
            subjects[subj] = {'model': previous['model'], 'run': previous['run'], 'sha256': previous['sha256'],
                              'pass': t['baseline_pass'], 'n': t['scored_items'], 'seated': previous.get('seated', '')}
    return subjects


def write_parts(blob, runtime=RUNTIME, part_chars=PART_CHARS):
    """Base64 parts of the checkpoint; stale parts from a larger checkpoint are removed. Returns the part file names."""
    runtime = pathlib.Path(runtime)
    text = base64.b64encode(blob).decode('ascii')
    names = []
    for i in range(0, len(text), part_chars):
        name = f'{PART_PREFIX}{i // part_chars:03d}'
        (runtime / name).write_text(text[i:i + part_chars])
        names.append(name)
    for stale in runtime.glob(f'{PART_PREFIX}*'):
        if stale.name not in names:
            stale.unlink()
    return names


def reassemble(runtime=RUNTIME):
    parts = sorted(pathlib.Path(runtime).glob(f'{PART_PREFIX}*'))
    return base64.b64decode(''.join(p.read_text() for p in parts))


def build_seat(run, blob, decision, graded, previous, today, direct_answers=None):
    if set(graded) != set(GRADED_KEYS):
        raise SeatRefused(f'graded needs exactly {GRADED_KEYS}; got {sorted(graded)}')
    direct_answers = direct_answers or previous.get('direct_answers', 'qwen')
    if direct_answers not in DIRECT_ANSWERS:
        raise SeatRefused(f'direct_answers must be one of {DIRECT_ANSWERS}; got {direct_answers!r}')
    return {
        'about': previous.get('about', ''),
        'model': f'nexus-run{run}',
        'run': run,
        'sha256': hashlib.sha256(blob).hexdigest(),
        'bytes': len(blob),
        'parameters': previous['parameters'],
        'context_tokens': previous['context_tokens'],
        'direct_answers': direct_answers,
        'seated': today,
        'seated_by': _seated_by(decision, previous),
        'graded': graded,
        'seat_check': decision,
    }


def _seated_by(decision, previous):
    if decision.get('mode') == 'per_subject':
        won = ', '.join(f'{k} {decision["subjects"][k]["candidate_pass"]}/{decision["subjects"][k]["scored_items"]} '
                        f'({decision["subjects"][k]["gain"]:+d})' for k in decision['subjects_won']) or 'none'
        d = decision['default']
        return (f'seat_check.py (automatic, per subject): takes the default on {decision["suite"]} whole set '
                f'{d["candidate_pass"]}/{d["scored_items"]} vs {decision["incumbent_model"] or previous["model"]} '
                f'{d["baseline_pass"]}/{d["scored_items"]} ({d["gain"]:+d}); subjects won: {won}; fabrication {decision["fabrication"]:.1%}')
    return (f'seat_check.py (automatic): {decision["suite"]} {decision["candidate_pass"]}/{decision["scored_items"]} vs '
            f'{decision["incumbent_model"] or previous["model"]} {decision["baseline_pass"]}/{decision["scored_items"]}, '
            f'gain {decision["gain"]:+d}, fabrication {decision["fabrication"]:.1%}')


def publish(checkpoint, run, decision, graded, runtime=RUNTIME, config=check_bots.DEFAULT_CONFIG, today=None, direct_answers=None):
    """Write the parts and seat.json for a SEAT decision. Returns the new manifest. Writes nothing when refused."""
    cfg = check_bots.load_config(config)
    errs = check_bots.validate(cfg)
    if errs:
        raise SeatRefused(f'bots.json is invalid: {errs}')
    runtime = pathlib.Path(runtime)
    previous = json.loads((runtime / 'seat.json').read_text())
    latest = previous.get('latest_run', previous['run'])
    if run <= latest:
        raise SeatRefused(f'run {run} is not newer than the latest published run {latest}')
    decision = check_decision({'incumbent_model': previous['model'], **decision}, cfg['seat'])
    blob = pathlib.Path(checkpoint).read_bytes()
    today = today or datetime.date.today().isoformat()
    if decision.get('mode') != 'per_subject':
        seat = build_seat(run, blob, decision, graded, previous, today, direct_answers)
        _write_default(blob, seat, runtime)
        return seat
    sha = hashlib.sha256(blob).hexdigest()
    if decision['takes_default']:
        seat = build_seat(run, blob, decision, graded, previous, today, direct_answers)
    else:
        if set(graded) != set(GRADED_KEYS):
            raise SeatRefused(f'graded needs exactly {GRADED_KEYS}; got {sorted(graded)}')
        seat = json.loads(json.dumps(previous))   # the default does not move
    seat['subjects'] = subject_seats(previous, decision, run, sha, today)
    seat['latest_run'] = run
    seat['last_decision'] = {'model': f'nexus-run{run}', 'run': run, 'sha256': sha, 'bytes': len(blob), 'on': today,
                             'takes_default': decision['takes_default'], 'subjects_won': decision['subjects_won'],
                             'decision': decision, 'graded': graded}
    seat['checkpoints'] = _store_holders(previous, seat, runtime, blob)
    if decision['takes_default']:
        _write_default(blob, seat, runtime)
    else:
        (runtime / 'seat.json').write_text(json.dumps(seat, indent=2) + '\n')
    return seat


def _write_default(blob, seat, runtime):
    write_parts(blob, runtime)
    if hashlib.sha256(reassemble(runtime)).hexdigest() != seat['sha256']:
        raise SeatRefused('the written parts do not reassemble to the checkpoint')  # never expected; the manifest is not written
    (runtime / 'seat.json').write_text(json.dumps(seat, indent=2) + '\n')


def _store_holders(previous, seat, runtime, blob):
    """Keep a stored copy of every checkpoint that holds a subject, other than the default; drop the rest.

    Runs before the root parts are overwritten, so a previous default can be copied out first; a candidate that wins
    subjects without taking the default is written from its own bytes. Verifies each copy."""
    holders = {v['model'] for v in seat['subjects'].values()} - {seat['model']}
    old = dict(previous.get('checkpoints') or {})
    candidate = seat['last_decision']['model']
    orphans = sorted(m for m in holders if m not in old and m not in (previous['model'], candidate))
    if orphans:  # checked before anything is copied or removed
        raise SeatRefused(f'{orphans} hold a subject but have no stored checkpoint to keep')
    kept = {}
    for model in sorted(holders):
        if model in old:
            kept[model] = old[model]
        elif model == candidate:
            dest = runtime / CHECKPOINTS / model
            dest.mkdir(parents=True, exist_ok=True)
            write_parts(blob, dest)
            kept[model] = {'run': seat['last_decision']['run'], 'sha256': seat['last_decision']['sha256'], 'bytes': len(blob),
                           'dir': f'{CHECKPOINTS}/{model}'}
        elif model == previous['model']:
            dest = runtime / CHECKPOINTS / model
            dest.mkdir(parents=True, exist_ok=True)
            for stale in dest.glob(f'{PART_PREFIX}*'):
                stale.unlink()
            for part in sorted(runtime.glob(f'{PART_PREFIX}*')):
                shutil.copy(part, dest / part.name)
            kept[model] = {'run': previous['run'], 'sha256': previous['sha256'], 'bytes': previous['bytes'],
                           'dir': f'{CHECKPOINTS}/{model}'}
        else:
            raise SeatRefused(f'{model} holds a subject but has no stored checkpoint to keep')
        if hashlib.sha256(reassemble(runtime / kept[model]['dir'])).hexdigest() != kept[model]['sha256']:
            raise SeatRefused(f'stored checkpoint {model} does not reassemble to its sha256')
    for model, ck in old.items():
        if model not in kept:
            shutil.rmtree(runtime / ck['dir'], ignore_errors=True)
    return kept


def _git(*args):
    subprocess.run(['git', '-C', str(ROOT), *args], check=True)


def _api(method, path, token, body=None, graphql=False):
    url = 'https://api.github.com/graphql' if graphql else f'https://api.github.com{path}'
    req = urllib.request.Request(url, method=method, data=json.dumps(body).encode() if body is not None else None,
                                 headers={'Authorization': f'Bearer {token}', 'Accept': 'application/vnd.github+json'})
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.loads(r.read() or b'{}')


def push(seat, token):
    """Branch seat/run<N> from origin/main, commit the parts and seat.json, open the pull request, turn on auto-merge."""
    branch = f'seat/run{seat["run"]}'
    _git('fetch', 'origin', 'main')
    _git('checkout', '-B', branch, 'origin/main')
    _git('add', '-A', str(RUNTIME))
    _git('commit', '-m', f'seat {seat["model"]}: {seat["seated_by"]}\n\nWritten by nexus-llm/curriculum/seat_publish.py.')
    _git('push', '--force-with-lease', 'origin', f'{branch}:{branch}')
    pr = _api('POST', f'/repos/{REPO}/pulls', token, {
        'title': f'Seat {seat["model"]} as the Nexus provider checkpoint', 'head': branch, 'base': 'main',
        'body': f'Automatic seat (seat_publish.py).\n\n- {seat["seated_by"]}\n- checkpoint sha256 `{seat["sha256"]}` '
                f'({seat["bytes"]} bytes)\n- graded {seat["graded"]["on"]}: {seat["graded"]["verdict"]}, source {seat["graded"]["source"]}\n\n'
                'The build gate recomputes the hash from the parts and re-checks the seat rule. Rollback: revert this commit.'})
    q = 'mutation($id: ID!) { enablePullRequestAutoMerge(input: {pullRequestId: $id, mergeMethod: SQUASH}) { clientMutationId } }'
    _api('POST', '', token, {'query': q, 'variables': {'id': pr['node_id']}}, graphql=True)
    return pr['html_url']


def main(argv=None):
    ap = argparse.ArgumentParser(description='Publish a SEAT decision\'s checkpoint as the app\'s served model.')
    ap.add_argument('--checkpoint', required=True, help='the candidate run\'s model.pt')
    ap.add_argument('--run', type=int, required=True)
    ap.add_argument('--decision', required=True, help='seat_check.py output (JSON) for this run')
    ap.add_argument('--graded', required=True, help=f'the run\'s grade for the NEXUS tab (JSON with {", ".join(GRADED_KEYS)})')
    ap.add_argument('--direct-answers', choices=DIRECT_ANSWERS,
                    help='who writes text answers under the Nexus provider from this seat on (default: carried forward)')
    ap.add_argument('--push', action='store_true', help='commit to seat/run<N>, open the PR and enable auto-merge (GITHUB_TOKEN)')
    a = ap.parse_args(argv)
    try:
        seat = publish(a.checkpoint, a.run, json.loads(pathlib.Path(a.decision).read_text()), json.loads(pathlib.Path(a.graded).read_text()),
                       direct_answers=a.direct_answers)
    except (SeatRefused, KeyError, ValueError) as e:
        print(f'REFUSED {e}', file=sys.stderr)
        return 2
    print(f'SEATED {seat["model"]} sha256 {seat["sha256"]} ({seat["bytes"]} bytes) — {seat["seated_by"]}')
    if a.push:
        token = os.environ.get('GITHUB_TOKEN')
        if not token:
            print('ERROR --push needs GITHUB_TOKEN', file=sys.stderr)
            return 1
        print(f'PR {push(seat, token)} (auto-merge on; merges when the build gate passes)')
    return 0


if __name__ == '__main__':
    sys.exit(main())
