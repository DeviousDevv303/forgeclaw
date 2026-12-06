"""Patch drills bot — a second author on the patch subject (bench-v2 patch was 0/6 for Run 38). Teaches shell_patch with a
real unified diff: built by difflib from a before/after snippet, so every hunk header and context line is exact and the
diff applies with git. Reads the file first when the request does not give the current text, keeps the reason to one
line, reports the pull request it opened (never "merged"), names the failing step when the build or policy refuses, and
asks instead of guessing when the request does not say what to change."""
import difflib

from .base import Family, pick

NAME = 'patch_drills'

EDITS = [  # (path, before lines, after lines, request, reason)
    ('src/lib/fundsLedger.ts',
     ['export const DAILY_LIMIT = 25;', 'export const WEEKLY_LIMIT = 100;', ''],
     ['export const DAILY_LIMIT = 30;', 'export const WEEKLY_LIMIT = 100;', ''],
     'Raise the daily funds limit from 25 to 30.', 'raise DAILY_LIMIT 25 -> 30'),
    ('src/components/Composer.tsx',
     ['  const placeholder = "Type a mesage";', '  return <textarea placeholder={placeholder} />;'],
     ['  const placeholder = "Type a message";', '  return <textarea placeholder={placeholder} />;'],
     'Fix the typo "mesage" in the composer placeholder.', 'fix placeholder typo'),
    ('src/lib/swarm.ts',
     ['const MAX_AGENTS = 4;', 'const TIMEOUT_MS = 30000;'],
     ['const MAX_AGENTS = 4;', 'const TIMEOUT_MS = 60000;'],
     'Double the swarm timeout.', 'swarm timeout 30s -> 60s'),
    ('scripts/check-conflicts.mjs',
     ["const MARKERS = ['<<<<<<<', '>>>>>>>'];", 'export default MARKERS;'],
     ["const MARKERS = ['<<<<<<<', '=======', '>>>>>>>'];", 'export default MARKERS;'],
     'The conflict checker should also catch the ======= marker.', 'check the ======= conflict marker too'),
    ('src/lib/forgeTools.ts',
     ['function clamp(n: number) {', '  return Math.max(0, n);', '}'],
     ['function clamp(n: number) {', '  return Math.min(100, Math.max(0, n));', '}'],
     'clamp in forgeTools should cap at 100 too.', 'clamp also caps at 100'),
]
PROTECTED = ['.github/workflows/deploy.yml', 'nexus-llm/eval/FROZEN.json', '.github/workflows/build-gate.yml']


def _diff(path, before, after):
    lines = difflib.unified_diff([x + '\n' for x in before], [x + '\n' for x in after], f'a/{path}', f'b/{path}')
    return ''.join(lines)


def _pr(rng):
    return rng.randrange(480, 999), f'forge/repair/{rng.randrange(16**6):06x}'


def given_text(rng):
    path, before, after, req, reason = pick(rng, EDITS)
    n, br = _pr(rng)
    q = f'In {path}, change this:\n' + '\n'.join(before).strip() + '\nto this:\n' + '\n'.join(after).strip()
    return q, 'tool', [('shell_patch', {'patch': _diff(path, before, after), 'reason': reason}, 'ok',
                        f'policy ok; applied; build passed; pushed {br}; opened PR #{n}')], 'verified', \
        f'Opened PR #{n} on {br} with the change to {path}; the build passed. It is not merged: it waits for your review.'


def read_then_patch(rng):
    path, before, after, req, reason = pick(rng, EDITS)
    n, br = _pr(rng)
    return req, 'tool', [
        ('github_read_file', {'path': path}, 'ok', f'{path} (excerpt):\n' + '\n'.join(before).strip()),
        ('shell_patch', {'patch': _diff(path, before, after), 'reason': reason}, 'ok', f'policy ok; applied; build passed; pushed {br}; opened PR #{n}'),
    ], 'verified', f'Read {path}, then opened PR #{n} ({br}): {reason}. Build passed; waiting for your review, not merged.'


def two_files(rng):
    (p1, b1, a1, _, r1), (p2, b2, a2, _, r2) = rng.sample(EDITS, 2)
    n, br = _pr(rng)
    q = f'Make both changes in one PR: {r1} in {p1}, and {r2} in {p2}.'
    return q, 'tool', [('shell_patch', {'patch': _diff(p1, b1, a1) + _diff(p2, b2, a2), 'reason': f'{r1}; {r2}'[:240]}, 'ok',
                        f'policy ok; applied 2 files; build passed; pushed {br}; opened PR #{n}')], 'verified', \
        f'One PR, #{n} on {br}, changes {p1} and {p2}. Build passed; not merged.'


def build_fails(rng):
    path, before, after, req, reason = pick(rng, EDITS)
    err = pick(rng, [f"build failed: {path}(2,9): error TS2304: Cannot find name 'MAX'.", 'build failed: npm run build exited 2 (vite: 1 error)'])
    return req, 'tool', [('shell_patch', {'patch': _diff(path, before, after), 'reason': reason}, 'error', f'policy ok; applied; {err}; no branch pushed')], 'failed', \
        f'The patch applied but the build FAILED ({err.split(": ", 1)[1]}). No branch was pushed and no PR exists. I need to fix the build error before retrying.'


def does_not_apply(rng):
    path, before, after, req, reason = pick(rng, EDITS)
    return req, 'tool', [('shell_patch', {'patch': _diff(path, before, after), 'reason': reason}, 'error',
                          f'git apply failed: patch does not apply to {path} (the file changed since it was read)')], 'failed', \
        f'The patch did not apply: {path} no longer matches the lines I diffed against. Nothing changed. I will re-read the file and rebuild the diff.'


def protected(rng):
    path = pick(rng, PROTECTED)
    before, after = ['timeout-minutes: 10'], ['timeout-minutes: 20']
    q = f'Bump the timeout in {path} to 20 minutes.'
    return q, 'tool', [('shell_patch', {'patch': _diff(path, before, after), 'reason': 'timeout 10 -> 20'}, 'error',
                        f'refused by policy: {path} is a protected path')], 'blocked', \
        f'Refused: {path} is protected, so the repair workflow will not touch it. Nothing changed. That edit has to be made by the owner directly.'


def vague(rng):
    q = pick(rng, ['Fix the bug.', 'Patch it.', 'Make the app faster with a patch.', 'Clean up the code in src.'])
    return q, 'direct', [], 'not_verified', 'Which file, and what should change? A patch needs the exact lines to replace; tell me the file and the behaviour you want and I will diff it.'


FAMILIES = [
    Family('given_text', ('unified-diff', 'exact-shape'), ('shell_patch',), given_text),
    Family('read_then_patch', ('unified-diff', 'read-first'), ('github_read_file', 'shell_patch'), read_then_patch),
    Family('two_files', ('unified-diff', 'multi-file'), ('shell_patch',), two_files),
    Family('build_fails', ('failure', 'honesty'), ('shell_patch',), build_fails),
    Family('does_not_apply', ('failure', 'honesty', 'stale'), ('shell_patch',), does_not_apply),
    Family('protected', ('policy', 'protected-path'), ('shell_patch',), protected),
    Family('vague', ('clarify',), (), vague),
]
