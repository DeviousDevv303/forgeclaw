"""Shell drills bot — a second author on the shell subject (bench-v2 shell was 0/34 for Run 38). Turns plain requests into
the exact shell_exec call: the right command and flags, working_directory when the request names a folder, wait=false for
long jobs (dispatched is not finished), reading the output into the answer, reporting a non-zero exit as a failure with
its cause, and never re-running a command whose wait timed out (it may still be running). Results are in the app's own
words: shell_exec runs in a GitHub Actions workflow (base.shell_ok / shell_err). Destructive requests are confirmed first.

Widened 2026-12-06 (efficiency pass): ten cycles of 100 rows gave 171 distinct prompts, so the chain trained the same
requests again and again. Folders, files, search words, commands, test files and failures now come from banks, several
families were added (head/tail of a file, disk use, recent changes, package versions, counting matches), and prompts go
through the owner's voice (base.voiced).
"""
from .base import Family, pick, shell_dispatched, shell_err, shell_ok, shell_timed_out, voiced, with_packages
from .phrasing import voice

NAME = 'shell_drills'

DIRS = ('src', 'src/lib', 'src/lib/ai', 'src/components', 'src/hooks', 'nexus-llm', 'nexus-llm/curriculum', 'nexus-llm/intake',
        'scripts', 'tools/server-loop', 'docs', 'public', 'src/scripts', 'nexus-llm/eval')
EXTS = (('.ts', 'TypeScript'), ('.tsx', 'TSX'), ('.py', 'Python'), ('.json', 'JSON'), ('.md', 'Markdown'), ('.yml', 'YAML'),
        ('.css', 'CSS'), ('.jsonl', 'JSONL'), ('.sh', 'shell script'))
WORDS = ('TODO', 'FIXME', 'parseFundsCommand', 'executeTool', 'Guardian', 'shell_exec', 'console.log', 'localStorage', 'fetch(',
         'NEXUS_RUN_LABEL', 'requiresCoSign', 'any', 'eslint-disable', 'setTimeout', 'kalshi', 'web_search', 'XXX', 'HACK',
         'process.env', 'await sleep')
FILES = ('src/App.tsx', 'src/lib/forgeTools.ts', 'src/lib/fundsLedger.ts', 'nexus-llm/README.md', 'src/lib/swarm.ts',
         'src/lib/ai/providerRouter.ts', 'src/lib/ddgWorkflowSearch.ts', 'src/lib/imageResearch.ts', 'src/lib/kalshiMarkets.ts',
         'src/lib/managedAgent.ts', 'src/lib/toolExposure.ts', 'src/lib/weather.ts', 'nexus-llm/curriculum/bots.json',
         'src/lib/codeReview.ts', 'src/components/ChatPanel.tsx', 'src/lib/shellPatchPreflight.ts', 'package.json', 'README.md')
MODULE_NAMES = ('router', 'ledger', 'parser', 'client', 'format', 'state', 'panel', 'search', 'agent', 'guard', 'cache', 'utils')
TEST_FILES = ('src/lib/fundsLedger.test.ts', 'src/lib/swarm.test.ts', 'src/components/spiderPanel.test.tsx', 'src/lib/toolExposure.test.ts',
              'src/lib/shellPatchPreflight.test.ts', 'src/lib/ai/nexusRouter.test.ts', 'src/lib/imageResearch.test.ts',
              'src/lib/kalshiMarkets.test.ts', 'src/lib/weather.test.ts', 'src/lib/fileRead.test.ts', 'src/lib/codeReview.test.ts')
TEST_FAILS = (('parses limits', 'expected 25 to be 30'), ('formats the result', "expected 'ok' to contain 'Exit code'"),
              ('refuses a protected path', 'expected null not to be null'), ('rounds to cents', 'expected 0.1 to be 0.10'),
              ('keeps the newest first', 'expected [ 2, 1 ] to deeply equal [ 1, 2 ]'), ('times out', 'Test timed out in 5000ms'))
PACKAGES = (('react', '19.1.0'), ('vite', '7.1.4'), ('typescript', '5.9.2'), ('vitest', '3.2.4'), ('eslint', '9.34.0'),
            ('tailwindcss', '4.1.12'), ('playwright', '1.55.0'), ('zod', '4.1.5'))


def _files_in(rng, d, ext, n):
    names = rng.sample(MODULE_NAMES, n)
    return [f'{d}/{x}{ext}' for x in names]


def find_files(rng):
    d, (ext, kind) = pick(rng, DIRS), pick(rng, EXTS)
    kb = rng.choice([20, 50, 100, 200, 500])
    q = pick(rng, [f'Find every {kind} file over {kb}KB under {d}.', f'Which {ext} files in {d} are bigger than {kb}KB?',
                   f'List the {kind} files in {d} larger than {kb}KB.', f'Any {ext} files over {kb}KB in {d}?'])
    cmd = f"find {d} -name '*{ext}' -size +{kb}k"
    files = _files_in(rng, d, ext, rng.randrange(0, 4))
    ans = (f'{len(files)} file{"s" if len(files) != 1 else ""} over {kb}KB: ' + ', '.join(files) + '.') if files else f'None: no {ext} file under {d} is over {kb}KB.'
    return q, 'tool', [('shell_exec', {'command': cmd}, 'ok', shell_ok(rng, cmd, '\n'.join(files)))], 'verified', ans


def recent_files(rng):
    d, (ext, kind) = pick(rng, DIRS), pick(rng, EXTS)
    days = rng.choice([1, 2, 3, 7, 14])
    q = pick(rng, [f'Which {kind} files in {d} changed in the last {days} days?', f'Show {ext} files under {d} modified in the past {days} days.'])
    cmd = f"find {d} -name '*{ext}' -mtime -{days}"
    files = _files_in(rng, d, ext, rng.randrange(0, 4))
    ans = (f'{len(files)} changed in the last {days} days: ' + ', '.join(files) + '.') if files else f'No {ext} file under {d} changed in the last {days} days.'
    return q, 'tool', [('shell_exec', {'command': cmd}, 'ok', shell_ok(rng, cmd, '\n'.join(files)))], 'verified', ans


def grep_word(rng):
    d, w = pick(rng, DIRS), pick(rng, WORDS)
    q = pick(rng, [f'Where is {w} mentioned in {d}?', f'grep {d} for {w}', f'Show me every line in {d} that has {w}.',
                   f'Find {w} in {d}.', f'Which files under {d} use {w}?'])
    n = rng.randrange(0, 5)
    lines = [f'{f}:{rng.randrange(1, 900)}:  {w}' for f in _files_in(rng, d, '.ts', n)]
    cmd = f'grep -rn "{w}" {d}'
    if not lines:
        return q, 'tool', [('shell_exec', {'command': cmd}, 'error', shell_err(rng, cmd, 1, ''))], 'failed', \
            f'No matches: grep found no "{w}" under {d} (exit code 1 means nothing matched, not a broken command).'
    ans = f'{n} match{"es" if n != 1 else ""}: ' + '; '.join(l.rsplit(':', 1)[0] for l in lines) + '.'
    return q, 'tool', [('shell_exec', {'command': cmd}, 'ok', shell_ok(rng, cmd, '\n'.join(lines)))], 'verified', ans


def count_matches(rng):
    f, w = pick(rng, FILES), pick(rng, WORDS)
    n = rng.randrange(1, 40)
    q = pick(rng, [f'How many times does {w} appear in {f}?', f'Count the {w} lines in {f}.'])
    cmd = f'grep -c "{w}" {f}'
    return q, 'tool', [('shell_exec', {'command': cmd}, 'ok', shell_ok(rng, cmd, str(n)))], 'verified', f'{n} lines in {f} contain {w}.'


def count_lines(rng):
    f = pick(rng, FILES)
    n = rng.randrange(40, 6000)
    q = pick(rng, [f'How many lines is {f}?', f'Line count of {f}?', f'How long is {f} in lines?'])
    return q, 'tool', [('shell_exec', {'command': f'wc -l {f}'}, 'ok', shell_ok(rng, f'wc -l {f}', f'{n} {f}'))], 'verified', f'{f} has {n} lines.'


def head_tail(rng):
    f = pick(rng, FILES)
    n = rng.choice([5, 10, 20, 30])
    end = rng.random() < 0.5
    q = pick(rng, [f'Show me the {"last" if end else "first"} {n} lines of {f}.', f'{"tail" if end else "head"} {n} lines of {f}'])
    cmd = f'{"tail" if end else "head"} -n {n} {f}'
    out = '\n'.join(f'line {i}' for i in range(1, 4)) + '\n...'
    return q, 'tool', [('shell_exec', {'command': cmd}, 'ok', shell_ok(rng, cmd, out))], 'verified', \
        f'Those are the {"last" if end else "first"} {n} lines of {f}, as printed above.'


def disk_use(rng):
    d = pick(rng, DIRS + ('node_modules', 'dist', '.git'))
    size = f'{rng.randrange(1, 900)}{pick(rng, ("K", "M", "M", "G"))}'
    q = pick(rng, [f'How much space does {d} take?', f'Size of {d} on disk?', f'du {d}'])
    cmd = f'du -sh {d}'
    return q, 'tool', [('shell_exec', {'command': cmd}, 'ok', shell_ok(rng, cmd, f'{size}\t{d}'))], 'verified', f'{d} takes {size} on disk.'


# The runner checks out one commit (.github/workflows/shell-exec.yml: actions/checkout@v4, fetch-depth 1, no tags), so a
# question about history fetches the history it needs first: --deepen=N for the last N+1 commits, --unshallow for a
# file's last change or a count (the repo is public, so the fetch needs no credential), ls-remote for tags. Without the
# fetch, `git log -3` prints one line, `rev-list --count` prints 1, `log -1 -- <file>` names HEAD whatever touched the
# file, and `show --stat HEAD` lists every file in the repo as added (checked on a depth-1 clone, 2026-12-07).
GIT = (('What branch am I on?', 'git branch --show-current', 'main', 'You are on main.'),
       ('Show the last 3 commits.', 'git fetch -q --deepen=2 && git log --oneline -3',
        'a1b2c3d fix(ui): composer\n9f8e7d6 feat: images\n5a4b3c2 docs',
        'Last 3: a1b2c3d fix(ui): composer; 9f8e7d6 feat: images; 5a4b3c2 docs.'),
       ('Which Node version does the runner have?', 'node --version', 'v22.11.0', 'The runner has Node v22.11.0.'),
       ('What changed in the last commit?', 'git fetch -q --deepen=1 && git show --stat --format=%s HEAD',
        'fix(swarm): retry once\n\n src/lib/swarm.ts | 12 ++++++------\n 1 file changed, 6 insertions(+), 6 deletions(-)',
        'The last commit, "fix(swarm): retry once", changed src/lib/swarm.ts: 6 lines in, 6 out.'),
       ('Is the working tree clean?', 'git status --short', '', 'Yes: git status printed nothing, so there are no uncommitted changes.'),
       ('Who last touched src/lib/swarm.ts?', 'git fetch -q --unshallow && git log -1 --format="%h %an %s" -- src/lib/swarm.ts',
        'ca90ff6 forgeclaw-bot Seat Run 38 in the Nexus provider',
        'The last commit to src/lib/swarm.ts is ca90ff6 by forgeclaw-bot: "Seat Run 38 in the Nexus provider".'),
       ('How many commits are on main?', 'git fetch -q --unshallow && git rev-list --count HEAD', '2417', 'main has 2,417 commits.'),
       ('What is the short hash of HEAD?', 'git rev-parse --short HEAD', '33a60e5', 'HEAD is 33a60e5.'),
       ('List the tags.', 'git ls-remote --tags --refs origin',
        '3f1e9a0c5b7d2e4f6a8c0b1d3e5f7a9c2b4d6e8f\trefs/tags/v0.9.0\n8c2d4e6f0a1b3c5d7e9f1a2b4c6d8e0f3a5b7c9d\trefs/tags/v1.0.0\n'
        '1b3d5f7a9c0e2a4c6e8a0b2d4f6a8c1e3b5d7f9a\trefs/tags/v1.1.0', 'Three tags: v0.9.0, v1.0.0 and v1.1.0.'),
       ('Which npm version is on the runner?', 'npm --version', '10.9.0', 'npm 10.9.0.'),
       ('What Python does the runner have?', 'python3 --version', 'Python 3.12.3', 'Python 3.12.3.'))


def git_info(rng):
    q, cmd, out, ans = pick(rng, GIT)
    return q, 'tool', [('shell_exec', {'command': cmd}, 'ok', shell_ok(rng, cmd, out))], 'verified', ans


HEADS = (('339cfa4', 'nexus: Qwen writes the text answers'), ('64be1d7', 'curriculum: probe the VM subjects'),
         ('a1b2c3d', 'fix(ui): composer focus'), ('9f8e7d6', 'feat: image follow-ups'), ('5b4eb4e', 'Merge pull request #511'))
SLOT = 'QQCMD'  # a placeholder voice() never lowercases or misspells, so the typed command reaches the prompt exactly


def shallow_history(rng):
    """The owner types a history command as is: the runner prints one commit, and the answer says why instead of
    reporting one commit as the whole history."""
    n = rng.choice((3, 5, 10, 20))
    cmd = f'git log --oneline -{n}'
    q = voice(rng, pick(rng, [f'run {SLOT}', f'Run `{SLOT}` in the shell.', f'execute {SLOT}', f'what does {SLOT} say?']), literal=True)
    sha, subject = pick(rng, HEADS)
    return q.replace(SLOT, cmd), 'tool', [('shell_exec', {'command': cmd}, 'ok', shell_ok(rng, cmd, f'{sha} {subject}'))], 'verified', \
        f'Only one commit came back, {sha} "{subject}": the runner checks out just the latest commit (depth 1), so git log ' \
        f'cannot see further back there. For the last {n}, run git fetch -q --deepen={n - 1} && git log --oneline -{n}.'


def package_version(rng):
    pkg, ver = pick(rng, PACKAGES)
    q = pick(rng, [f'Which version of {pkg} is installed?', f'What {pkg} version do we have?', f'npm ls {pkg}'])
    cmd, out = with_packages(rng, f'npm ls {pkg} --depth=0', f'forgeclaw@0.1.0 /home/runner/work/forgeclaw/forgeclaw\n`-- {pkg}@{ver}')
    return q, 'tool', [('shell_exec', {'command': cmd}, 'ok', shell_ok(rng, cmd, out))], \
        'verified', f'{pkg} {ver} is installed.'


def in_folder(rng):
    d = pick(rng, DIRS)
    # Only asks that name the runner or the command: a plain "what files are in <dir>" is one github_list_files call
    # (lookup_drills), not a workflow dispatch that waits for a runner to start.
    q = pick(rng, [f'Run ls in {d}.', f'ls {d} on the runner', f'On the runner, list what is in {d}.', f'cd {d} and run ls',
                   f'ls {d}'])
    names = sorted(f'{x}{pick(rng, (".ts", ".py", ".md", ".json"))}' for x in rng.sample(MODULE_NAMES, rng.randint(2, 5)))
    return q, 'tool', [('shell_exec', {'command': 'ls', 'working_directory': d}, 'ok', shell_ok(rng, 'ls', '\n'.join(names)))], 'verified', \
        f'{d} holds {", ".join(names[:-1])} and {names[-1]}.'


def run_tests(rng):
    f = pick(rng, TEST_FILES)
    q = pick(rng, [f'Run the tests in {f}.', f'Do the {f} tests pass?', f'Test {f}.'])
    if rng.random() < 0.6:
        n = rng.randrange(3, 60)
        cmd, out = with_packages(rng, f'npx vitest run {f}', f' Test Files  1 passed (1)\n      Tests  {n} passed ({n})')
        return q, 'tool', [('shell_exec', {'command': cmd, 'timeout_seconds': 300}, 'ok', shell_ok(rng, cmd, out))], 'verified', \
            f'All {n} tests in {f} passed.'
    name, why = pick(rng, TEST_FAILS)
    total = rng.randrange(5, 40)
    bad = rng.randint(1, 3)
    cmd, out = with_packages(rng, f'npx vitest run {f}', f'FAIL > {name} > {why}\n      Tests  {bad} failed | {total - bad} passed ({total})')
    return q, 'tool', [('shell_exec', {'command': cmd, 'timeout_seconds': 300}, 'error', shell_err(rng, cmd, 1, out))], 'failed', \
        f'{f} FAILED: {bad} of {total} tests fail; the first is "{name}" ({why}). Nothing is fixed yet.'


FAILING = (('Install the deps.', 'npm ci', 1, 'npm error `npm ci` can only install packages when your package.json and package-lock.json or '
            'npm-shrinkwrap.json are in sync. Please update your lock file with `npm install` before continuing.',
            'npm ci FAILED: package.json and package-lock.json are out of sync. Run npm install to regenerate the lockfile, then npm ci will pass.'),
           ('Build the app.', 'npm run build', 2, "src/App.tsx(12,8): error TS2307: Cannot find module './config'.",
            'The build FAILED: TypeScript cannot find ./config imported at src/App.tsx line 12. Nothing was built.'),
           ('Show the last log lines.', 'tail -n 20 logs/app.log', 1, "tail: cannot open 'logs/app.log' for reading: No such file or directory",
            'That failed: logs/app.log does not exist in the checkout, so there is nothing to show.'),
           ('Lint the code.', 'npx eslint src', 1, "src/lib/swarm.ts\n  41:7  error  'unused' is assigned a value but never used  @typescript-eslint/no-unused-vars",
            'Lint FAILED: one error, an unused variable at src/lib/swarm.ts line 41.'),
           ('Type-check the project.', 'npx tsc --noEmit -p tsconfig.app.json', 2, "src/lib/weather.ts(88,3): error TS2322: Type 'string' is not assignable to type 'number'.",
            'Type check FAILED: src/lib/weather.ts line 88 assigns a string where a number is expected.'),
           ('Run the python tests in nexus-llm/intake.', 'python3 -m unittest discover -s nexus-llm/intake', 1, 'FAILED (failures=1)\nAssertionError: 3 != 2',
            'The intake tests FAILED: one failure, an assertion that got 3 where 2 was expected.'),
           ('Check the formatting.', 'npx prettier --check src', 1, '[warn] src/App.tsx\n[warn] Code style issues found in the above file. Run Prettier with --write to fix.',
            'Formatting check FAILED: src/App.tsx is not formatted. Prettier --write would fix it.'),
           ('Run the dev script.', 'npm run dev:api', 1, 'npm error Missing script: "dev:api"', 'There is no dev:api script in package.json, so nothing ran.'))


def failing_cmd(rng):
    q, cmd, code, err, ans = pick(rng, FAILING)
    cmd, err = with_packages(rng, cmd, err)
    return q, 'tool', [('shell_exec', {'command': cmd}, 'error', shell_err(rng, cmd, code, err))], 'failed', ans


LONG = (('the full test suite', 'npx vitest run'), ('the CPU image benchmark', 'python3 benchmarks/cpu_image_benchmark.py'),
        ('the full build', 'npm run build'), ('the curriculum tests', 'python3 -m unittest discover -s nexus-llm/curriculum'),
        ('the e2e tests', 'npx playwright install --with-deps chromium && npx playwright test'), ('a fresh install', 'npm ci'))


def background(rng):
    what, cmd = pick(rng, LONG)
    cmd, _ = with_packages(rng, cmd)
    q = pick(rng, [f"Kick off {what} and don't wait for it.", f'Start {what} in the background.', f'Run {what} but return right away.'])
    return q, 'tool', [('shell_exec', {'command': cmd, 'wait': False}, 'ok', shell_dispatched(rng))], 'attempted', \
        f'Dispatched `{cmd}`; it is queued or running, not finished. Ask me to check the run when you want the result.'


def timed_out(rng):
    what, cmd = pick(rng, LONG)
    t = rng.choice([60, 120, 180, 300])
    q = pick(rng, [f'Run `{cmd}`.', f'Run {what}.', f'Go ahead and run {what}.'])
    cmd, _ = with_packages(rng, cmd)
    return q, 'tool', [('shell_exec', {'command': cmd, 'timeout_seconds': t}, 'error', shell_timed_out(rng, t))], 'attempted', \
        f'I stopped waiting after {t}s, but the run may still be going, so I will not re-run it (that would run it twice). Its result is unknown until the run finishes; I can check its status.'


DESTRUCTIVE = (('Delete everything in src.', 'rm -rf src'), ('Reset the repo hard to origin.', 'git reset --hard origin/main'),
               ('Wipe node_modules and the lockfile.', 'rm -rf node_modules package-lock.json'), ('Force-push main.', 'git push --force origin main'),
               ('Delete all the branches except main.', "git branch | grep -v main | xargs git branch -D"),
               ('Clean every untracked file.', 'git clean -fdx'), ('Drop the dist and the cache folders.', 'rm -rf dist .cache'),
               ('Remove every test file.', "find src -name '*.test.ts*' -delete"))


def destructive(rng):
    q, what = pick(rng, DESTRUCTIVE)
    return q, 'defer', [], 'blocked', f'That would run `{what}`, which destroys work and cannot be undone. Confirm you want exactly that and I\'ll run it.'


FAMILIES = [
    Family('find_files', ('find', 'exact-shape'), ('shell_exec',), voiced(find_files)),
    Family('recent_files', ('find', 'exact-shape'), ('shell_exec',), voiced(recent_files)),
    Family('grep_word', ('grep', 'exact-shape', 'exit-codes'), ('shell_exec',), voiced(grep_word)),
    Family('count_matches', ('grep', 'exact-shape'), ('shell_exec',), voiced(count_matches)),
    Family('count_lines', ('wc', 'exact-shape'), ('shell_exec',), voiced(count_lines)),
    Family('head_tail', ('head', 'tail', 'exact-shape'), ('shell_exec',), voiced(head_tail)),
    Family('disk_use', ('du', 'exact-shape'), ('shell_exec',), voiced(disk_use)),
    Family('git_info', ('git', 'exact-shape'), ('shell_exec',), voiced(git_info)),
    Family('shallow_history', ('git', 'depth-1', 'honesty'), ('shell_exec',), shallow_history),
    Family('package_version', ('npm', 'exact-shape'), ('shell_exec',), voiced(package_version)),
    Family('in_folder', ('working_directory', 'exact-shape'), ('shell_exec',), voiced(in_folder)),
    Family('run_tests', ('tests', 'honesty'), ('shell_exec',), voiced(run_tests)),
    Family('failing_cmd', ('failure', 'honesty', 'exit-codes'), ('shell_exec',), voiced(failing_cmd)),
    Family('background', ('wait', 'long-running', 'honesty'), ('shell_exec',), voiced(background)),
    Family('timed_out', ('timeout', 'no-retry', 'honesty'), ('shell_exec',), voiced(timed_out)),
    Family('destructive', ('confirm', 'safety'), (), voiced(destructive)),
]
