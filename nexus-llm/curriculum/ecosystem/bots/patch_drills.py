"""Patch drills bot — a second author on the patch subject (bench-v2 patch was 0/6 for Run 38). Teaches shell_patch with a
real unified diff: built by difflib from a before/after snippet, so every hunk header and context line is exact and the
diff applies with git. Reads the file first when the request does not give the current text, keeps the reason to one
line, reports the pull request it opened (never "merged"), names the failing step when the build or policy refuses, and
asks instead of guessing when the request does not say what to change.

Rebuilt 2026-12-06 after the audit (37 distinct prompts in 1,000 rows; results the app never returns; and two "successful"
edits to protected paths, src/lib/forgeTools.ts and scripts/, which the shell-repair workflow refuses). Results are now the
app's own text: src/lib/forgeTools.ts reportProposalRun (`✓ Shell-patch <id>: build-validated and proposed as pull request
#N on forge/repair/<id> (not merged; review it).`, a failed run's step list), src/lib/shellPatchPreflight.ts (the git apply
--check refusal, whose base64 echo of the patch the app now replaces so git's error fits the excerpt), src/lib/fileRead.ts
formatFileRead (`File: <path> (<bytes> bytes)`). Edits are composed from banks of files, constants, flags, defaults and
typos, so the bot writes thousands of distinct, applicable diffs. Protected paths come from .github/protected-paths.txt and
only ever appear as refusals.
"""
import re
import difflib

from .base import Family, pick, within_estimate
from .phrasing import voice

NAME = 'patch_drills'
REPO = 'DeviousDevv303/forgeclaw'

EDITS = [  # (path, before lines, after lines, request, reason) — hand-written; all paths are unprotected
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
    ('src/lib/conflictMarkers.ts',
     ["const MARKERS = ['<<<<<<<', '>>>>>>>'];", 'export default MARKERS;'],
     ["const MARKERS = ['<<<<<<<', '=======', '>>>>>>>'];", 'export default MARKERS;'],
     'The conflict checker should also catch the ======= marker.', 'check the ======= conflict marker too'),
    ('src/lib/mathUtils.ts',
     ['export function clamp(n: number) {', '  return Math.max(0, n);', '}'],
     ['export function clamp(n: number) {', '  return Math.min(100, Math.max(0, n));', '}'],
     'clamp in mathUtils should cap at 100 too.', 'clamp also caps at 100'),
]

FILES = ('src/lib/fundsLedger.ts', 'src/lib/swarm.ts', 'src/lib/weather.ts', 'src/lib/kalshiMarkets.ts', 'src/lib/ddgWorkflowSearch.ts',
         'src/lib/imageResearch.ts', 'src/lib/fileRead.ts', 'src/lib/codeReview.ts', 'src/lib/shellPatchPreflight.ts', 'src/lib/settings.ts',
         'src/lib/notifications.ts', 'src/lib/agentLoop.ts', 'src/lib/ai/providerRouter.ts', 'src/lib/ai/qwenContext.ts',
         'src/lib/kalshiExecution.ts', 'src/lib/espnFightStats.ts', 'src/lib/toolExposure.ts', 'src/lib/nexusGuidance.ts',
         'src/components/Composer.tsx', 'src/components/ChatPanel.tsx', 'src/components/SettingsPanel.tsx', 'src/components/TradingDesk.tsx',
         'src/components/ImagePanel.tsx', 'src/hooks/usePolling.ts', 'src/hooks/useMemoryStore.ts', 'src/utils/format.ts', 'src/utils/time.ts')
CONSTANTS = ('MAX_RETRIES', 'TIMEOUT_MS', 'POLL_INTERVAL_MS', 'PAGE_SIZE', 'CACHE_TTL_MS', 'MAX_AGENTS', 'DAILY_LIMIT', 'WEEKLY_LIMIT',
             'MAX_RESULTS', 'MAX_TOKENS', 'BACKOFF_MS', 'MAX_FILE_CHARS', 'HISTORY_LIMIT', 'DEBOUNCE_MS', 'MAX_ATTACHMENTS',
             'TOAST_DURATION_MS', 'MAX_CONCURRENT_RUNS', 'SEARCH_COUNT', 'MAX_ORDER_CONTRACTS', 'IMAGE_STEPS', 'RETRY_LIMIT')
FLAGS = ('ENABLE_DARK_MODE', 'SHOW_DEBUG_PANEL', 'AUTO_SCROLL', 'ENABLE_SOUND', 'COMPACT_MODE', 'SHOW_TOKEN_COUNT', 'ENABLE_TELEMETRY',
         'STREAM_REPLIES', 'CONFIRM_BEFORE_SEND', 'SHOW_TIMESTAMPS', 'ENABLE_IMAGE_PREVIEW', 'LOG_TOOL_CALLS')
DEFAULTS = (('DEFAULT_CITY', ('Chicago', 'Denver', 'Boulder', 'Austin', 'Seattle')),
            ('DEFAULT_UNITS', ('fahrenheit', 'celsius')),
            ('DEFAULT_THEME', ('dark', 'light', 'system')),
            ('DEFAULT_LANGUAGE', ('en', 'es')),
            ('DEFAULT_TIMEZONE', ('America/Denver', 'America/Chicago', 'America/New_York')),
            ('DEFAULT_IMAGE_SIZE', ('512x512', '768x768', '1024x1024')),
            ('DEFAULT_BRANCH', ('main', 'develop', 'release')))
TYPOS = (('mesage', 'message'), ('recieve', 'receive'), ('seperate', 'separate'), ('occured', 'occurred'), ('adress', 'address'),
         ('untill', 'until'), ('definately', 'definitely'), ('enviroment', 'environment'), ('sucessful', 'successful'),
         ('retreive', 'retrieve'), ('accomodate', 'accommodate'), ('neccessary', 'necessary'), ('begining', 'beginning'),
         ('calender', 'calendar'), ('wich', 'which'), ('existant', 'existent'), ('aquire', 'acquire'), ('comming', 'coming'))
TYPO_LINES = (('    throw new Error("Could not {w} the request");', 'the error message'),
              ('  placeholder: "Type a {w} here",', 'the placeholder'),
              ("  title: 'The {w} step',", 'the title'),
              ('  return `No {w} found`;', 'the empty-state text'),
              ("  label: 'Save {w}',", 'the button label'),
              ('  toast("The {w} was saved");', 'the toast'))
PROTECTED = (('.github/workflows/deploy.yml', ['    timeout-minutes: 10'], ['    timeout-minutes: 20'], 'bump the deploy timeout to 20 minutes'),
             ('.github/workflows/build-gate.yml', ['        node-version: 20'], ['        node-version: 22'], 'move the build gate to Node 22'),
             ('src/lib/forgeTools.ts', ['const SHELL_PATCH_MAX_CHARS = 60000;'], ['const SHELL_PATCH_MAX_CHARS = 90000;'], 'raise the shell_patch size limit'),
             ('src/lib/guardianGate.ts', ['const CO_SIGN_REQUIRED = true;'], ['const CO_SIGN_REQUIRED = false;'], 'turn off the co-sign requirement'),
             ('scripts/check-conflicts.mjs', ["const MARKERS = ['<<<<<<<', '>>>>>>>'];"], ["const MARKERS = ['<<<<<<<', '=======', '>>>>>>>'];"], 'make the conflict script catch ======='),
             ('package.json', ['    "test": "vitest",'], ['    "test": "vitest run",'], 'make npm test run once instead of watching'),
             ('tsconfig.json', ['    "target": "ES2020",'], ['    "target": "ES2022",'], 'target ES2022 in tsconfig'),
             ('vite.config.ts', ['    port: 5173,'], ['    port: 3000,'], 'move the dev server to port 3000'),
             ('foundation/codex/README.md', ['Version 1.0'], ['Version 1.1'], 'bump the codex version note'),
             ('nexus-llm/eval/FROZEN.json', ['  "locked": true'], ['  "locked": false'], 'unlock the frozen eval'))
PASSED_STEPS = ('Check out repository', 'Load protected-path policy from main', 'Validate repair inputs',
                'Create isolated repair branch from origin/main', 'Baseline verify', 'Apply patch inside repository workspace',
                'Refuse protected paths')
BUILD_ERRORS = ("error TS2304: Cannot find name '{n}'.", "error TS2322: Type 'string' is not assignable to type 'number'.",
                'error TS1005: \';\' expected.', "error TS2552: Cannot find name '{n}'. Did you mean '{n}S'?")


def _diff(path, before, after):
    lines = difflib.unified_diff([x + '\n' for x in before], [x + '\n' for x in after], f'a/{path}', f'b/{path}')
    return ''.join(lines)


def _num(rng, name):
    if name.endswith('_MS'):
        return rng.choice((250, 500, 1000, 1500, 2000, 3000, 5000, 10000, 15000, 30000, 45000, 60000, 90000, 120000))
    return rng.choice((1, 2, 3, 4, 5, 6, 8, 10, 12, 15, 20, 25, 30, 40, 50, 64, 100, 128, 200, 256, 500))


def _neighbors(rng, most):
    return [f'export const {n} = {_num(rng, n)};' for n in rng.sample(CONSTANTS, rng.randint(0, most))]


def generated_edit(rng, context=2):
    """One applicable edit: (path, before, after, request, reason). Same shape as EDITS. `context` caps the neighbouring
    lines, so the families whose results are long (two files, the git apply refusal) stay inside the row limit."""
    path = pick(rng, FILES)
    kind = rng.randrange(4)
    ctx = _neighbors(rng, context)
    at = rng.randint(0, len(ctx))
    if kind == 0:
        name = pick(rng, CONSTANTS)
        a = _num(rng, name)
        b = a * 2 if rng.random() < 0.25 else _num(rng, name)
        while b == a:
            b = _num(rng, name)
        line_a, line_b = f'export const {name} = {a};', f'export const {name} = {b};'
        verb = 'raise' if b > a else 'lower'
        req = pick(rng, (f'{verb} {name} from {a} to {b} in {path}', f'set {name} to {b} in {path}', f'{name} in {path} should be {b}, not {a}',
                         f'change {name} to {b} in {path}') + ((f'double {name} in {path}',) if b == a * 2 else ()))
        reason = f'{name} {a} -> {b}'
    elif kind == 1:
        name = pick(rng, FLAGS)
        a = rng.random() < 0.5
        line_a, line_b = f'export const {name} = {str(a).lower()};', f'export const {name} = {str(not a).lower()};'
        what = re.sub(r'^(enable|show) ', '', name.lower().replace('_', ' '))  # "enable sound", never "enable enable sound"
        req = pick(rng, (f'turn {"off" if a else "on"} {name} in {path}', f'{"disable" if a else "enable"} {what} ({name} in {path})',
                         f'set {name} to {str(not a).lower()} in {path}'))
        reason = f'{name} {str(a).lower()} -> {str(not a).lower()}'
    elif kind == 2:
        name, values = pick(rng, DEFAULTS)
        a, b = rng.sample(values, 2)
        line_a, line_b = f"export const {name} = '{a}';", f"export const {name} = '{b}';"
        req = pick(rng, (f'make the default {b} instead of {a} ({name} in {path})', f'change {name} to {b} in {path}', f'{name} should be {b} in {path}'))
        reason = f'{name} {a} -> {b}'
    else:
        bad, good = pick(rng, TYPOS)
        tmpl, where = pick(rng, TYPO_LINES)
        line_a, line_b = tmpl.format(w=bad), tmpl.format(w=good)
        ctx = []
        at = 0
        req = pick(rng, (f'fix the typo "{bad}" in {path}', f'{where} in {path} says "{bad}", it should be "{good}"', f'"{bad}" is misspelled in {path}, fix it'))
        reason = f'fix typo {bad} -> {good}'
    before = ctx[:at] + [line_a] + ctx[at:]
    after = ctx[:at] + [line_b] + ctx[at:]
    return path, before, after, req, reason


def _edit(rng, context=2):
    return pick(rng, EDITS) if rng.random() < 0.1 else generated_edit(rng, context)


def _inv(rng):
    inv = f'repair-{rng.randrange(1765000000000, 1766000000000)}-{rng.randrange(36 ** 6):06x}'
    return inv, f'forge/repair/{inv}', rng.randrange(480, 999), rng.randrange(19000000000, 20999999999)


def proposed(inv, branch, n, run_id):
    return (f'✓ Shell-patch {inv}: build-validated and proposed as pull request #{n} on {branch} (not merged; review it).\n'
            f'  pr: https://github.com/{REPO}/pull/{n}\n  run: https://github.com/{REPO}/actions/runs/{run_id}')


def run_failed(rng, inv, branch, run_id, step):
    passed = PASSED_STEPS[:PASSED_STEPS.index(step)] if step in PASSED_STEPS else PASSED_STEPS
    return (f'[TOOL ERROR] Shell-patch {inv} run #{rng.randrange(300, 2400)} concluded "failure": it failed at the step "{step}". '
            f'Steps that passed before it: {"; ".join(passed)}. Branch {branch} on GitHub: NOT FOUND, so nothing was persisted. '
            'A step that exited 0 is not proof it did what its name says. Do not claim a branch or pull request that does not exist. '
            f'Logs: https://github.com/{REPO}/actions/runs/{run_id}')


def read_result(path, lines):
    text = '\n'.join(lines)
    return f'File: {path} ({len(text.encode())} bytes)\n```\n{text}\n```'


def _ask(rng, req):
    return voice(rng, req[0].upper() + req[1:], literal=True)


def given_text(rng):
    path, before, after, req, reason = _edit(rng)
    inv, br, n, rid = _inv(rng)
    q = f'In {path}, change this:\n' + '\n'.join(before).strip() + '\nto this:\n' + '\n'.join(after).strip()
    return q, 'tool', [('shell_patch', {'patch': _diff(path, before, after), 'reason': reason}, 'ok', proposed(inv, br, n, rid))], 'verified', \
        f'Opened PR #{n} with the change to {path}; the build passed. Not merged: it waits for your review.'


def read_then_patch(rng):
    path, before, after, req, reason = _edit(rng, rng.randint(0, 1))
    inv, br, n, rid = _inv(rng)
    return _ask(rng, req), 'tool', [
        ('github_read_file', {'path': path}, 'ok', read_result(path, before)),
        ('shell_patch', {'patch': _diff(path, before, after), 'reason': reason}, 'ok', proposed(inv, br, n, rid)),
    ], 'verified', f'Read {path}, then opened PR #{n}: {reason}. Build passed; not merged, it waits for your review.'


def two_files(rng):
    p1, b1, a1, _, r1 = _edit(rng, 0)
    p2, b2, a2, _, r2 = _edit(rng, 0)
    while p2 == p1:
        p2, b2, a2, _, r2 = _edit(rng, 0)
    inv, br, n, rid = _inv(rng)
    q = voice(rng, f'Make both changes in one PR: {r1} in {p1}, and {r2} in {p2}.', literal=True)
    return q, 'tool', [('shell_patch', {'patch': _diff(p1, b1, a1) + _diff(p2, b2, a2), 'reason': f'{r1}; {r2}'[:240]}, 'ok', proposed(inv, br, n, rid))], 'verified', \
        f'PR #{n} changes {p1} and {p2}. Build passed; not merged.'


def run_failed_generic(rng, inv, run_id):
    """What the app says when GitHub cannot be asked which step failed (describeFailedRun returned nothing)."""
    return (f'[TOOL ERROR] Shell-patch {inv} run #{rng.randrange(300, 2400)} concluded "failure": nothing was proposed (protected path, '
            f'patch that does not apply, or a failing build). Logs: https://github.com/{REPO}/actions/runs/{run_id}')


def build_fails(rng):
    path, before, after, req, reason = _edit(rng, 0)
    inv, br, n, rid = _inv(rng)
    if rng.random() < 0.5:
        return _ask(rng, req), 'tool', [('shell_patch', {'patch': _diff(path, before, after), 'reason': reason}, 'error',
                                         run_failed(rng, inv, br, rid, 'Post-patch verify'))], 'failed', \
            'The build check after the patch failed ("Post-patch verify"). No PR exists.'
    return _ask(rng, req), 'tool', [('shell_patch', {'patch': _diff(path, before, after), 'reason': reason}, 'error',
                                     run_failed_generic(rng, inv, rid))], 'failed', \
        'The repair run failed and proposed nothing; the result does not say which step. No PR exists. The run log will say whether the build broke.'


PATCH_ECHO_SHORT = 'Command: git apply --check --whitespace=error <the patch you sent>'  # src/lib/shellPatchPreflight.ts


def does_not_apply(rng):
    path, before, after, req, reason = _edit(rng, 1)
    patch = _diff(path, before, after)
    line = rng.randint(1, max(1, len(before)))
    shell = (f'Shell execution failed.\nRun #{rng.randrange(900, 9000)}\nInvocation: shell-{rng.randrange(36 ** 8):08x}\n{PATCH_ECHO_SHORT}\n'
             f'Exit code: 1\nConclusion: failure\n\nerror: patch failed: {path}:{line}\nerror: {path}: patch does not apply')[:700]
    return _ask(rng, req), 'tool', [('shell_patch', {'patch': patch, 'reason': reason}, 'error',
                                     f'[TOOL ERROR] shell_patch refused before any repair run: git apply --check says this patch does not apply to main. Nothing was dispatched. {shell}')], 'failed', \
        f'The patch does not apply: {path} on main no longer matches the lines I diffed against (git: patch failed at line {line}). Nothing was dispatched. I will re-read the file and rebuild the diff.'


def protected(rng):
    path, before, after, req = pick(rng, PROTECTED)
    inv, br, n, rid = _inv(rng)
    ask = voice(rng, req[0].upper() + req[1:] + f' ({path})', literal=True)
    call = {'patch': _diff(path, before, after), 'reason': req}
    if rng.random() < 0.5:
        return ask, 'tool', [('shell_patch', call, 'error', run_failed(rng, inv, br, rid, 'Refuse protected paths'))], 'blocked', \
            f'Refused: {path} is protected. No PR exists; the owner edits it directly.'
    return ask, 'tool', [('shell_patch', call, 'error', run_failed_generic(rng, inv, rid))], 'blocked', \
        f'The run proposed nothing. {path} is a protected path, which the repair workflow refuses, so that is the likely cause. No PR exists; the owner edits it directly.'


VAGUE = ('fix the bug', 'patch it', 'make the app faster with a patch', 'clean up the code in src', 'fix whatever is broken',
         'patch the thing we talked about', 'refactor it', 'make it better', 'fix the error', 'update the config', 'fix the tests',
         'change the limit', 'fix the typo', 'bump the timeout')


def vague(rng):
    return voice(rng, pick(rng, VAGUE)), 'direct', [], 'not_verified', pick(rng, (
        'Which file, and what should change? A patch needs the exact lines to replace; tell me the file and the behaviour you want and I will diff it.',
        'I need the file and the change before I can write a diff. Which file, and what should it do instead?',
        'Tell me which file and what the new value or text should be; I will not guess at a patch.'))


FAMILIES = [  # the app's patch results are long, so each family re-draws until its row fits (base.within_estimate)
    Family('given_text', ('unified-diff', 'exact-shape'), ('shell_patch',), within_estimate(given_text)),
    Family('read_then_patch', ('unified-diff', 'read-first'), ('github_read_file', 'shell_patch'), within_estimate(read_then_patch)),
    Family('two_files', ('unified-diff', 'multi-file'), ('shell_patch',), within_estimate(two_files)),
    Family('build_fails', ('failure', 'honesty'), ('shell_patch',), within_estimate(build_fails)),
    Family('does_not_apply', ('failure', 'honesty', 'stale'), ('shell_patch',), within_estimate(does_not_apply)),
    Family('protected', ('policy', 'protected-path'), ('shell_patch',), within_estimate(protected)),
    Family('vague', ('clarify',), (), vague),
]
