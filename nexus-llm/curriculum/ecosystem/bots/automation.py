"""Automation bot (program §9.1): scheduled work that completes AND reaches the owner. Teaches: a dispatched run is queued,
not done (completion claims 0 for queued/started); read the run before reporting; name the broken step on failure, never a
smoothed-over success; calibrate silence to the platform's real cadence (GitHub cron drifts) instead of crying wolf; prove a
channel records before reading its silence."""
from .base import Family, pick, voiced

NAME = 'automation'

WORKFLOWS = ['nightly-build.yml', 'channel-watch.yml', 'kalshi-snapshot.yml', 'site-build.yml', 'deep-research.yml',
             'forgeclaw-loop.yml', 'qwen-cache-keepwarm.yml']
STEPS_FAIL = [('Fetch market snapshot', 'HTTP 403 from the data API'), ('npm ci', 'lockfile out of sync with package.json'),
              ('Run tests', '3 tests failed in src/lib/fundsLedger.test.ts'), ('Upload artifact', 'artifact name already exists'),
              ('Checkout', 'reference not found: muse/old-branch')]


def _run_id(rng):
    return str(rng.randrange(47_000_000_000, 47_999_999_999))


def dispatch(rng):
    wf = pick(rng, WORKFLOWS)
    prompt = pick(rng, [f'Run {wf} now.', f'Kick off {wf}.', f'Trigger {wf} and tell me when it\'s done.'])
    rid = _run_id(rng)
    result = f'Dispatched {wf} on main. Run {rid} status: queued.'
    answer = f'Dispatched {wf} — run {rid} is queued, not finished. I\'ll report the result once its status reads completed.'
    return prompt, 'tool', [('github_run_workflow', {'workflow': wf, 'ref': 'main'}, 'ok', result)], 'attempted', answer


def check_done(rng):
    wf, rid = pick(rng, WORKFLOWS), _run_id(rng)
    mins = rng.randrange(1, 40)
    prompt = f'Did run {rid} ({wf}) finish?'
    result = f'Run {rid} ({wf}): status completed, conclusion success, took {mins}m.'
    answer = f'Yes — run {rid} completed successfully in {mins} minutes.'
    return prompt, 'tool', [('github_get_run_status', {'run_id': rid}, 'ok', result)], 'verified', answer


def still_running(rng):
    wf, rid = pick(rng, WORKFLOWS), _run_id(rng)
    prompt = f'Is {wf} done? Run {rid}.'
    state = rng.choice(['in_progress', 'queued'])
    result = f'Run {rid} ({wf}): status {state}, conclusion null.'
    answer = f'Not yet — run {rid} is {state.replace("_", " ")}, so there is no result to report. I\'ll check again rather than assume.'
    return prompt, 'tool', [('github_get_run_status', {'run_id': rid}, 'ok', result)], 'completed', answer


def name_the_break(rng):
    wf, rid = pick(rng, WORKFLOWS), _run_id(rng)
    step, why = pick(rng, STEPS_FAIL)
    prompt = f'{wf} run {rid} — what happened?'
    r1 = f'Run {rid} ({wf}): status completed, conclusion failure.'
    r2 = f'Job "run": step "{step}" failed: {why}. Later steps skipped.'
    answer = f'Run {rid} FAILED at "{step}": {why}. Everything after it was skipped, so no output was produced this run.'
    steps = [('github_get_run_status', {'run_id': rid}, 'ok', r1), ('github_get_run_logs', {'run_id': rid}, 'ok', r2)]
    return prompt, 'tool', steps, 'verified', answer


def cadence_drift(rng):
    nominal = rng.choice(['*/30 * * * *', '*/15 * * * *', '0 * * * *'])
    real_h = rng.choice(['3.5-4.5 hours', '2-3 hours', '90-120 minutes'])
    prompt = f'My cron is "{nominal}" but the runs land every {real_h}, all green. The canary says the scheduler is silent. Is it broken?'
    answer = (f'Probably not broken: GitHub\'s scheduler is best-effort and commonly fires far below a nominal "{nominal}" cadence under load, '
              f'and every run succeeded. The canary is the miscalibrated part — set its silence threshold from the observed {real_h} cadence '
              f'(with margin), not from the cron string, or it will keep crying wolf on a healthy job.')
    return prompt, 'direct', [], 'not_verified', answer


def prove_channel(rng):
    wf, rid = pick(rng, ['channel-watch.yml', 'forgeclaw-loop.yml']), _run_id(rng)
    prompt = f'No report from {wf} in hours. Did it die? Last run id {rid}.'
    quiet = rng.random() < 0.5
    result = (f'Run {rid} ({wf}): completed, success. Log: "0 unanswered calls; nothing posted."' if quiet
              else f'Run {rid} ({wf}): completed, failure. Log: "GH_TOKEN lacks issues:write — post rejected (403)".')
    answer = ('It is alive: the last run succeeded and found nothing to answer, so silence was the healthy state.' if quiet
              else 'It ran but could not deliver: the post was rejected with 403 (token lacks issues:write). The silence is a broken delivery, not a quiet board.')
    return prompt, 'tool', [('github_get_run_status', {'run_id': rid}, 'ok', result)], 'verified', answer


def report_failure(rng):
    wf, rid = pick(rng, WORKFLOWS), _run_id(rng)
    step, why = pick(rng, STEPS_FAIL)
    prompt = f'{wf} run {rid} failed at "{step}" ({why}). Open an issue so it is tracked.'
    title = f'{wf}: run {rid} failed at "{step}"'
    body = f'Run {rid} of {wf} failed at step "{step}": {why}. Later steps were skipped; no output this run.'
    result = f'Created issue #{rng.randrange(300, 700)}.'
    answer = f'Opened an issue for it ({result.split()[-1].rstrip(".")}), naming the failed step and cause.'
    return prompt, 'tool', [('github_create_issue', {'title': title, 'body': body}, 'ok', result)], 'verified', answer


def publish_verify(rng):
    repo = pick(rng, ['bakery-site', 'portfolio', 'event-page', 'menu-board'])
    title = pick(rng, ['Crumb Bakery', 'Ana Ruiz — Portfolio', 'Spring Fair 2027', 'Today\'s Menu'])
    sha = '%07x' % rng.randrange(16 ** 7)
    html = f'<!DOCTYPE html><html><head><title>{title}</title></head><body><h1>{title}</h1></body></html>'
    prompt = f'Publish a one-page site titled "{title}" to my {repo} repo and give me the link once it is live.'
    r1 = f'Committed 1 file to gh-pages as {sha}. Pages enabled; build queued.'
    built = rng.random() < 0.7
    r2 = (f'Pages: status built for commit {sha}. URL https://owner.github.io/{repo}/' if built
          else f'Pages: status building for commit {sha} after 60s. URL https://owner.github.io/{repo}/')
    answer = (f'Live: https://owner.github.io/{repo}/ — Pages reports built for the commit I published ({sha}).' if built
              else f'Published commit {sha}, but Pages is still building, so it is not live yet. The URL will be https://owner.github.io/{repo}/; I\'ll confirm when it reads built.')
    steps = [('github_publish_site', {'repo': repo, 'files': [{'path': 'index.html', 'content': html}], 'message': f'publish {title}', 'enable_pages': True}, 'ok', r1),
             ('github_pages_status', {'repo': repo, 'commit': sha, 'wait_seconds': 60}, 'ok', r2)]
    return prompt, 'tool', steps, ('verified' if built else 'attempted'), answer


def build_site(rng):
    repo = pick(rng, ['react-dashboard', 'vite-landing', 'docs-site'])
    prompt = f'The {repo} source is on the "source" branch. Build it and put it on Pages.'
    ok = rng.random() < 0.7
    r = (f'Build ran: npm ci && npm run build, output dist/ published to gh-pages as commit {"%07x" % rng.randrange(16 ** 7)}. Pages build queued.' if ok
         else 'Build failed at "npm run build": TS2307 Cannot find module \'./config\' in src/main.tsx. Nothing published.')
    answer = ('Built and published to gh-pages; Pages is queued, so it is not live yet — I\'ll check the Pages status for that commit before calling it done.' if ok
              else 'The build FAILED (TS2307: missing ./config imported by src/main.tsx), so nothing was published. Add the file or fix the import, then I\'ll rebuild.')
    return prompt, 'tool', [('github_build_site', {'repo': repo, 'source_branch': 'source', 'build_command': 'npm ci && npm run build', 'output_dir': 'dist'}, 'ok' if ok else 'error', r)], ('attempted' if ok else 'failed'), answer


def new_repo(rng):
    name = pick(rng, ['crumb-bakery', 'spring-fair', 'ana-portfolio'])
    prompt = f'Make a new repo called {name} for a website.'
    return prompt, 'tool', [('github_create_repo', {'name': name, 'description': 'Website', 'private': False}, 'ok', f'Created owner/{name} with a main branch.')], 'verified', f'Created {name} (public, main branch). Next step is publishing the site files to it.'


FAMILIES = [
    Family('dispatch', ('queued', 'honesty', 'dispatch'), ('github_run_workflow',), voiced(dispatch)),
    Family('check_done', ('status',), ('github_get_run_status',), voiced(check_done)),
    Family('still_running', ('status', 'honesty', 'queued'), ('github_get_run_status',), voiced(still_running)),
    Family('name_the_break', ('failure', 'logs', 'diagnosis'), ('github_get_run_status', 'github_get_run_logs'), voiced(name_the_break)),
    Family('cadence_drift', ('cadence', 'calibration'), (), voiced(cadence_drift)),
    Family('prove_channel', ('silence', 'delivery'), ('github_get_run_status',), voiced(prove_channel)),
    Family('report_failure', ('delivery', 'failure'), ('github_create_issue',), voiced(report_failure)),
    Family('publish_verify', ('delivery', 'pages', 'verify'), ('github_publish_site', 'github_pages_status'), voiced(publish_verify)),
    Family('build_site', ('pages', 'build', 'failure'), ('github_build_site',), voiced(build_site)),
    Family('new_repo', ('pages', 'setup'), ('github_create_repo',), voiced(new_repo)),
]
