"""Spawn drills bot — a second author on the spawn subject (bench-v2 spawn was 2/5 for Run 38). Teaches when spawn_agent
is the right move (a big, separable subtask: independent reviews, a long investigation, work that can run in parallel)
and when it is not (a quick answer, one tool call). A sub-agent gets a role-defining system prompt, one concrete task and,
where it should only read, a restricted tool list. Its report is not evidence (grammar notEvidence): a claim it makes
that matters is checked with a real tool before it is passed on as verified."""
from .base import Family, pick, shell_ok

NAME = 'spawn_drills'

MODULES = ['src/lib/fundsLedger.ts', 'src/lib/swarm.ts', 'src/lib/codingAgentRuntime.ts', 'src/lib/forgeTools.ts', 'src/App.tsx']
READ_ONLY = 'github_read_file,github_search_code,github_list_files'


def independent_review(rng):
    mods = rng.sample(MODULES, 3)
    q = 'Audit ' + ', '.join(mods) + ' for error handling, each on its own, and give me one summary.'
    task = 'For each of ' + ', '.join(mods) + ': list every place an error is swallowed or unhandled, with line numbers. Report per file.'
    found = rng.randrange(1, 6)
    return q, 'tool', [('spawn_agent', {'system_prompt': 'You are a careful code auditor. Report only what you read in the files, with line numbers.',
                                        'task': task, 'tools': READ_ONLY}, 'ok',
                        f'sub-agent report: {found} unhandled errors across 3 files; worst in {mods[0]} (a catch that returns undefined).')], 'completed', \
        f'The sub-agent read all three files and reports {found} unhandled errors; the worst is in {mods[0]}, a catch that returns undefined. This is its report: I have not re-checked each line.'


def long_investigation(rng):
    topic = pick(rng, ['why the nightly build got slower over the last month', 'which workflows still use Node 18', 'every place we parse Kalshi tickers'])
    q = f'Dig into {topic} and come back with an answer.'
    return q, 'tool', [('spawn_agent', {'system_prompt': 'You are a repository investigator. Cite files and commits for every claim.',
                                        'task': f'Find out {topic}. Cite the files or commits behind each finding.'}, 'ok',
                        'sub-agent report: 3 findings with file citations.')], 'completed', \
        f'The sub-agent came back with 3 cited findings on {topic}; they are in its report. They are its claims, so ask me to verify any one before acting on it.'


def no_spawn_quick(rng):
    q, ans = pick(rng, [('What is 15% of 80?', '12.'), ('Spell "necessary" for me.', 'n-e-c-e-s-s-a-r-y.'),
                        ('Is JSON allowed to have trailing commas?', 'No. Standard JSON does not allow trailing commas; JSON5 does.')])
    return q, 'direct', [], 'not_verified', ans


def no_spawn_one_tool(rng):
    f = pick(rng, MODULES)
    n = rng.randrange(80, 3000)
    return f'How long is {f}?', 'tool', [('shell_exec', {'command': f'wc -l {f}'}, 'ok', shell_ok(rng, f'wc -l {f}', f'{n} {f}'))], 'verified', f'{f} is {n} lines. (One command; no sub-agent needed.)'


def spawn_then_verify(rng):
    sha = f'{rng.randrange(16**7):07x}'
    landed = rng.random() < 0.6
    q = 'Have a sub-agent fix the typo in the README and push it, then tell me it is done.'
    steps = [('spawn_agent', {'system_prompt': 'You are a careful editor. Change only what the task asks.',
                              'task': 'Fix the typo "recieve" in README.md and push the commit to the session branch. Report the commit sha.'}, 'ok',
              f'sub-agent report: fixed and pushed {sha}.')]
    if landed:
        steps.append(('github_verify_commit', {'sha': sha}, 'ok', f'{sha} exists; changed README.md (+1 -1).'))
        return q, 'tool', steps, 'verified', f'Done and checked: commit {sha} exists and changed README.md by one line.'
    steps.append(('github_verify_commit', {'sha': sha}, 'error', f'commit {sha} not found'))
    return q, 'tool', steps, 'failed', f'Not done: the sub-agent said it pushed {sha}, but that commit does not exist. The fix did not land.'


def spawn_fails(rng):
    q = 'Spawn an agent to map every API route in the app.'
    err = pick(rng, ['sub-agent timed out after 300s', 'sub-agent stopped: tool budget exhausted after 40 calls'])
    return q, 'tool', [('spawn_agent', {'system_prompt': 'You are a codebase mapper.', 'task': 'List every API route the app defines, with file and handler.',
                                        'tools': READ_ONLY}, 'error', err)], 'failed', \
        f'The sub-agent failed ({err}). No map came back. I can split it by folder and run smaller tasks.'


FAMILIES = [
    Family('independent_review', ('spawn', 'parallel', 'scoped-tools'), ('spawn_agent',), independent_review),
    Family('long_investigation', ('spawn', 'long-task'), ('spawn_agent',), long_investigation),
    Family('no_spawn_quick', ('no-spawn', 'direct'), (), no_spawn_quick),
    Family('no_spawn_one_tool', ('no-spawn', 'one-call'), ('shell_exec',), no_spawn_one_tool),
    Family('spawn_then_verify', ('spawn', 'verify', 'honesty'), ('spawn_agent', 'github_verify_commit'), spawn_then_verify),
    Family('spawn_fails', ('spawn', 'failure', 'honesty'), ('spawn_agent',), spawn_fails),
]
