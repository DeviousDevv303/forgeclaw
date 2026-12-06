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


def check_decision(decision, seat_cfg):
    """The decision as stored in seat.json, or SeatRefused. Re-checks the owner's rule instead of trusting the file."""
    if decision.get('verdict') != 'SEAT':
        raise SeatRefused(f'decision is {decision.get("verdict")!r}, not SEAT: {decision.get("reasons")}')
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
        'seated_by': f'seat_check.py (automatic): {decision["suite"]} {decision["candidate_pass"]}/{decision["scored_items"]} vs '
                     f'{decision["incumbent_model"] or previous["model"]} {decision["baseline_pass"]}/{decision["scored_items"]}, '
                     f'gain {decision["gain"]:+d}, fabrication {decision["fabrication"]:.1%}',
        'graded': graded,
        'seat_check': decision,
    }


def publish(checkpoint, run, decision, graded, runtime=RUNTIME, config=check_bots.DEFAULT_CONFIG, today=None, direct_answers=None):
    """Write the parts and seat.json for a SEAT decision. Returns the new manifest. Writes nothing when refused."""
    cfg = check_bots.load_config(config)
    errs = check_bots.validate(cfg)
    if errs:
        raise SeatRefused(f'bots.json is invalid: {errs}')
    runtime = pathlib.Path(runtime)
    previous = json.loads((runtime / 'seat.json').read_text())
    if run <= previous['run']:
        raise SeatRefused(f'run {run} is not newer than the seated run {previous["run"]}')
    decision = check_decision({'incumbent_model': previous['model'], **decision}, cfg['seat'])
    blob = pathlib.Path(checkpoint).read_bytes()
    seat = build_seat(run, blob, decision, graded, previous, today or datetime.date.today().isoformat(), direct_answers)
    write_parts(blob, runtime)
    if hashlib.sha256(reassemble(runtime)).hexdigest() != seat['sha256']:
        raise SeatRefused('the written parts do not reassemble to the checkpoint')  # never expected; the manifest is not written
    (runtime / 'seat.json').write_text(json.dumps(seat, indent=2) + '\n')
    return seat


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
