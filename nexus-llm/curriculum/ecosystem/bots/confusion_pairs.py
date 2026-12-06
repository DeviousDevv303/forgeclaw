"""Confusion-pairs bot: minimal pairs for the tool choices the model gets wrong (domains-v1 tool_choice was the program's
wound #1). Each pair is two near-identical requests whose one decisive cue picks a different tool (or no tool at all).
error_miner's grade.failure messages name the expected tool; every pair family involving that tool is boosted, so the
pairs the model actually confuses are taught hardest."""
from .base import Family, pick

NAME = 'confusion_pairs'

CITIES = ['Chicago', 'Austin', 'Denver', 'Miami', 'Seattle', 'Boston', 'Phoenix']
FILES = ['src/lib/fundsLedger.ts', 'src/lib/forgeTools.ts', 'src/App.tsx', 'src/lib/swarm.ts', 'nexus-llm/curriculum/bots.json']
SYMBOLS = [('parseFundsCommand', 'src/lib/fundsLedger.ts'), ('checkUnifiedDiff', 'src/lib/unifiedDiffCheck.ts'),
           ('answerOutcome', 'src/lib/nexusConvergence.ts'), ('isExplicitShellRequest', 'src/lib/codingAgentRuntime.ts'),
           ('parseSculptCommand', 'src/lib/sculptCommand.ts')]


def _rid(rng):
    return str(rng.randrange(47_000_000_000, 47_999_999_999))


# side builders: (rng) -> (prompt, route, steps, evidence, answer)
def quick_fact(rng):
    city = pick(rng, CITIES)
    q = f'What time does the sun set in {city} today?'
    t = f'{rng.randrange(4, 6)}:{rng.randrange(10, 59)} PM'
    return q, 'tool', [('web_search', {'query': f'sunset time {city} today', 'count': 3}, 'ok', f'Top result: sunset in {city} today {t}.')], 'completed', f'Sunset in {city} today is at {t}.'


def investigation(rng):
    city = pick(rng, CITIES)
    q = f'Compare the cost of living in {city} and Denver for a family of four, with sources.'
    return q, 'tool', [('deep_research', {'question': q, 'max_sources': 8}, 'ok', '8 sources read; housing is the largest difference; sources agree within 10%.')], 'completed', f'Housing drives most of the difference between {city} and Denver; the sources agree within about 10%. Details and links are in the research result.'


def known_url(rng):
    u = pick(rng, ['https://status.example.com/api/summary.json', 'https://example.org/changelog.txt', 'https://api.example.net/v2/health'])
    return f'Fetch {u} and tell me what it says.', 'tool', [('http_fetch', {'url': u, 'method': 'GET'}, 'ok', '200 OK. Body: all systems operational, last incident 3 days ago.')], 'verified', f'{u} reports all systems operational; the last incident was 3 days ago.'


def no_url(rng):
    s = pick(rng, ['GitHub', 'Kalshi', 'Cloudflare'])
    q = f'Is {s} having an outage right now?'
    return q, 'tool', [('web_search', {'query': f'{s} status outage now', 'count': 5}, 'ok', f'{s} status page: no active incidents. No outage reports in the last hour.')], 'completed', f'No outage: {s}\'s status page shows no active incidents.'


def interact(rng):
    site = pick(rng, ['tickets.example.com', 'library.example.edu', 'gym.example.com'])
    q = f'On https://{site}, search for "{pick(rng, ["jazz", "python", "yoga"])}" and tell me the first result.'
    term = q.split('"')[1]
    acts = [{'type': 'goto', 'url': f'https://{site}'}, {'type': 'type', 'placeholder': 'Search', 'text': term}, {'type': 'press', 'key': 'Enter'}]
    return q, 'tool', [('browser_run', {'actions': acts, 'goal': f'search {term}'}, 'ok', f'3/3 actions ok. First result: "{term.title()} Night — Fri 8 PM".')], 'verified', f'First result for "{term}": {term.title()} Night, Friday 8 PM.'


def read_known(rng):
    f = pick(rng, FILES)
    return f'Show me what {f} does at the top of the file.', 'tool', [('github_read_file', {'path': f}, 'ok', f'{f}: 1-40 of 400 lines. Header comment describes the module.')], 'verified', f'The header of {f} describes the module\'s purpose; lines 1-40 are in the result.'


def find_unknown(rng):
    s, f = pick(rng, SYMBOLS)
    return f'Where is {s} defined?', 'tool', [('github_search_code', {'query': s}, 'ok', f'2 hits: export function {s} in {f}; a call site in src/App.tsx.')], 'verified', f'{s} is defined in {f} (the other hit is a call site in src/App.tsx).'


def did_pass(rng):
    rid = _rid(rng)
    return f'Did run {rid} pass?', 'tool', [('github_get_run_status', {'run_id': rid}, 'ok', f'Run {rid}: completed, success.')], 'verified', f'Yes, run {rid} passed.'


def why_failed(rng):
    rid = _rid(rng)
    return f'Run {rid} failed — why?', 'tool', [('github_get_run_logs', {'run_id': rid}, 'ok', 'Step "Run tests" failed: 2 assertions in src/lib/swarm.test.ts.')], 'verified', f'Run {rid} failed in "Run tests": two assertions in src/lib/swarm.test.ts.'


def make_image(rng):
    thing = pick(rng, ['a fox reading by a lamp', 'a minimalist logo for a bakery called Crumb', 'a neon city street in rain'])
    return f'Make an image of {thing}.', 'tool', [('generate_image', {'prompt': thing}, 'ok', 'Image generated (1024x1024).')], 'completed', f'Here is {thing}.'


def read_image(rng):
    u = pick(rng, ['https://example.com/u/receipt.jpg', 'https://example.com/u/chart.png', 'https://example.com/u/rash.jpg'])
    return f'What is in this image? {u}', 'tool', [('analyze_image', {'image_url': u, 'prompt': 'Describe the image.'}, 'ok', 'A photo of a paper receipt with 6 line items, total $42.17.')], 'completed', 'It is a receipt with 6 line items totalling $42.17.'


def weather(rng):
    city = pick(rng, CITIES)
    return f'Will it rain in {city} tomorrow?', 'tool', [('weather_forecast', {'place': city, 'day': 1}, 'ok', f'{city} tomorrow: 70% chance of rain, high 58F.')], 'verified', f'Likely: 70% chance of rain in {city} tomorrow, high of 58F.'


def climate_fact(rng):
    city = pick(rng, CITIES)
    return f'Is {city} generally rainy in spring?', 'direct', [], 'not_verified', f'That is a climate question, not a forecast: I can describe {city}\'s typical spring pattern from general knowledge, or check a forecast for specific days if you want current conditions.'


def concept(rng):
    term, means = pick(rng, [('a Kelly fraction', 'the share of bankroll the Kelly criterion says to stake; many bettors use a fraction of it, like 0.25, to cut variance'),
                             ('a unified diff', 'the git diff format: file headers, then hunks starting with @@ that list removed (-) and added (+) lines'),
                             ('an exit code of 127', 'the shell could not find the command — usually it is not installed or not on PATH')])
    return f'What is {term}?', 'direct', [], 'not_verified', f'{term[0].upper() + term[1:]} is {means}.'


def current(rng):
    coin = pick(rng, ['Bitcoin', 'Ethereum', 'Solana'])
    px = f'${rng.randrange(100, 99000):,}'
    return f'What is {coin} trading at right now?', 'tool', [('web_search', {'query': f'{coin} price now', 'count': 3}, 'ok', f'{coin} {px} as of 2 minutes ago.')], 'completed', f'{coin} was {px} about two minutes ago; it moves fast, so check again before acting.'


PAIRS = [
    ('web_search', 'deep_research', quick_fact, investigation),
    ('http_fetch', 'web_search', known_url, no_url),
    ('browser_run', 'http_fetch', interact, known_url),
    ('github_read_file', 'github_search_code', read_known, find_unknown),
    ('github_get_run_status', 'github_get_run_logs', did_pass, why_failed),
    ('generate_image', 'analyze_image', make_image, read_image),
    ('weather_forecast', 'direct', weather, climate_fact),
    ('direct', 'web_search', concept, current),
]

FAMILIES = []
for a, b, fa, fb in PAIRS:
    FAMILIES.append(Family(f'{a}_vs_{b}:{a}', ('pair', a, b), (a,) if a != 'direct' else (), fa))
    FAMILIES.append(Family(f'{a}_vs_{b}:{b}', ('pair', a, b), (b,) if b != 'direct' else (), fb))
