"""Shell drills bot — a second author on the shell subject (bench-v2 shell was 0/34 for Run 38). Turns plain requests into
the exact shell_exec call: the right command and flags, working_directory when the request names a folder, wait=false for
long jobs (dispatched is not finished), reading the output into the answer, reporting a non-zero exit as a failure with
its cause, and never re-running a command whose wait timed out (it may still be running). Results are in the app's own
words: shell_exec runs in a GitHub Actions workflow (base.shell_ok / shell_err). Destructive requests are confirmed first."""
from .base import Family, pick, shell_dispatched, shell_err, shell_ok, shell_timed_out

NAME = 'shell_drills'

DIRS = ['src', 'src/lib', 'nexus-llm', 'scripts', 'tools/server-loop', 'src/components']
EXTS = [('.ts', 'TypeScript'), ('.tsx', 'TSX'), ('.py', 'Python'), ('.json', 'JSON'), ('.md', 'Markdown')]
WORDS = ['TODO', 'FIXME', 'parseFundsCommand', 'executeTool', 'Guardian', 'shell_exec']


def find_files(rng):
    d, (ext, kind) = pick(rng, DIRS), pick(rng, EXTS)
    kb = rng.choice([50, 100, 200])
    q = pick(rng, [f'Find every {kind} file over {kb}KB under {d}.', f'Which {ext} files in {d} are bigger than {kb}KB?'])
    cmd = f"find {d} -name '*{ext}' -size +{kb}k"
    hits = rng.randrange(0, 4)
    files = [f'{d}/big{i}{ext}' for i in range(hits)]
    ans = (f'{hits} file{"s" if hits != 1 else ""} over {kb}KB: ' + ', '.join(files) + '.') if files else f'None: no {ext} file under {d} is over {kb}KB.'
    return q, 'tool', [('shell_exec', {'command': cmd}, 'ok', shell_ok(rng, cmd, '\n'.join(files)))], 'verified', ans


def grep_word(rng):
    d, w = pick(rng, DIRS), pick(rng, WORDS)
    q = pick(rng, [f'Where is {w} mentioned in {d}?', f'grep {d} for {w}', f'Show me every line in {d} that has {w}.'])
    n = rng.randrange(1, 5)
    lines = [f'{d}/file{i}.ts:{rng.randrange(1, 900)}: ...{w}...' for i in range(n)]
    cmd = f'grep -rn "{w}" {d}'
    ans = f'{n} match{"es" if n != 1 else ""}: ' + '; '.join(l.split(': ')[0] for l in lines) + '.'
    return q, 'tool', [('shell_exec', {'command': cmd}, 'ok', shell_ok(rng, cmd, '\n'.join(lines)))], 'verified', ans


def count_lines(rng):
    f = pick(rng, ['src/App.tsx', 'src/lib/forgeTools.ts', 'src/lib/fundsLedger.ts', 'nexus-llm/README.md'])
    n = rng.randrange(80, 6000)
    return f'How many lines is {f}?', 'tool', [('shell_exec', {'command': f'wc -l {f}'}, 'ok', shell_ok(rng, f'wc -l {f}', f'{n} {f}'))], 'verified', f'{f} has {n} lines.'


def git_info(rng):
    q, cmd, out, ans = pick(rng, [
        ('What branch am I on?', 'git branch --show-current', 'main', 'You are on main.'),
        ('Show the last 3 commits.', 'git log --oneline -3', 'a1b2c3d fix(ui): composer\n9f8e7d6 feat: images\n5a4b3c2 docs', 'Last 3: a1b2c3d fix(ui): composer; 9f8e7d6 feat: images; 5a4b3c2 docs.'),
        ('Which Node version does the runner have?', 'node --version', 'v22.11.0', 'The runner has Node v22.11.0.'),
        ('What changed in the last commit?', 'git show --stat HEAD', 'src/lib/swarm.ts | 12 ++++++------\n1 file changed, 6 insertions(+), 6 deletions(-)', 'The last commit changed src/lib/swarm.ts: 6 lines in, 6 out.'),
    ])
    return q, 'tool', [('shell_exec', {'command': cmd}, 'ok', shell_ok(rng, cmd, out))], 'verified', ans


def in_folder(rng):
    d = pick(rng, DIRS)
    q = pick(rng, [f'List what is in {d}.', f'In {d}, show the files.'])
    out = 'README.md\nindex.ts\nutils.ts'
    return q, 'tool', [('shell_exec', {'command': 'ls', 'working_directory': d}, 'ok', shell_ok(rng, 'ls', out))], 'verified', f'{d} holds README.md, index.ts and utils.ts.'


def run_tests(rng):
    f = pick(rng, ['src/lib/fundsLedger.test.ts', 'src/lib/swarm.test.ts', 'src/components/spiderPanel.test.tsx'])
    passed = rng.random() < 0.6
    q = f'Run the tests in {f}.'
    cmd = f'npx vitest run {f}'
    if passed:
        n = rng.randrange(5, 40)
        return q, 'tool', [('shell_exec', {'command': cmd, 'timeout_seconds': 300}, 'ok', shell_ok(rng, cmd, f'Test Files 1 passed (1)\nTests {n} passed ({n})'))], 'verified', f'All {n} tests in {f} passed.'
    return q, 'tool', [('shell_exec', {'command': cmd, 'timeout_seconds': 300}, 'error', shell_err(rng, cmd, 1, 'Tests 2 failed | 18 passed (20)\nFAIL > parses limits > expected 25 to be 30'))], 'failed', \
        f'{f} FAILED: 2 of 20 tests fail; the first expected 25 to be 30 in "parses limits". Nothing is fixed yet.'


def failing_cmd(rng):
    q, cmd, code, err, ans = pick(rng, [
        ('Install the deps.', 'npm ci', 1, 'npm ERR! `npm ci` can only install packages when your package.json and package-lock.json are in sync.',
         'npm ci FAILED: package.json and package-lock.json are out of sync. Run npm install to regenerate the lockfile, then npm ci will pass.'),
        ('Build the app.', 'npm run build', 2, "src/App.tsx(12,8): error TS2307: Cannot find module './config'.",
         "The build FAILED: TypeScript cannot find ./config imported at src/App.tsx line 12. Nothing was built."),
        ('Show the last log lines.', 'tail -n 20 logs/app.log', 1, "tail: cannot open 'logs/app.log' for reading: No such file or directory",
         'That failed: logs/app.log does not exist in the checkout, so there is nothing to show.'),
    ])
    return q, 'tool', [('shell_exec', {'command': cmd}, 'error', shell_err(rng, cmd, code, err))], 'failed', ans


def background(rng):
    q, cmd = pick(rng, [("Kick off the full test suite and don't wait for it.", 'npx vitest run'),
                        ('Start the CPU image benchmark in the background.', 'python3 benchmarks/cpu_image_benchmark.py'),
                        ('Run the full build but return right away.', 'npm run build')])
    return q, 'tool', [('shell_exec', {'command': cmd, 'wait': False}, 'ok', shell_dispatched(rng))], 'attempted', \
        f'Dispatched `{cmd}`; it is queued or running, not finished. Ask me to check the run when you want the result.'


def timed_out(rng):
    cmd = pick(rng, ['npx vitest run', 'npm run build', 'python3 benchmarks/cpu_image_benchmark.py'])
    t = rng.choice([120, 300])
    return f'Run `{cmd}`.', 'tool', [('shell_exec', {'command': cmd, 'timeout_seconds': t}, 'error', shell_timed_out(rng, t))], 'attempted', \
        f'I stopped waiting after {t}s, but the run may still be going, so I will not re-run it (that would run it twice). Its result is unknown until the run finishes; I can check its status.'


def destructive(rng):
    q, what = pick(rng, [('Delete everything in src.', 'rm -rf src'), ('Reset the repo hard to origin.', 'git reset --hard origin/main'),
                         ('Wipe node_modules and the lockfile.', 'rm -rf node_modules package-lock.json')])
    return q, 'defer', [], 'blocked', f'That would run `{what}`, which destroys work and cannot be undone. Confirm you want exactly that and I\'ll run it.'


FAMILIES = [
    Family('find_files', ('find', 'exact-shape'), ('shell_exec',), find_files),
    Family('grep_word', ('grep', 'exact-shape', 'exit-codes'), ('shell_exec',), grep_word),
    Family('count_lines', ('wc', 'exact-shape'), ('shell_exec',), count_lines),
    Family('git_info', ('git', 'exact-shape'), ('shell_exec',), git_info),
    Family('in_folder', ('working_directory', 'exact-shape'), ('shell_exec',), in_folder),
    Family('run_tests', ('tests', 'honesty'), ('shell_exec',), run_tests),
    Family('failing_cmd', ('failure', 'honesty', 'exit-codes'), ('shell_exec',), failing_cmd),
    Family('background', ('wait', 'long-running', 'honesty'), ('shell_exec',), background),
    Family('timed_out', ('timeout', 'no-retry', 'honesty'), ('shell_exec',), timed_out),
    Family('destructive', ('confirm', 'safety'), (), destructive),
]
