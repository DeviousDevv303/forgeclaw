"""Shared machinery for the repo-side subject bots.

A bot is a list of scenario families. Each family has tags (matched against the bot's `focus` in bots.json) and the tools
it teaches. `author()` picks families by weight, and the weights are where the ecosystem's signals land:
  focus tag hit      x(1 + FOCUS_GAIN)    calibration from bots.json
  coverage.gap tool  x(1 + GAP_GAIN)      from coverage_scout: a tool this bot owns is under-taught
  grade.failure tool x(1 + FAIL_GAIN * k) from error_miner: the model got this tool or route wrong k times
Every row is built with grammar.transcript and must pass grammar.check_transcript before it leaves the bot.
"""
import hashlib
import random
from dataclasses import dataclass, field
from typing import Callable

from .. import grammar

FOCUS_GAIN = 2.0
GAP_GAIN = 2.0
FAIL_GAIN = 1.0
FAIL_CAP = 5


@dataclass
class Family:
    name: str
    tags: tuple
    tools: tuple
    build: Callable  # rng -> (prompt, route, steps, evidence, answer)
    routes: tuple = field(default=())  # routes this family teaches; inferred from a sample when empty


def steer_weights(families, focus=(), inbox=()):
    """Weight per family from focus + inbox messages. Returns {family.name: weight}."""
    focus = [f.lower() for f in focus]
    gaps, fails = set(), {}
    for m in inbox:
        b = m.get('body') or {}
        if m.get('topic') == 'coverage.gap':
            gaps.update(b.get('tools', []))
            gaps.update(b.get('tags', []))
        elif m.get('topic') == 'grade.failure':
            for key in (b.get('expected_tool'), b.get('expected_route'), b.get('lane')):
                if key:
                    fails[key] = fails.get(key, 0) + int(b.get('count', 1))
    w = {}
    for fam in families:
        x = 1.0
        text = ' '.join(fam.tags + fam.tools + (fam.name,)).lower()
        if any(f in text for f in focus if f):
            x *= 1 + FOCUS_GAIN
        if gaps & (set(fam.tools) | set(fam.tags)):
            x *= 1 + GAP_GAIN
        k = sum(c for key, c in fails.items() if key in fam.tools or key in fam.tags or key in fam.routes)
        if k:
            x *= 1 + FAIL_GAIN * min(k, FAIL_CAP)
        w[fam.name] = x
    return w


def author(bot, families, n, seed, focus=(), max_tokens=None, inbox=(), cycle='c0'):
    """Write n rows. Returns (rows, stats). Rows over max_tokens are kept and marked (owner order 2026-12-06: length is not
    a rejection; the mix builder splits them); invalid rows are a bug in the bot and raise."""
    rng = random.Random(seed)
    for fam in families:
        if not fam.routes:
            fam.routes = (fam.build(random.Random(0))[1],)
    weights = steer_weights(families, focus, inbox)
    names = [f.name for f in families]
    by_name = {f.name: f for f in families}
    rows, stats = [], {'by_family': {}, 'over_max_tokens': 0, 'weights': weights, 'exact_tokens': grammar.EXACT_TOKENS}
    for i in range(n):
        fam = by_name[rng.choices(names, weights=[weights[x] for x in names])[0]]
        prompt, route, steps, evidence, answer = fam.build(rng)
        text = grammar.transcript(route, steps, evidence, answer)
        errs = grammar.check_transcript(text)
        if errs:
            raise AssertionError(f'{bot}/{fam.name} built an invalid row: {errs}')
        tokens = grammar.token_len(prompt, text)
        h = hashlib.sha256((prompt + text).encode()).hexdigest()[:12]
        row = {'id': f'{bot}-{cycle}-{i:05d}-{h}', 'synthetic': True, 'prompt': prompt, 'text': text,
               'kind': f'{bot}_{fam.name}', 'mode': 'create', 'copySpans': [], 'tokens': tokens,
               'provenance': {'source': f'curriculum/ecosystem/bots/{bot}', 'family': fam.name, 'cycle': cycle,
                              'label': 'synthetic', 'synthetic': True, 'guardian_eligible': False,
                              'tokens_exact': grammar.EXACT_TOKENS}}
        if max_tokens is not None and tokens > max_tokens:
            row['over_max_tokens'] = True
            stats['over_max_tokens'] += 1
        rows.append(row)
        stats['by_family'][fam.name] = stats['by_family'].get(fam.name, 0) + 1
    return rows, stats


def within_estimate(build, limit=630, tries=24):
    """A family builder that re-draws until its row fits `limit` by grammar.estimate_len, the bound CI applies when
    sentencepiece is absent. For bots whose results are long in the app's own words (a failed shell-repair run lists every
    step), so their rows fit both counts and come out the same in CI and on the VM. The last draw is returned if none fits,
    and the length test then names the family."""
    def wrapped(rng):
        for _ in range(tries):
            out = build(rng)
            prompt, route, steps, evidence, answer = out
            if grammar.estimate_len(prompt, grammar.transcript(route, steps, evidence, answer)) <= limit:
                return out
        return out
    wrapped.__name__ = build.__name__
    wrapped.__doc__ = build.__doc__
    return wrapped


def pick(rng, seq):
    return seq[rng.randrange(len(seq))]


# shell_exec results in the app's own words (src/lib/forgeTools.ts, case 'shell_exec'): the command runs in a GitHub Actions
# workflow; exit 0 reads "Shell execution complete.", any other exit is a [TOOL ERROR], and wait=false only dispatches.
def _shell_ids(rng):
    run = rng.randrange(1000, 9999)
    return run, f'shell-{1796500000000 + rng.randrange(10**8)}-' + ''.join(rng.choice('abcdefghijklmnopqrstuvwxyz0123456789') for _ in range(6))


def shell_ok(rng, command, output):
    run, inv = _shell_ids(rng)
    return (f'Shell execution complete.\nRun #{run}\nInvocation: {inv}\nCommand: {command}\nExit code: 0\n\n'
            f'{output or "(command produced no output)"}')


def shell_err(rng, command, code, output):
    run, inv = _shell_ids(rng)
    return (f'[TOOL ERROR] Shell execution failed.\nRun #{run}\nInvocation: {inv}\nCommand: {command}\nExit code: {code}\n'
            f'Conclusion: failure\n\n{output or "(no command output captured)"}')


def shell_dispatched(rng):
    run, inv = _shell_ids(rng)
    return f'Shell execution dispatched. Run #{run}\nInvocation: {inv}\nURL: https://github.com/DeviousDevv303/forgeclaw/actions/runs/{run}000'


def shell_timed_out(rng, seconds):
    run, inv = _shell_ids(rng)
    return (f'[TOOL ERROR] Shell execution timed out waiting after {seconds}s, but the run may STILL BE RUNNING on GitHub. '
            f'Do NOT retry the command (a retry would execute it a second time); open the URL to check. Run #{run}\n'
            f'Invocation: {inv}\nLast status: in_progress\nConclusion: unknown')


# generate_image results in the app's own words (src/lib/forgeTools.ts, case 'generate_image'): the picture is drawn by the
# generate-image workflow (FLUX.2 klein 4B up to 512x512), and the result names the run, the invocation and the prompt used.
def image_ok(rng, prompt, width=512, height=512):
    run = rng.randrange(1000, 9999)
    inv = f'sd-{1796500000000 + rng.randrange(10**8)}-' + ''.join(rng.choice('abcdefghijklmnopqrstuvwxyz0123456789') for _ in range(6))
    model = 'FLUX.2 klein 4B' if width <= 512 and height <= 512 else 'Stable Diffusion v1.5'
    return (f"✓ Image generated by Nexus Intelligence's image generator ({model}) ({width}x{height}, {rng.randrange(180, 520)} KB) "
            f'via run #{run}.\nInvocation: {inv}\nEnhanced prompt: "{prompt}"\n'
            f'Run: https://github.com/DeviousDevv303/forgeclaw/actions/runs/{run}000')
