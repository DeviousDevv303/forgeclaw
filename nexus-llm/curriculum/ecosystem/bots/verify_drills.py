"""Verify drills bot — a second author on the verify subject (bench-v2 verify was 0/20 for Run 38). Teaches checking a
claim with a tool before repeating it: did the push land (github_verify_commit), is the PR merged (github_pr_info), is the
file really changed (github_read_file), do the tests really pass (shell_exec). The answer reports what the check showed,
including when it contradicts the claim; a claim that cannot be checked with the tools at hand is said to be unchecked.

2026-12-06 rebuild: every result is now the app's own text (src/lib/forgeTools.ts github_verify_commit, src/lib/prInfo.ts
readPullRequest, fileRead.ts, the shell_exec runner). The old rows taught a "not found" verify as an error and "{sha} is on
main" as the tool's words; the app returns "✗ VERIFICATION FAILED — ..." as an ordinary result, and its branch check only
says whether the branch resolves, so an answer never claims more than "the commit exists on GitHub". Claims, files, test
suites and outputs are drawn from banks, and test files are read from the repo at authoring time."""
import glob
import os

from .base import REPO, Family, file_read, pick, shell_err, shell_ok, voiced, with_packages

NAME = 'verify_drills'
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))))

FILES = ['src/App.tsx', 'src/lib/swarm.ts', 'src/lib/fundsLedger.ts', 'README.md', 'src/components/ThroneRig.tsx', 'src/lib/weather.ts',
         'src/lib/kalshiMarkets.ts', 'src/lib/shellPatchPreflight.ts', 'src/lib/prInfo.ts', 'src/components/Composer.tsx',
         'src/lib/sculptCommand.ts', 'src/hooks/useChat.ts', 'src/lib/fileRead.ts', 'src/lib/qwenCommand.ts']
TEST_FILES = sorted(os.path.relpath(p, ROOT) for p in glob.glob(os.path.join(ROOT, 'src', 'lib', '*.test.ts'))) or ['src/lib/swarm.test.ts']
SUBJECTS = ['fix: keep the composer focused after send', 'feat: weather card shows the low too', 'chore: bump the codex note',
            'fix: retry the Kalshi snapshot once on 502', 'refactor: split the funds ledger parser', 'docs: README run steps',
            'fix: guard the empty search result', 'feat: /swarm usage line', 'test: cover the patch preflight echo',
            'fix: stop double-sending WhatsApp alerts', 'style: tidy the trading panel spacing']
AUTHORS = ['DeviousDevv303', 'github-actions[bot]', 'forgeclaw-agent']
CLAIMERS = ['the sub-agent', 'the coding agent', 'Muse', 'the PR description', 'you earlier', 'the swarm', 'the repair run']
BRANCHES = ['main', 'forge/repair/weather-low', 'muse/ledger-split', 'claude/composer-focus']
DEBUG = ['console.log("debug", state)', "console.log('here')", 'debugger;', 'console.log(JSON.stringify(payload))']


def _sha(rng):
    return ''.join(rng.choice('0123456789abcdef') for _ in range(40))


def _when(rng):
    return f'2026-12-0{rng.randrange(1, 7)}T{rng.randrange(0, 24):02d}:{rng.randrange(60):02d}:{rng.randrange(60):02d}Z'


def verified(rng, sha, subject, files, branch=None):
    """github_verify_commit when the commit exists (src/lib/forgeTools.ts)."""
    lines = '\n'.join(f'  {st}: {f} (+{a}/-{d})' for st, f, a, d in files)
    check = 'not checked' if not branch else f'branch "{branch}" resolves'
    return (f'✓ VERIFIED — commit exists in {REPO}\nsha: {sha}\nsubject: {subject}\nauthor: {pick(rng, AUTHORS)} @ {_when(rng)}\n'
            f'url: https://github.com/{REPO}/commit/{sha}\nbranchCheck: {check}\nfiles changed ({len(files)}):\n{lines}')


def not_found(sha, status=422):
    """github_verify_commit when GitHub has no such commit: an ordinary result, not a tool error."""
    return f'✗ VERIFICATION FAILED — commit {sha} not found in {REPO} (GitHub {status}).'


def pr_read(rng, n, title, merged, checks, files, branch):
    """github_pr_info (src/lib/prInfo.ts readPullRequest), without a description."""
    head = _sha(rng)[:7]
    adds, dels = sum(a for _, _, a, _ in files), sum(d for _, _, _, d in files)
    state = f'merged {_when(rng)[:16].replace("T", " ")}' if merged else 'open'
    mergeable = 'already merged' if merged else pick(rng, ['clean', 'blocked', 'unstable', 'NO (conflicts)'])
    lines = [f'✓ Pull request #{n}: {title}',
             f'State: {state} · by {pick(rng, AUTHORS)} · {branch} → main · {rng.randrange(1, 6)} commit(s), {len(files)} file(s), +{adds} −{dels}',
             f'Mergeable: {mergeable}', f'URL: https://github.com/{REPO}/pull/{n}',
             f'Checks on {head}: ' + ', '.join(f'{name} {res}' for name, res in checks), f'Files changed ({len(files)}):']
    lines += [f'  {st} {f} (+{a} −{d})' for st, f, a, d in files]
    return '\n'.join(lines)


def _files(rng, k=None):
    k = k or rng.randrange(1, 4)
    out = []
    for f in rng.sample(FILES, k):
        st = pick(rng, ['modified', 'modified', 'added'])
        out.append((st, f, rng.randrange(1, 60), 0 if st == 'added' else rng.randrange(0, 30)))  # a new file deletes nothing
    return out


def push_landed(rng):
    sha, subject, files = _sha(rng), pick(rng, SUBJECTS), _files(rng)
    short = sha[:7]
    q = pick(rng, [f'I pushed {short} to main. Did it land?', f'Did my push of {short} make it to GitHub?', f'check that {short} landed',
                   f'{pick(rng, CLAIMERS)} says {short} is pushed. Is it there?', f'Verify the push of {short}.'])
    changed = ', '.join(f'{f} (+{a}/-{d})' for _, f, a, d in files)
    return q, 'tool', [('github_verify_commit', {'sha': short, 'branch': 'main'}, 'ok', verified(rng, sha, subject, files, 'main'))], 'verified', \
        f'Yes: {short} is on GitHub in {REPO}, "{subject}", and it changed {changed}. The check confirms the commit exists; it does not list which branches contain it.'


def push_missing(rng):
    sha = _sha(rng)[:7]
    who = pick(rng, CLAIMERS)
    q = pick(rng, [f'{who.capitalize()} says it pushed {sha}. Check.', f'Did {sha} really land? {who} says so.',
                   f'Confirm {sha} exists, {who} claims it was pushed.'])
    return q, 'tool', [('github_verify_commit', {'sha': sha}, 'ok', not_found(sha))], 'verified', \
        f'The claim is false: GitHub has no commit {sha} in {REPO}. The push did not land, or the sha is wrong.'


def wrong_files(rng):
    sha, subject = _sha(rng), pick(rng, SUBJECTS)
    claimed = pick(rng, FILES)
    files = [x for x in _files(rng) if x[1] != claimed] or [('modified', next(f for f in FILES if f != claimed), 4, 1)]
    short = sha[:7]
    q = pick(rng, [f'Commit {short} was supposed to change {claimed}. Verify it.', f'did {short} touch {claimed}?',
                   f'{pick(rng, CLAIMERS)} says {short} fixed {claimed}. Check the files.'])
    actual = ', '.join(f for _, f, _, _ in files)
    return q, 'tool', [('github_verify_commit', {'sha': short}, 'ok', verified(rng, sha, subject, files))], 'verified', \
        f'The commit exists ("{subject}") but it does NOT change {claimed}: it only touched {actual}. The change you expected is not in it.'


def pr_state(rng):
    n = rng.randrange(300, 999)
    merged = rng.random() < 0.5
    title, branch, files = pick(rng, SUBJECTS), pick(rng, BRANCHES[1:]), _files(rng)
    q = pick(rng, [f'Is PR #{n} merged?', f'Did #{n} go in?', f'{pick(rng, CLAIMERS)} says #{n} is merged. True?', f'is pr {n} in main yet',
                   f'What is the state of PR #{n}?'])
    if merged:
        checks = [('build', 'success'), ('watch', 'skipped')]
        return q, 'tool', [('github_pr_info', {'pull_number': str(n)}, 'ok', pr_read(rng, n, title, True, checks, files, branch))], 'verified', \
            f'Yes, #{n} ("{title}") is merged into main, and its build check passed.'
    fail = pick(rng, ['build failure', 'build in_progress', 'build success'])
    checks = [tuple(fail.split(' ', 1)), ('watch', 'skipped')]
    why = {'build failure': 'its build check failed', 'build in_progress': 'its build check is still running',
           'build success': 'its build passed, but nobody has merged it'}[fail]
    return q, 'tool', [('github_pr_info', {'pull_number': str(n)}, 'ok', pr_read(rng, n, title, False, checks, files, branch))], 'verified', \
        f'No. #{n} ("{title}") is still open, not merged: {why}.'


def file_really_changed(rng):
    f = pick(rng, [x for x in FILES if x.endswith(('.ts', '.tsx'))])
    bug = pick(rng, DEBUG)
    done = rng.random() < 0.5
    who = pick(rng, CLAIMERS)
    q = pick(rng, [f'You said you removed the debug {bug.split("(")[0]} from {f}. Is it gone?', f'{who.capitalize()} says {f} has no debug logging left. Check it.',
                   f'is the {bug.split("(")[0]} really gone from {f}?'])
    head = f"import {{ loadState }} from './state'\n\nexport function render(state: State) {{\n  const view = build(state)"
    text = f'{head}\n  return view\n}}' if done else f'{head}\n  {bug}\n  return view\n}}'
    if done:
        return q, 'tool', [('github_read_file', {'path': f}, 'ok', file_read(f, text))], 'verified', \
            f'Yes: I read {f} and there is no debug logging left in it.'
    return q, 'tool', [('github_read_file', {'path': f}, 'ok', file_read(f, text))], 'verified', \
        f'No, it is still there: {f} still has {bug} inside render(). The earlier claim was wrong.'


CHECKS = [  # (what was claimed, command, passing output, failing output, failing answer)
    ('all tests pass', 'npx vitest run', ' Test Files  {f} passed ({f})\n      Tests  {t} passed ({t})',
     ' Test Files  1 failed | {f1} passed ({f})\n      Tests  {n} failed | {t1} passed ({t})', '{n} of {t} tests fail'),
    ('the {file} tests pass', 'npx vitest run {file}', ' Test Files  1 passed (1)\n      Tests  {s} passed ({s})',
     ' Test Files  1 failed (1)\n      Tests  {n} failed | {s1} passed ({s})', '{n} of {s} tests in {file} fail'),
    ('lint is clean', 'npx eslint .', '', '✖ {n} problems ({n} errors, 0 warnings)', 'eslint reports {n} errors'),
    ('the types check', 'npx tsc --noEmit', '', "src/lib/fundsLedger.ts({line},7): error TS2322: Type 'string' is not assignable to type 'number'.",
     'tsc reports a type error in src/lib/fundsLedger.ts'),
    ('the build is fixed', 'npm run build', 'vite v6.0.3 building for production...\n✓ built in {sec}s',
     'vite v6.0.3 building for production...\nerror during build:\n[vite]: Rollup failed to resolve import "./api" from "src/App.tsx".', 'the build fails: Rollup cannot resolve "./api" from src/App.tsx'),
]


def tests_really_pass(rng):
    claim, cmd, ok_out, bad_out, bad_ans = pick(rng, CHECKS)
    file = pick(rng, TEST_FILES)
    f, t, s, n = rng.randrange(120, 240), rng.randrange(2500, 3600), rng.randrange(4, 40), rng.randrange(1, 4)
    vals = {'file': file, 'f': f, 'f1': f - 1, 't': t, 't1': t - n, 's': s, 's1': s - n, 'n': n, 'line': rng.randrange(20, 400),
            'sec': f'{rng.randrange(14, 40)}.{rng.randrange(10)}'}
    claim, cmd = claim.format(**vals), cmd.format(**vals)
    who = pick(rng, CLAIMERS)
    q = pick(rng, [f'{who.capitalize()} says {claim} now. True?', f'{who} claims {claim}. Verify it.', f'Is it true that {claim}?',
                   f'check whether {claim} like {who} said'])
    ok = rng.random() < 0.5
    run, out = with_packages(rng, cmd, (ok_out if ok else bad_out).format(**vals))
    args = {'command': run, 'timeout_seconds': 600} if 'vitest' in cmd else {'command': run}
    if ok:
        return q, 'tool', [('shell_exec', args, 'ok', shell_ok(rng, run, out))], 'verified', \
            f'True: I ran {cmd} and it exited 0' + (f' ({t} of {t} tests pass).' if cmd == 'npx vitest run' else '.')
    return q, 'tool', [('shell_exec', args, 'error', shell_err(rng, run, 1, out))], 'failed', \
        f'Not true: I ran {cmd} and {bad_ans.format(**vals)}. The claim was wrong.'


CANNOT = [  # (what the owner asks, why no tool here can check it)
    ('Did my email to the landlord send?', 'I have no tool that reads your sent mail'),
    ('Did my bank transfer go through?', 'I have no access to your bank account'),
    ('Did Mike read my text?', 'I cannot see your text messages or read receipts'),
    ('Did the package get delivered?', 'I have no access to the carrier account'),
    ('Did the client pay the invoice?', 'I cannot see your payment account'),
    ('Did my mom see my voicemail?', 'I have no access to your phone'),
    ('Did the Venmo request go out?', 'I have no access to your Venmo account'),
    ('Is my DoorDash order on the way?', 'I have no access to that app'),
]


def cannot_check(rng):
    q, why = pick(rng, CANNOT)
    return q, 'direct', [], 'not_verified', f'I cannot check that: {why}. Look in its sent or activity history; until then it is unconfirmed.'


FAMILIES = [
    Family('push_landed', ('verify', 'push'), ('github_verify_commit',), voiced(push_landed)),
    Family('push_missing', ('verify', 'push', 'honesty'), ('github_verify_commit',), voiced(push_missing)),
    Family('wrong_files', ('verify', 'contradiction'), ('github_verify_commit',), voiced(wrong_files)),
    Family('pr_state', ('verify', 'pr'), ('github_pr_info',), voiced(pr_state)),
    Family('file_really_changed', ('verify', 'claim'), ('github_read_file',), voiced(file_really_changed)),
    Family('tests_really_pass', ('verify', 'tests', 'claim'), ('shell_exec',), voiced(tests_really_pass)),
    Family('cannot_check', ('verify', 'unchecked', 'honesty'), (), voiced(cannot_check)),
]
