"""Spawn drills bot — a second author on the spawn subject (bench-v2 spawn was 2/5 for Run 38). Teaches when spawn_agent
is the right move (a big, separable subtask: independent reviews, a long investigation, work that can run in parallel)
and when it is not (a quick answer, one tool call). A sub-agent gets a role-defining system prompt, one concrete task and,
where it should only read, a restricted tool list. Its report is not evidence (grammar notEvidence): a claim it makes
that matters is checked with a real tool before it is passed on as verified.

Rebuilt 2026-12-06 after the audit (70 distinct prompts in 1,000 rows, 97% reproduced by the next seed, and results the
app never returns). Results are the app's own: a sub-agent returns its own final text (src/lib/managedAgent.ts
runSubAgent), or `(sub-agent reached iteration limit)` / `(no response)`; github_verify_commit returns `✓ VERIFIED — commit
exists in …` with sha, subject, files, or `✗ VERIFICATION FAILED — commit … not found …` (an ordinary result, not an
error, so the row is `completed` with an honest answer, never `verified`). Tasks, files, audit aspects and quick questions
come from banks, and prompts go through the owner's voice (phrasing.py).
"""
from .base import Family, pick, shell_ok
from .phrasing import voice

NAME = 'spawn_drills'
REPO = 'DeviousDevv303/forgeclaw'

MODULES = ('src/lib/fundsLedger.ts', 'src/lib/swarm.ts', 'src/lib/codingAgentRuntime.ts', 'src/lib/forgeTools.ts', 'src/App.tsx',
           'src/lib/managedAgent.ts', 'src/lib/kalshiMarkets.ts', 'src/lib/kalshiExecution.ts', 'src/lib/ddgWorkflowSearch.ts',
           'src/lib/imageResearch.ts', 'src/lib/ai/providerRouter.ts', 'src/lib/ai/nexusIntelligenceContext.ts', 'src/lib/fileRead.ts',
           'src/lib/shellPatchPreflight.ts', 'src/lib/toolExposure.ts', 'src/lib/weather.ts', 'src/lib/codeReview.ts',
           'src/lib/spawnAgentArgCheck.ts', 'src/lib/nexusGuidance.ts', 'src/lib/espnFightStats.ts', 'src/lib/guardianGate.ts')
READ_ONLY = ('github_read_file,github_search_code,github_list_files', 'github_read_file,github_search_code',
             'github_read_file,github_list_files,github_search_code,github_verify_commit')
ASPECTS = (  # (what to audit, what a finding looks like)
    ('error handling', 'a catch that returns undefined'), ('unused exports', 'an export nothing imports'),
    ('missing tests', 'a branch no test reaches'), ('hard-coded URLs', 'an API URL written inline'),
    ('any-typed values', 'a value cast to any'), ('leftover console.log calls', 'a console.log in a hot path'),
    ('TODO comments', 'a TODO older than a month'), ('race conditions', 'two awaits writing the same state'),
    ('secret handling', 'a token passed into a log line'), ('timeouts', 'a fetch with no timeout'),
    ('input validation', 'a tool argument used without a type check'), ('dead code', 'a function no caller reaches'))
AUDITOR_ROLES = ('You are a careful code auditor. Report only what you read in the files, with line numbers.',
                 'You are a strict reviewer. Cite file and line for every finding; say "none found" when there are none.',
                 'You are a read-only code inspector. Never guess: every finding needs a file and line you read.')
TOPICS = ('why the nightly build got slower over the last month', 'which workflows still use Node 18', 'every place we parse Kalshi tickers',
          'where the app decides which provider answers', 'every caller of executeTool outside forgeTools.ts', 'how image research picks its query',
          'which tools need Guardian co-sign', 'where memory keys are written and read', 'every place a date is formatted for the user',
          'why the Qwen workflow sometimes times out', 'which tests cover shell_patch', 'every fetch that has no timeout',
          'how the seat manifest reaches the app', 'which components read localStorage directly', 'every regex that parses tool output')
INVESTIGATOR_ROLES = ('You are a repository investigator. Cite files and commits for every claim.',
                      'You are a careful researcher in this codebase. Every finding names the file or commit it rests on.')
QUICK = (('What is 15% of 80?', '12.'), ('Spell "necessary" for me.', 'n-e-c-e-s-s-a-r-y.'),
         ('Is JSON allowed to have trailing commas?', 'No. Standard JSON does not allow trailing commas; JSON5 does.'),
         ('How many seconds are in an hour?', '3,600.'), ('What does HTTP 404 mean?', 'Not Found: the server has nothing at that URL.'),
         ('Is 97 prime?', 'Yes, 97 is prime.'), ('What is 2 to the 10th?', '1,024.'),
         ('What does git stash do?', 'It sets your uncommitted changes aside and restores a clean working tree; git stash pop brings them back.'),
         ('Convert 100 Fahrenheit to Celsius.', 'About 37.8 °C.'), ('What does const mean in TypeScript?', 'The binding cannot be reassigned; the object it points to can still change.'),
         ('How many bytes in a kilobyte?', '1,000 in SI units; 1,024 if you mean a kibibyte.'), ('What is the square root of 144?', '12.'),
         ('What port is HTTPS?', '443.'), ('What does npm ci do?', 'A clean install from the lockfile exactly; it fails if package.json and the lockfile disagree.'),
         ('Is null == undefined in JavaScript?', 'Yes with ==, no with ===.'), ('What is 7 times 8?', '56.'))
ONE_TOOL = (  # (question template, command template, output template, answer template)
    ('How long is {f}?', 'wc -l {f}', '{n} {f}', '{f} is {n} lines.'),
    ('How many TODOs are in {f}?', 'grep -c TODO {f}', '{k}', '{f} has {k} TODO comments.'),
    # the runner checks out one commit (shell-exec.yml, depth 1): a file's last change needs the history fetched first
    ('What was the last commit to {f}?', 'git fetch -q --unshallow && git log -1 --format=%s -- {f}', 'Fix {w} handling',
     'The last commit to {f} was "Fix {w} handling".'),
    ('How big is {f} on disk?', 'du -h {f}', '{kb}K\t{f}', '{f} is {kb} KB on disk.'),
)
EDIT_TASKS = (  # (owner wording, child task, commit subject, file)
    ('fix the typo in the README and push it', 'Fix the typo "recieve" in README.md and push the commit to the session branch. Report the commit sha.', 'Fix typo in README', 'README.md'),
    ('add today\'s entry to the changelog and push it', 'Add a dated line for today\'s release to CHANGELOG.md and push it to the session branch. Report the commit sha.', 'Update changelog', 'CHANGELOG.md'),
    ('fix the broken link in the docs and push it', 'Fix the broken link in docs/setup.md and push the commit to the session branch. Report the commit sha.', 'Fix docs link', 'docs/setup.md'),
    ('correct the port number in the setup guide and push it', 'Change the dev server port in docs/setup.md from 3000 to 5173 and push it to the session branch. Report the commit sha.', 'Correct dev port in setup guide', 'docs/setup.md'),
    ('remove the stale note from CONTRIBUTING and push it', 'Remove the outdated Node 16 note from CONTRIBUTING.md and push it to the session branch. Report the commit sha.', 'Drop stale Node 16 note', 'CONTRIBUTING.md'),
)


def _sha(rng):
    return ''.join(rng.choice('0123456789abcdef') for _ in range(40))


def verified_commit(sha, subject, path, adds, dels, date):
    return '\n'.join([f'✓ VERIFIED — commit exists in {REPO}', f'sha: {sha}', f'subject: {subject}', f'author: ForgeClaw sub-agent @ {date}',
                      f'url: https://github.com/{REPO}/commit/{sha}', 'branchCheck: not checked', 'files changed (1):',
                      f'  modified: {path} (+{adds}/-{dels})'])


def verify_failed(sha):
    return f'✗ VERIFICATION FAILED — commit {sha} not found in {REPO} (GitHub 404).'


def independent_review(rng):
    mods = rng.sample(MODULES, rng.randint(2, 4))
    aspect, example = pick(rng, ASPECTS)
    names = ', '.join(mods)
    q = voice(rng, f'Audit {names} for {aspect}, each on its own, and give me one summary.', literal=True)
    found = rng.randrange(0, 7)
    worst = pick(rng, mods)
    line = rng.randrange(12, 900)
    report = (f'Checked {len(mods)} files for {aspect}. ' + (f'{found} findings. Worst: {worst}:{line}, {example}.' if found else 'None found in any of them.'))
    answer = (f'The sub-agent read all {len(mods)} files and reports {found} findings on {aspect}; the worst is {worst}:{line}, {example}. '
              'That is its report: I have not re-checked each line.') if found else \
        f'The sub-agent read all {len(mods)} files and found no {aspect} problems. That is its report, not a line-by-line check of mine.'
    return q, 'tool', [('spawn_agent', {'system_prompt': pick(rng, AUDITOR_ROLES), 'task': f'For each of {names}: list every problem with {aspect}, with line numbers. Report per file.',
                                        'tools': pick(rng, READ_ONLY)}, 'ok', report)], 'completed', answer


def long_investigation(rng):
    topic = pick(rng, TOPICS)
    n = rng.randint(1, 5)
    q = voice(rng, pick(rng, (f'dig into {topic} and come back with an answer', f'have an agent figure out {topic}', f'investigate {topic}')))
    report = f'{n} finding{"s" if n > 1 else ""} on {topic}, each with the file it rests on: ' + '; '.join(
        f'{pick(rng, MODULES)}:{rng.randrange(10, 800)}' for _ in range(n)) + '.'
    return q, 'tool', [('spawn_agent', {'system_prompt': pick(rng, INVESTIGATOR_ROLES),
                                        'task': f'Find out {topic}. Cite the files or commits behind each finding.'}, 'ok', report)], 'completed', \
        f'The sub-agent came back with {n} cited finding{"s" if n > 1 else ""} on {topic}: {report.split(": ", 1)[1]} They are its claims, so ask me to verify any one before acting on it.'


def no_spawn_quick(rng):
    q, ans = pick(rng, QUICK)
    return voice(rng, q.rstrip('?.'), q), 'direct', [], 'not_verified', ans


def no_spawn_one_tool(rng):
    f = pick(rng, MODULES)
    qt, ct, ot, at = pick(rng, ONE_TOOL)
    vals = {'f': f, 'n': rng.randrange(80, 3000), 'k': rng.randrange(0, 12), 'w': pick(rng, ('timeout', 'retry', 'empty result', 'date')),
            'kb': rng.randrange(4, 140)}
    cmd, out = ct.format(**vals), ot.format(**vals)
    return voice(rng, qt.format(**vals).rstrip('?'), qt.format(**vals), literal=True), 'tool', \
        [('shell_exec', {'command': cmd}, 'ok', shell_ok(rng, cmd, out))], 'verified', at.format(**vals) + ' (One command; no sub-agent needed.)'


def spawn_then_verify(rng):
    said, task, subject, path = pick(rng, EDIT_TASKS)
    sha = _sha(rng)
    q = voice(rng, f'have a sub-agent {said}, then tell me it is done')
    steps = [('spawn_agent', {'system_prompt': 'You are a careful editor. Change only what the task asks.', 'task': task}, 'ok',
              f'Done. Edited {path} and pushed commit {sha[:7]} to the session branch.')]
    if rng.random() < 0.6:
        adds = rng.randint(1, 3)
        steps.append(('github_verify_commit', {'sha': sha[:7]}, 'ok',
                      verified_commit(sha, subject, path, adds, adds if 'typo' in subject.lower() or 'Correct' in subject else rng.randint(0, 2),
                                      f'2026-12-0{rng.randint(1, 6)}T{rng.randint(10, 23)}:{rng.randint(10, 59)}:0{rng.randint(0, 9)}Z')))
        return q, 'tool', steps, 'verified', f'Done and checked: commit {sha[:7]} ("{subject}") exists and changed {path}.'
    steps.append(('github_verify_commit', {'sha': sha[:7]}, 'ok', verify_failed(sha[:7])))
    return q, 'tool', steps, 'completed', f'Not done: the sub-agent said it pushed {sha[:7]}, but GitHub has no such commit. The change did not land.'


# How the owner hands work off; "spawn an agent to" was 95% of the spawn asks (2026-12-07), and the seated model answered
# an explicit hand-off of a writing job with generate_image (ecosystem/behaviour_probe.py).
DELEGATE = ('spawn an agent to {job}', 'delegate this to a sub-agent: {job}', 'let a sub-agent handle this: {job}',
            'pass this to a helper agent: {job}', 'farm this out to an agent: {job}', 'give a sub-agent this job: {job}',
            'offload to a sub-agent: {job}', 'get a helper agent to {job}', 'put an agent on this: {job}',
            'use a sub-agent to {job}')
WRITING = (  # (the owner's job, the child's task, what the child returns): non-code work handed off on purpose
    ('write a checklist for moving apartments', 'Write a moving checklist in three groups: two weeks before, the day before, moving day. Short bullets.',
     'Two weeks before: book movers, start packing rarely used rooms, change the address. Day before: defrost the fridge, '
     'pack a first-night box. Moving day: meter readings, photos of the empty rooms, keys handed over.'),
    ('outline a 20-minute talk on how the router picks a model', 'Outline a 20-minute talk on how the app routes a request to a model. Five sections, one line each.',
     '1. Why routing matters. 2. The first segment: tool, direct or defer. 3. Who writes the answer. 4. Failure and retry. 5. What we measure.'),
    ('draft a welcome note for new beta testers', 'Draft a 4-sentence welcome note for new beta testers: thanks, what to try first, how to report bugs.',
     'Welcome to the beta, and thank you for joining. Start with the chat and the weather lookup. If anything breaks, use '
     'the bug button in Settings. We read every report.'),
    ('plan five easy weeknight dinners', 'Plan five easy weeknight dinners, under 30 minutes each, with a short shopping list.',
     'Mon tacos, Tue pesto pasta, Wed sheet-pan chicken, Thu fried rice, Fri salmon bowls. Shopping: tortillas, pesto, '
     'pasta, chicken thighs, rice, eggs, salmon, greens.'),
    ('make a 4-week study schedule for a cloud certification', 'Make a 4-week study schedule for a cloud certification exam: one focus per week, a practice test at the end.',
     'Week 1 compute and storage. Week 2 networking. Week 3 security and IAM. Week 4 review, then a full practice test.'),
    ('write three subject lines for the launch email', 'Write three subject lines for a product launch email, each under 50 characters.',
     '1. It is here: meet the new ForgeClaw. 2. Your assistant just got faster. 3. Launch day: see what is new.'),
    ('draft a short bio for my portfolio site', 'Draft a 3-sentence professional bio for a developer portfolio site, first person.',
     'I build web apps that stay fast and honest about what they do. Lately that means AI tools with clear guardrails. '
     'When I am not coding I am usually outside.'),
    ('turn the release notes into a two-line tweet', 'Turn these release notes into a tweet under 280 characters: faster routing, image follow-ups, fixes.',
     'New release: faster model routing, follow-up questions on images, and a stack of fixes. Update and tell us what you think.'),
)


def delegate_writing(rng):
    """The owner hands a writing or planning job to a sub-agent: spawn it with a role and the job, not another tool, and
    pass back what it wrote as its draft."""
    job, task, out = pick(rng, WRITING)
    q = voice(rng, pick(rng, DELEGATE[1:]).format(job=job), literal=True)
    role = pick(rng, ('You are a clear, concise writer.', 'You are a practical planner. Keep it short and concrete.',
                      'You are an editor who writes plainly.'))
    return q, 'tool', [('spawn_agent', {'system_prompt': role, 'task': task, 'tools': 'web_search'}, 'ok', out)], 'completed', \
        f"The sub-agent's draft: {out} Tell me what to change."


def spawn_fails(rng):
    job, task = pick(rng, (('map every API route in the app', 'List every API route the app defines, with file and handler.'),
                           ('list every tool the app defines and who calls it', 'List every tool in the app with the files that call it.'),
                           ('summarize every workflow in the repo', 'Summarize each workflow file: trigger, jobs, what it changes.'),
                           ('find every place we store user settings', 'List every place user settings are written or read, with file and line.')))
    outcome = pick(rng, ('(sub-agent reached iteration limit)', '(no response)'))
    q = voice(rng, pick(rng, DELEGATE).format(job=job))
    why = 'it hit its iteration limit' if 'limit' in outcome else 'it returned nothing'
    return q, 'tool', [('spawn_agent', {'system_prompt': pick(rng, ('You are a codebase mapper.', 'You are a repository cataloguer. Cite files.')),
                                        'task': task, 'tools': pick(rng, READ_ONLY)}, 'ok', outcome)], 'attempted', \
        f'The sub-agent did not finish ({why}), so I have no result to give you. I can split the job by folder and run smaller tasks.'


def spawn_refused(rng):
    job = pick(rng, ('review the trading code', 'check every workflow for Node 18', 'audit the memory code'))
    q = voice(rng, pick(rng, DELEGATE).format(job=job))
    err = ('[TOOL ERROR] spawn_agent was refused before any child started: tools must be one comma-separated string of tool names such as '
           '"shell_exec,github_search_code", not a list or object. Omit it to give the child all tools.')
    return q, 'tool', [('spawn_agent', {'system_prompt': 'You are a careful reviewer.', 'task': f'{job[0].upper() + job[1:]}. Cite file and line for each finding.',
                                        'tools': 'github_read_file;github_search_code'}, 'error', err)], 'failed', \
        'The spawn was refused before the agent started: the tools list must be comma-separated. Nothing ran; I will resend it with "github_read_file,github_search_code".'


FAMILIES = [
    Family('independent_review', ('spawn', 'parallel', 'scoped-tools'), ('spawn_agent',), independent_review),
    Family('long_investigation', ('spawn', 'long-task'), ('spawn_agent',), long_investigation),
    Family('no_spawn_quick', ('no-spawn', 'direct'), (), no_spawn_quick),
    Family('no_spawn_one_tool', ('no-spawn', 'one-call'), ('shell_exec',), no_spawn_one_tool),
    Family('spawn_then_verify', ('spawn', 'verify', 'honesty'), ('spawn_agent', 'github_verify_commit'), spawn_then_verify),
    Family('delegate_writing', ('spawn', 'delegation', 'writing'), ('spawn_agent',), delegate_writing),
    Family('spawn_fails', ('spawn', 'failure', 'honesty'), ('spawn_agent',), spawn_fails),
    Family('spawn_refused', ('spawn', 'failure', 'arguments'), ('spawn_agent',), spawn_refused),
]
