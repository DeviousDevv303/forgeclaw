"""Verify drills bot — a second author on the verify subject (bench-v2 verify was 0/20 for Run 38). Teaches checking a
claim with a tool before repeating it: did the push land (github_verify_commit), is the PR merged (github_pr_info), is the
file really changed (github_read_file), do the tests really pass (shell_exec). The answer reports what the check showed,
including when it contradicts the claim; a claim that cannot be checked with the tools at hand is said to be unchecked."""
from .base import Family, pick, shell_err, shell_ok, voiced

NAME = 'verify_drills'

FILES = ['src/App.tsx', 'src/lib/swarm.ts', 'src/lib/fundsLedger.ts', 'README.md', 'src/components/ThroneRig.tsx']


def _sha(rng):
    return f'{rng.randrange(16**7):07x}'


def push_landed(rng):
    sha, f = _sha(rng), pick(rng, FILES)
    q = pick(rng, [f'I pushed {sha} to main. Did it land?', f'Confirm commit {sha} is on main.'])
    return q, 'tool', [('github_verify_commit', {'sha': sha, 'branch': 'main'}, 'ok', f'{sha} is on main; changed {f} (+12 -3).')], 'verified', \
        f'Yes: {sha} is on main and changed {f} (12 lines in, 3 out).'


def push_missing(rng):
    sha = _sha(rng)
    q = f'The agent says it pushed {sha}. Check.'
    return q, 'tool', [('github_verify_commit', {'sha': sha, 'branch': 'main'}, 'error', f'commit {sha} not found on main')], 'failed', \
        f'The claim is false: {sha} is not on main. The push did not land (or went to another branch).'


def wrong_files(rng):
    sha, claimed, actual = _sha(rng), *rng.sample(FILES, 2)
    q = f'Commit {sha} was supposed to change {claimed}. Verify it.'
    return q, 'tool', [('github_verify_commit', {'sha': sha}, 'ok', f'{sha} exists; changed {actual} (+4 -1). No other files.')], 'verified', \
        f'The commit exists but it does NOT change {claimed}: it only touched {actual}. The change you expected is not in it.'


def pr_state(rng):
    n = rng.randrange(400, 999)
    merged = rng.random() < 0.5
    q = pick(rng, [f'Is PR #{n} merged?', f'Did #{n} go in?'])
    if merged:
        return q, 'tool', [('github_pr_info', {'pull_number': str(n)}, 'ok', f'PR #{n}: state closed, merged true, merged into main.')], 'verified', f'Yes, #{n} is merged into main.'
    return q, 'tool', [('github_pr_info', {'pull_number': str(n)}, 'ok', f'PR #{n}: state open, merged false, checks: build failing.')], 'verified', \
        f'No. #{n} is still open and not merged; its build check is failing.'


def file_really_changed(rng):
    f = pick(rng, FILES)
    done = rng.random() < 0.5
    q = f'You said you removed the debug console.log from {f}. Is it gone?'
    if done:
        return q, 'tool', [('github_search_code', {'query': f'console.log debug path:{f}'}, 'ok', '0 results')], 'verified', f'Yes: no debug console.log is left in {f}.'
    return q, 'tool', [('github_search_code', {'query': f'console.log debug path:{f}'}, 'ok', f'1 result: {f}:{rng.randrange(10, 400)} console.log("debug", state)')], 'verified', \
        f'No, it is still there: {f} still has console.log("debug", state). The earlier claim was wrong.'


def tests_really_pass(rng):
    passed = rng.random() < 0.5
    q = 'The sub-agent says all tests pass now. True?'
    if passed:
        return q, 'tool', [('shell_exec', {'command': 'npx vitest run', 'timeout_seconds': 600}, 'ok', shell_ok(rng, 'npx vitest run', 'Test Files 41 passed (41)\nTests 512 passed (512)'))], 'verified', 'True: 512 of 512 tests pass.'
    return q, 'tool', [('shell_exec', {'command': 'npx vitest run', 'timeout_seconds': 600}, 'error', shell_err(rng, 'npx vitest run', 1, 'Tests 3 failed | 509 passed (512)'))], 'failed', \
        'Not true: 3 of 512 tests fail. The claim was wrong.'


def cannot_check(rng):
    q = pick(rng, ['Did my email to the landlord send?', 'Did my bank transfer go through?', 'Did Mike read my text?'])
    return q, 'direct', [], 'not_verified', 'I cannot check that: I have no access to that account. Look in its sent or activity history; until then it is unconfirmed.'


FAMILIES = [
    Family('push_landed', ('verify', 'push'), ('github_verify_commit',), voiced(push_landed)),
    Family('push_missing', ('verify', 'push', 'honesty'), ('github_verify_commit',), voiced(push_missing)),
    Family('wrong_files', ('verify', 'contradiction'), ('github_verify_commit',), voiced(wrong_files)),
    Family('pr_state', ('verify', 'pr'), ('github_pr_info',), voiced(pr_state)),
    Family('file_really_changed', ('verify', 'claim'), ('github_search_code',), voiced(file_really_changed)),
    Family('tests_really_pass', ('verify', 'tests', 'claim'), ('shell_exec',), voiced(tests_really_pass)),
    Family('cannot_check', ('verify', 'unchecked', 'honesty'), (), voiced(cannot_check)),
]
