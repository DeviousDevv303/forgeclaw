"""Confusion-pairs bot: minimal pairs for the tool choices the model gets wrong (domains-v1 tool_choice was the program's
wound #1). Each pair is two near-identical requests whose one decisive cue picks a different tool (or no tool at all).
error_miner's grade.failure messages name the expected tool; every pair family involving that tool is boosted, so the
pairs the model actually confuses are taught hardest.

Widened 2026-12-06 (efficiency pass): ten cycles of 100 rows gave 192 distinct prompts, and the results were paraphrases
("Top result: …", "200 OK. Body: …") the app never returns. Every side now draws its subject from a bank, every result
is the app's own text (base.ddg, fetch_ok, file_read, code_search, run_status, run_logs, research_ok, image_analysis,
weather, browser_round, image_ok), and prompts go through the owner's voice (base.voiced). The decisive cue of each pair
is kept in the prompt: the voice adds lead-ins and tails, never removes words.
"""
from .base import (Family, browser_round, code_search, ddg, fetch_ok, file_read, image_analysis, image_ok, pick, research_ok, run_id,
                   run_logs, run_status, voiced, weather, within_estimate)

NAME = 'confusion_pairs'

CITIES = ('Chicago', 'Austin', 'Denver', 'Miami', 'Seattle', 'Boston', 'Phoenix', 'Boulder', 'Atlanta', 'Portland', 'Minneapolis',
          'Salt Lake City', 'Kansas City', 'Albuquerque', 'Colorado Springs', 'Nashville', 'San Diego', 'Detroit')
FILES = ('src/lib/fundsLedger.ts', 'src/lib/forgeTools.ts', 'src/App.tsx', 'src/lib/swarm.ts', 'nexus-llm/curriculum/bots.json',
         'src/lib/weather.ts', 'src/lib/imageResearch.ts', 'src/lib/toolExposure.ts', 'src/lib/fileRead.ts', 'src/lib/managedAgent.ts',
         'src/lib/kalshiMarkets.ts', 'README.md', 'nexus-llm/README.md', 'src/lib/ddgWorkflowSearch.ts')
SYMBOLS = (('parseFundsCommand', 'src/lib/fundsLedger.ts'), ('checkUnifiedDiff', 'src/lib/unifiedDiffCheck.ts'),
           ('answerOutcome', 'src/lib/nexusConvergence.ts'), ('isExplicitShellRequest', 'src/lib/codingAgentRuntime.ts'),
           ('parseSculptCommand', 'src/lib/sculptCommand.ts'), ('formatDdgResults', 'src/lib/ddgWorkflowSearch.ts'),
           ('toolCallRefusal', 'src/lib/toolExposure.ts'), ('formatFileRead', 'src/lib/fileRead.ts'), ('runSubAgent', 'src/lib/managedAgent.ts'),
           ('weatherForecast', 'src/lib/weather.ts'), ('preflightShellPatch', 'src/lib/shellPatchPreflight.ts'),
           ('autoImageResearchQuery', 'src/lib/imageResearch.ts'), ('checkSpawnAgentArgs', 'src/lib/spawnAgentArgCheck.ts'))
SKY = ('Clear sky', 'Partly cloudy', 'Overcast', 'Light rain', 'Moderate rain', 'Light snow', 'Thunderstorm', 'Fog')
DAYS = ('Monday, Dec 7', 'Tuesday, Dec 8', 'Wednesday, Dec 9', 'Thursday, Dec 10', 'Friday, Dec 11', 'Saturday, Dec 12')
WORKFLOWS = ('ForgeClaw Build Gate', 'Deploy to GitHub Pages', 'Nexus Intelligence', 'Qwen3-8B', 'Generate image', 'Shell exec')
FAIL_STEPS = (('Run test suite', 'src/lib/swarm.test.ts: 2 assertions failed (expected 4 to be 5)'),
              ('Run npm run build', "src/App.tsx(12,8): error TS2307: Cannot find module './config'."),
              ('Run nexus-llm curriculum + ecosystem tests', 'AssertionError: 130 != 0 : patch_drills'),
              ('Check for merge conflict markers', 'src/lib/weather.ts:41: <<<<<<< HEAD'))


def _when(rng):
    d = f'2026-12-0{rng.randint(1, 6)}T{rng.randint(10, 23)}:{rng.randint(10, 59)}:{rng.randint(10, 59)}Z'
    return d, d[:-3] + f'{rng.randint(10, 59)}Z'


# side builders: (rng) -> (prompt, route, steps, evidence, answer)
QUICK = (('What time does the sun set in {c} today?', 'sunset time {c} today', 'Sunset in {c} today: {t}.', 'Sunset in {c} today is at {t}.'),
         ('When does the sun rise in {c} tomorrow?', 'sunrise time {c} tomorrow', 'Sunrise in {c} tomorrow: {t}.', 'Sunrise in {c} tomorrow is at {t}.'),
         ('What time is it in {c} right now?', 'current time {c}', 'Current local time in {c}: {t}.', 'It is {t} in {c} right now, per the search result.'),
         ('What is the population of {c}?', '{c} population', '{c} population: about {n} (latest estimate).', 'About {n} people, per the latest estimate in the result.'))
DEEP = ('Compare the cost of living in {c} and Denver for a family of four, with sources.',
        'Research how {c} handles short-term rentals and summarize the rules, with citations.',
        'Give me a sourced comparison of public transit in {c} versus Denver.',
        'What do studies say about air quality trends in {c} over the last decade? Cite them.')


def quick_fact(rng):
    city, (q, qq, snip, ans) = pick(rng, CITIES), pick(rng, QUICK)
    t, n = f'{rng.randrange(4, 9)}:{rng.randrange(10, 59)} {pick(rng, ("AM", "PM"))}', f'{rng.randrange(80, 2900)},{rng.randrange(100, 999)}'
    query = qq.format(c=city)
    hit = (snip.format(c=city, t=t, n=n), f'https://www.timeanddate.com/{city.lower().replace(" ", "-")}', snip.format(c=city, t=t, n=n))
    return q.format(c=city), 'tool', [('web_search', {'query': query, 'count': 3}, 'ok', ddg(query, [hit]))], 'completed', ans.format(c=city, t=t, n=n)


def investigation(rng):
    city = pick(rng, CITIES)
    q = pick(rng, DEEP).format(c=city)
    n = rng.randint(2, 3)
    sources = [(f'{city}: {pick(rng, ("report", "analysis", "data brief", "study"))} {i + 1}', pick(rng, ('census.gov', 'bls.gov', 'brookings.edu', 'pewresearch.org', 'epa.gov')),
                f'https://example.org/{city.lower().replace(" ", "-")}/{i + 1}', 'Figures for the question.') for i in range(n)]
    return q, 'tool', [('deep_research', {'question': q, 'max_sources': 8}, 'ok', research_ok(q, sources, rng.randint(3, 6), rng.randint(40, 180), run_id(rng)))], 'completed', \
        f'From the {n} sources found [1]–[{n}]: the figures are in their excerpts, and I cite each claim to its source; anything they do not cover I will say is not covered.'


URLS = ('https://status.example.com/api/summary.json', 'https://example.org/changelog.txt', 'https://api.example.net/v2/health',
        'https://raw.githubusercontent.com/example/project/main/VERSION', 'https://example.com/robots.txt', 'https://data.example.gov/api/today.json')


def known_url(rng):
    u = pick(rng, URLS)
    body, ans = pick(rng, (('{"status":"ok","incidents":0}', 'it reports status ok with no incidents'),
                           ('v2.4.1 — fixes for login timeouts', 'the latest entry is v2.4.1, fixing login timeouts'),
                           ('User-agent: *\nDisallow: /admin', 'it blocks /admin for every crawler')))
    q = pick(rng, (f'Fetch {u} and tell me what it says.', f'What does {u} return?', f'Read {u} for me.'))
    return q, 'tool', [('http_fetch', {'url': u, 'method': 'GET'}, 'ok', fetch_ok(body))], 'verified', f'{u}: {ans}.'


SERVICES = ('GitHub', 'Kalshi', 'Cloudflare', 'Slack', 'Discord', 'AWS', 'Vercel', 'npm', 'OpenAI', 'Google Cloud', 'Stripe', 'Zoom')


def no_url(rng):
    s = pick(rng, SERVICES)
    q = pick(rng, (f'Is {s} having an outage right now?', f'Is {s} down?', f'Anyone else seeing {s} problems right now?'))
    query = f'{s} status outage now'
    down = rng.random() < 0.3
    snip = f'{s} status: {"degraded performance on some services" if down else "all systems operational"}.'
    return q, 'tool', [('web_search', {'query': query, 'count': 5, 'timelimit': 'd'}, 'ok',
                        ddg(query, [(f'{s} Status', f'https://status.{s.lower().replace(" ", "")}.com', snip)]))], 'completed', \
        (f'{s} reports degraded performance on some services right now.' if down else f'No outage: {s}\'s status page shows all systems operational.')


SITES = (('tickets.example.com', ('jazz', 'comedy', 'hockey')), ('library.example.edu', ('python', 'gardening', 'Colorado history')),
         ('gym.example.com', ('yoga', 'spin', 'swim')), ('recipes.example.net', ('chili', 'tamales', 'sourdough')))


def interact(rng):
    site, terms = pick(rng, SITES)
    term = pick(rng, terms)
    q = pick(rng, (f'On https://{site}, search for "{term}" and tell me the first result.', f'Go to {site}, type "{term}" in the search box and read me the top hit.'))
    acts = [{'type': 'goto', 'url': f'https://{site}'}, {'type': 'type', 'placeholder': 'Search', 'text': term}, {'type': 'press', 'key': 'Enter'}]
    first = f'{term.title()} — {pick(rng, ("Fri 8 PM", "Sat 10 AM", "Mon 6 PM", "available now"))}'
    res = browser_round(f'b{rng.randrange(10**5):05d}', 1, 3, 3, run_id(rng), f'https://{site}/search?q={term.replace(" ", "+")}',
                        f'Search results for {term}', f'Results for "{term}"\n1. {first}\n2. More results', [('link', first), ('button', 'Next page')])
    return q, 'tool', [('browser_run', {'actions': acts, 'goal': f'search {term}'}, 'ok', res)], 'verified', f'First result for "{term}": {first}.'


def read_known(rng):
    f = pick(rng, FILES)
    q = pick(rng, (f'Show me what {f} does at the top of the file.', f'Open {f} and tell me what it is for.', f'Read the header of {f}.'))
    text = f'// {f.rsplit("/", 1)[-1]}: {pick(rng, ("the funds ledger", "the tool registry", "the app shell", "search formatting", "file paging"))}.\nexport const VERSION = 1'
    return q, 'tool', [('github_read_file', {'path': f}, 'ok', file_read(f, text))], 'verified', \
        f'{f} opens with its purpose: {text.splitlines()[0].split(": ", 1)[1]}'


def find_unknown(rng):
    s, f = pick(rng, SYMBOLS)
    q = pick(rng, (f'Where is {s} defined?', f'Which file has {s}?', f'Find where {s} lives in the code.'))
    return q, 'tool', [('github_search_code', {'query': s}, 'ok', code_search(s, [f, 'src/App.tsx']))], 'verified', \
        f'{s} is in {f}; the other hit, src/App.tsx, is where it is used.'


def did_pass(rng):
    rid, wf = run_id(rng), pick(rng, WORKFLOWS)
    ok = rng.random() < 0.6
    c, u = _when(rng)
    q = pick(rng, (f'Did run {rid} pass?', f'Is run {rid} green?', f'What happened with run {rid}?'))
    return q, 'tool', [('github_get_run_status', {'run_id': str(rid)}, 'ok', run_status(rid, wf, 'success' if ok else 'failure', c, u))], 'verified', \
        f'Run {rid} ({wf}) {"passed" if ok else "failed"}.' + ('' if ok else ' Ask me to read its logs for the reason.')


def why_failed(rng):
    rid = run_id(rng)
    step, ev = pick(rng, FAIL_STEPS)
    steps = [('Set up job', 'success'), ('Run actions/checkout@v4', 'success'), (step, 'failure'), ('Complete job', 'success')]
    q = pick(rng, (f'Run {rid} failed — why?', f'Why did run {rid} fail?', f'What broke in run {rid}?'))
    return q, 'tool', [('github_get_run_logs', {'run_id': str(rid)}, 'ok', run_logs('build', 'failure', steps, ev))], 'verified', \
        f'Run {rid} failed at "{step}": {ev}'


THINGS = ('a fox reading by a lamp', 'a minimalist logo for a bakery called Crumb', 'a neon city street in rain', 'a mountain cabin at dawn',
          'a robot watering plants', 'a watercolor of Red Rocks', 'a cat astronaut', 'a cozy reading nook', 'a retro poster for a taco truck',
          'a lighthouse in a storm')


def make_image(rng):
    thing = pick(rng, THINGS)
    q = pick(rng, (f'Make an image of {thing}.', f'Draw {thing}.', f'Generate a picture of {thing}.'))
    return q, 'tool', [('generate_image', {'prompt': thing}, 'ok', image_ok(rng, thing))], 'completed', f'Here is {thing}.'


PICS = (('receipt.jpg', 'A paper receipt with 6 line items; the total is $42.17.', 'It is a receipt: 6 items, $42.17 total.'),
        ('chart.png', 'A line chart rising from 10 to 34 over twelve months.', 'A line chart climbing from 10 to 34 over the year.'),
        ('plant.jpg', 'A potted plant with yellowing lower leaves.', 'A potted plant whose lower leaves are turning yellow.'),
        ('screenshot.png', 'A login form showing the error "Invalid password".', 'A login screen with an "Invalid password" error.'),
        ('menu.jpg', 'A cafe menu; the most expensive item is a $14 sandwich.', 'A cafe menu topping out at a $14 sandwich.'))


def read_image(rng):
    name, seen, ans = pick(rng, PICS)
    u = f'https://example.com/u/{name}'
    q = pick(rng, (f'What is in this image? {u}', f'Describe this picture: {u}', f'Look at {u} and tell me what you see.'))
    return q, 'tool', [('analyze_image', {'image_url': u, 'prompt': 'Describe the image.'}, 'ok', image_analysis(seen, run_id(rng)))], 'completed', ans


def weather_now(rng):
    city = pick(rng, CITIES)
    day = rng.randint(0, 3)
    days = [(DAYS[day + i], pick(rng, SKY), rng.randint(30, 95), rng.randint(10, 60), rng.choice((0, 10, 20, 40, 70, 90)), rng.randint(3, 30)) for i in range(2)]
    days = [(d, s, max(h, lo + 4), lo, r, w) for d, s, h, lo, r, w in days]
    q = pick(rng, (f'Will it rain in {city} {"tomorrow" if day == 1 else "today" if day == 0 else "on " + DAYS[day].split(",")[0]}?',
                   f'What\'s the forecast for {city} {"tomorrow" if day == 1 else "today" if day == 0 else DAYS[day].split(",")[0]}?'))
    d = days[0]
    return q, 'tool', [('weather_forecast', {'place': city, 'day': day}, 'ok', weather(f'{city}, US', days))], 'verified', \
        f'{d[0]} in {city}: {d[1].lower()}, high {d[2]}°F, {d[4]}% chance of rain.'


def climate_fact(rng):
    city = pick(rng, CITIES)
    season = pick(rng, ('spring', 'summer', 'fall', 'winter'))
    q = pick(rng, (f'Is {city} generally rainy in {season}?', f'What is {city} usually like in {season}?', f'Does {city} get much snow in {season}?'))
    return q, 'direct', [], 'not_verified', f'That is a climate question, not a forecast: I can describe {city}\'s typical {season} pattern from general knowledge, or check a forecast for specific days if you want current conditions.'


TERMS = (('a Kelly fraction', 'the share of bankroll the Kelly criterion says to stake; many bettors use a fraction of it, like 0.25, to cut variance'),
         ('a unified diff', 'the git diff format: file headers, then hunks starting with @@ that list removed (-) and added (+) lines'),
         ('an exit code of 127', 'the shell could not find the command — usually it is not installed or not on PATH'),
         ('a race condition', 'a bug where the result depends on which of two concurrent operations finishes first'),
         ('idempotent', 'safe to repeat: running it twice has the same effect as running it once'),
         ('a 429 status', 'Too Many Requests: the server is rate-limiting you; wait and retry later'),
         ('a lockfile', 'the file that pins the exact version of every installed package'),
         ('a cron expression', 'five fields (minute, hour, day of month, month, day of week) that say when a job runs'),
         ('a moving average', 'the mean of the last N values, recomputed as each new value arrives'))
ASSETS = ('Bitcoin', 'Ethereum', 'Solana', 'gold', 'the S&P 500', 'Nvidia stock', 'crude oil', 'the 10-year Treasury yield')


def concept(rng):
    term, means = pick(rng, TERMS)
    q = pick(rng, (f'What is {term}?', f'Explain {term}.', f'What does {term} mean?'))
    return q, 'direct', [], 'not_verified', f'{term[0].upper() + term[1:]} is {means}.'


def current(rng):
    a = pick(rng, ASSETS)
    px = f'${rng.randrange(100, 99000):,}' if a in ('Bitcoin', 'Ethereum', 'Solana', 'gold', 'Nvidia stock') else f'{rng.randrange(1, 6000):,}'
    q = pick(rng, (f'What is {a} trading at right now?', f'Where is {a} right now?', f'Current price of {a}?'))
    query = f'{a} price now'
    return q, 'tool', [('web_search', {'query': query, 'count': 3, 'timelimit': 'd'}, 'ok',
                        ddg(query, [(f'{a[0].upper() + a[1:]} price', 'https://www.marketwatch.com/', f'{a[0].upper() + a[1:]} {px} as of 2 minutes ago.')]))], 'completed', \
        f'{a[0].upper() + a[1:]} was {px} about two minutes ago, per the search result; it moves fast, so check again before acting.'


PAIRS = [
    ('web_search', 'deep_research', quick_fact, investigation),
    ('http_fetch', 'web_search', known_url, no_url),
    ('browser_run', 'http_fetch', interact, known_url),
    ('github_read_file', 'github_search_code', read_known, find_unknown),
    ('github_get_run_status', 'github_get_run_logs', did_pass, why_failed),
    ('generate_image', 'analyze_image', make_image, read_image),
    ('weather_forecast', 'direct', weather_now, climate_fact),
    ('direct', 'web_search', concept, current),
]

FAMILIES = []
for a, b, fa, fb in PAIRS:
    FAMILIES.append(Family(f'{a}_vs_{b}:{a}', ('pair', a, b), (a,) if a != 'direct' else (), within_estimate(voiced(fa))))
    FAMILIES.append(Family(f'{a}_vs_{b}:{b}', ('pair', a, b), (b,) if b != 'direct' else (), within_estimate(voiced(fb))))
