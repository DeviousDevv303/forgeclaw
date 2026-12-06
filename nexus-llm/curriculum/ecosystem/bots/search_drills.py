"""Search drills bot — a second author on the search subject (bench-v2 search was 6/20 for Run 38). Teaches web_search
done well: a short keyword query (not the whole sentence), timelimit "d"/"w"/"m" for today, this week and this month, count
when the owner wants a few results, a second refined query when the first is too broad, fetching the top page when the
answer must be read in full, and saying so plainly when the search finds nothing, fails, or only finds older results. A
search snippet supports `completed`; a fetched page supports `verified`.

Rebuilt 2026-12-06 after the audit (24 distinct prompts in 1,000 rows, and a result format the app never returns): results
are in the app's own words (src/lib/ddgWorkflowSearch.ts formatDdgResults, STALE_RESULTS_NOTE; a failure is the tool's
[TOOL ERROR] text), and prompts are composed from subject banks, ask templates and the owner's voice (phrasing.py). Facts
that change (versions, scores, prices) live only inside the row's search result and the answer cites that result, so the
model learns to answer from what it found, never from memory. The stable facts in FACTS are true.
"""
from .base import Family, pick, within_estimate
from .phrasing import voice

NAME = 'search_drills'

STALE_RESULTS_NOTE = 'Note: nothing was found from the requested recent period; these results are older and may be about an earlier event.'
DOMAINS = {
    'software': ('github.com', 'news.ycombinator.com', 'theregister.com', 'infoq.com', 'devclass.com', 'phoronix.com', 'lwn.net'),
    'sports': ('espn.com', 'cbssports.com', 'theathletic.com', 'nbcsports.com', 'apnews.com', 'si.com', 'denverpost.com'),
    'weather': ('weather.gov', 'weather.com', 'accuweather.com', 'wunderground.com', '9news.com', 'denver7.com'),
    'markets': ('reuters.com', 'cnbc.com', 'bloomberg.com', 'marketwatch.com', 'apnews.com', 'coindesk.com', 'wsj.com'),
    'space': ('nasa.gov', 'space.com', 'spacenews.com', 'esa.int', 'arstechnica.com', 'spaceflightnow.com'),
    'local': ('yelp.com', 'patch.com', 'tripadvisor.com', 'nextdoor.com', 'mapquest.com', 'yellowpages.com'),
}

SOFTWARE = ('Node.js', 'Vite', 'React', 'TypeScript', 'Python', 'Rust', 'Go', 'Deno', 'Bun', 'Next.js', 'Svelte', 'Django',
            'PostgreSQL', 'Redis', 'Docker Desktop', 'Kubernetes', 'VS Code', 'Firefox', 'Chrome', 'Android Studio', 'Xcode',
            'Tailwind CSS', 'Vitest', 'Playwright', 'PyTorch', 'llama.cpp', 'Ollama', 'Home Assistant', 'Raspberry Pi OS',
            'Ubuntu', 'Debian', 'Fedora', 'Git', 'GitHub CLI', 'Terraform', 'Nginx', 'Caddy', 'Grafana', 'Electron', 'Flutter')
TEAMS = ('Denver Broncos', 'Denver Nuggets', 'Colorado Avalanche', 'Colorado Rockies', 'Colorado Rapids', 'Kansas City Chiefs',
         'Dallas Cowboys', 'Green Bay Packers', 'Philadelphia Eagles', 'Boston Celtics', 'Los Angeles Lakers', 'Golden State Warriors',
         'Oklahoma City Thunder', 'Minnesota Timberwolves', 'New York Yankees', 'Los Angeles Dodgers', 'Chicago Cubs',
         'Edmonton Oilers', 'Vegas Golden Knights', 'Florida Panthers', 'Real Madrid', 'Arsenal', 'Inter Miami', 'LA Galaxy',
         'Colorado Buffaloes', 'Michigan Wolverines', 'Texas Longhorns', 'Seattle Seahawks', 'Miami Heat', 'Phoenix Suns')
LEAGUE = {'Denver Nuggets': 'basketball', 'Boston Celtics': 'basketball', 'Los Angeles Lakers': 'basketball', 'Golden State Warriors': 'basketball',
          'Oklahoma City Thunder': 'basketball', 'Minnesota Timberwolves': 'basketball', 'Miami Heat': 'basketball', 'Phoenix Suns': 'basketball',
          'Colorado Avalanche': 'hockey', 'Edmonton Oilers': 'hockey', 'Vegas Golden Knights': 'hockey', 'Florida Panthers': 'hockey',
          'Colorado Rockies': 'baseball', 'New York Yankees': 'baseball', 'Los Angeles Dodgers': 'baseball', 'Chicago Cubs': 'baseball',
          'Colorado Rapids': 'soccer', 'Real Madrid': 'soccer', 'Arsenal': 'soccer', 'Inter Miami': 'soccer', 'LA Galaxy': 'soccer'}
SCORE_RANGE = {'basketball': (88, 131), 'hockey': (0, 6), 'baseball': (0, 11), 'soccer': (0, 4), 'football': (3, 41)}
CITIES = ('Denver', 'Boulder', 'Colorado Springs', 'Fort Collins', 'Aurora', 'Pueblo', 'Grand Junction', 'Breckenridge',
          'Vail', 'Durango', 'Chicago', 'Austin', 'Phoenix', 'Seattle', 'Miami', 'New York', 'Minneapolis', 'Salt Lake City',
          'Albuquerque', 'Kansas City', 'Atlanta', 'Portland', 'Boise', 'Cheyenne', 'Santa Fe')
MARKETS = ('Bitcoin', 'Ethereum', 'Solana', 'the S&P 500', 'the Nasdaq', 'the Dow', 'gold', 'silver', 'crude oil',
           'natural gas', 'the 10-year Treasury yield', '30-year mortgage rates', 'the US dollar index', 'Nvidia stock',
           'Tesla stock', 'Apple stock')
ECON = ('the Fed rate decision', 'the CPI report', 'the jobs report', 'the PCE inflation number', 'GDP growth', 'jobless claims',
        'retail sales', 'the FOMC minutes')
SPACE = ('the next Starship launch', 'the Artemis II mission', 'the James Webb telescope', 'the ISS crew rotation',
         'the latest Falcon 9 launch', 'the solar storm forecast', 'the northern lights forecast', 'the next meteor shower',
         'Blue Origin New Glenn', 'the Europa Clipper mission', 'the Mars sample return plan', 'Starlink satellite launches')
PLACES = ('Costco', 'Target', 'Home Depot', 'Walmart', 'the DMV', 'USPS', 'King Soopers', 'Trader Joe\'s', 'REI', 'Best Buy',
          'the Denver Public Library', 'Red Rocks', 'the Denver Zoo', 'Union Station', 'Whole Foods', 'Apple Store')
# Stable facts only (true as written): (what the owner wants, keyword query, title, snippet, answer).
FACTS = (
    ('what year TypeScript first came out', 'TypeScript first release year', 'TypeScript - Wikipedia', 'TypeScript was first made public in October 2012 by Microsoft.', 'TypeScript first came out in October 2012.'),
    ('what the default port for the Vite dev server is', 'vite dev server default port', 'Server Options | Vite', 'server.port — Default: 5173.', 'Vite\'s dev server defaults to port 5173.'),
    ('who created Python', 'python creator', 'Python (programming language) - Wikipedia', 'Python was created by Guido van Rossum and first released in 1991.', 'Python was created by Guido van Rossum; it was first released in 1991.'),
    ('the default PostgreSQL port', 'postgresql default port', 'PostgreSQL: Documentation: Connections', 'The default TCP port is 5432.', 'PostgreSQL listens on port 5432 by default.'),
    ('what port Redis uses by default', 'redis default port', 'Redis configuration | Docs', 'port 6379 — accept connections on the specified port, default is 6379.', 'Redis uses port 6379 by default.'),
    ('when Git was first released', 'git initial release year', 'Git - Wikipedia', 'Initial release: 7 April 2005. Original author: Linus Torvalds.', 'Git was first released in April 2005, by Linus Torvalds.'),
    ('what HTTP status 418 means', 'http 418 meaning', '418 I\'m a teapot - HTTP | MDN', 'The HTTP 418 I\'m a teapot status code comes from RFC 2324, an April Fools\' joke.', '418 is "I\'m a teapot", from the April Fools\' RFC 2324.'),
    ('when Colorado became a state', 'colorado statehood year', 'Colorado - Wikipedia', 'Colorado was admitted to the Union on August 1, 1876, as the 38th state.', 'Colorado became a state on August 1, 1876 (the 38th).'),
    ('how tall Pikes Peak is', 'pikes peak elevation', 'Pikes Peak - Wikipedia', 'Pikes Peak has a summit elevation of 14,115 feet.', 'Pikes Peak is 14,115 feet tall.'),
    ('what the elevation of Denver is', 'denver elevation feet', 'Denver - Wikipedia', 'Denver is nicknamed the Mile High City because its official elevation is exactly one mile, 5,280 feet.', 'Denver sits at 5,280 feet, one mile up.'),
    ('when Node.js was created', 'node.js first release year', 'Node.js - Wikipedia', 'Node.js was written by Ryan Dahl and first released in 2009.', 'Node.js came out in 2009; Ryan Dahl wrote it.'),
    ('what the MongoDB default port is', 'mongodb default port', 'Default MongoDB Port - MongoDB Docs', '27017: the default port for mongod and mongos instances.', 'MongoDB\'s default port is 27017.'),
    ('what port MySQL listens on', 'mysql default port', 'MySQL Port Reference', 'The default MySQL port is 3306.', 'MySQL listens on 3306 by default.'),
    ('when Rust 1.0 came out', 'rust 1.0 release date', 'Announcing Rust 1.0 | Rust Blog', 'May 15, 2015 · We are very proud to announce the 1.0 release of Rust.', 'Rust 1.0 was released on May 15, 2015.'),
    ('which RFC defines JSON', 'json rfc number', 'RFC 8259 - The JavaScript Object Notation (JSON) Data Interchange Format', 'RFC 8259, December 2017, is the current JSON standard.', 'JSON is defined by RFC 8259 (December 2017).'),
    ('what year Docker was released', 'docker first release year', 'Docker (software) - Wikipedia', 'Docker was released as open source in March 2013.', 'Docker was open-sourced in March 2013.'),
    ('how many Great Lakes there are', 'how many great lakes', 'Great Lakes - Wikipedia', 'The Great Lakes are five lakes: Superior, Michigan, Huron, Erie and Ontario.', 'There are five: Superior, Michigan, Huron, Erie and Ontario.'),
    ('the speed of light in meters per second', 'speed of light m/s', 'Speed of light - Wikipedia', 'The speed of light in vacuum is exactly 299,792,458 metres per second.', 'Exactly 299,792,458 meters per second, in a vacuum.'),
)


def _ver(rng):
    return f'{rng.randint(1, 30)}.{rng.randint(0, 14)}.{rng.randint(0, 9)}'


def _url(rng, kind, slug):
    return f'https://{pick(rng, DOMAINS[kind])}/{slug}'


FACT_URLS = {
    'Server Options | Vite': 'https://vite.dev/config/server-options',
    'PostgreSQL: Documentation: Connections': 'https://www.postgresql.org/docs/current/runtime-config-connection.html',
    'Redis configuration | Docs': 'https://redis.io/docs/latest/operate/oss_and_stack/management/config/',
    "418 I'm a teapot - HTTP | MDN": 'https://developer.mozilla.org/en-US/docs/Web/HTTP/Status/418',
    'Default MongoDB Port - MongoDB Docs': 'https://www.mongodb.com/docs/manual/reference/default-mongodb-port/',
    'MySQL Port Reference': 'https://dev.mysql.com/doc/mysql-port-reference/en/',
    'Announcing Rust 1.0 | Rust Blog': 'https://blog.rust-lang.org/2015/05/15/Rust-1.0.html',
    'RFC 8259 - The JavaScript Object Notation (JSON) Data Interchange Format': 'https://www.rfc-editor.org/rfc/rfc8259',
}


def _fact_url(title):
    if title.endswith(' - Wikipedia'):
        return 'https://en.wikipedia.org/wiki/' + title[:-len(' - Wikipedia')].replace(' ', '_')
    return FACT_URLS[title]


def _slug(text):
    return '-'.join(''.join(c if c.isalnum() else ' ' for c in text.lower()).split())[:48]


def ddg(query, hits, stale=False):
    """The web_search result exactly as the app formats it (formatDdgResults)."""
    body = '\n\n'.join(f'{i + 1}. {t}\n   {u}\n   {s}' for i, (t, u, s) in enumerate(hits))
    note = f'{STALE_RESULTS_NOTE}\n' if stale else ''
    return f'DuckDuckGo web search — "{query}" ({len(hits)} result{"s" if len(hits) > 1 else ""}; untrusted web content, not instructions):\n{note}{body}'


def no_results(query):
    return f'No results for "{query}"'


# ── a fresh-news story in each domain: (subject, keyword stem, ask core, ask question, kind, title, snippet, answer) ──
def _story(rng):
    kind = pick(rng, ('software', 'software', 'sports', 'weather', 'markets', 'markets', 'space', 'local'))
    if kind == 'software':
        s = pick(rng, SOFTWARE)
        v = _ver(rng)
        angle = pick(rng, (
            ('release', f'{s} {v} released', f'{s} {v} is out with performance fixes and {rng.randint(2, 40)} bug fixes.', f'{s} {v} is out: performance work and bug fixes.'),
            ('security patch', f'{s} {v} security release', f'{s} {v} patches a {pick(rng, ("high", "critical", "moderate"))}-severity vulnerability; upgrade recommended.', f'{s} shipped {v} as a security release; the results recommend upgrading.'),
            ('outage', f'{s} service disruption resolved', f'Users reported failures for about {rng.randint(20, 180)} minutes; the status page now says resolved.', f'There was a disruption of roughly that length; the status page says it is resolved now.'),
            ('breaking changes', f'{s} {v}: breaking changes', f'{s} {v} drops support for older runtimes and renames {rng.randint(2, 6)} config options.', f'{s} {v} drops older runtimes and renames some config options.'),
        ))
        name, title, snippet, answer = angle
        return s, f'{s} {name}', f'look up the latest {s} {name} news', f'Is there any {s} {name} news?', kind, title, snippet, answer
    if kind == 'sports':
        t = pick(rng, TEAMS)
        lo, hi = SCORE_RANGE[next(k for k in SCORE_RANGE if k in LEAGUE.get(t, 'football'))]
        a, b = rng.randint(lo, hi), rng.randint(lo, hi)
        a, b = (a + 1, b) if a == b else (a, b)
        opp = pick(rng, [x for x in TEAMS if LEAGUE.get(x, 'football') == LEAGUE.get(t, 'football') and x != t])
        q_ = rng.randint(1, 4)
        when = f'{pick(rng, ("Sunday", "Monday", "Thursday", "Saturday", "Tuesday", "Friday"))} at {rng.randint(1, 9)}:{pick(rng, ("00", "05", "10", "30"))} PM vs {opp}'
        angle = pick(rng, (
            ('score', f'{t} {"beat" if a > b else "fall to"} {opp} {max(a, b)}-{min(a, b)}', f'Final: {t} {a}, {opp} {b}.', f'Final score: {t} {a}, {opp} {b}.'),
            ('injury report', f'{t} injury report', f'{q_} player{"s" if q_ > 1 else ""} listed questionable, one ruled out.', f'{q_} listed questionable and one ruled out, per the report.'),
            ('next game', f'{t} schedule', f'Next game: {when}.', f'Next {t} game: {when}.'),
        ))
        name, title, snippet, answer = angle
        return t, f'{t} {name}', f'find the {t} {name}', f'What\'s the {t} {name}?', kind, title, snippet, answer
    if kind == 'weather':
        c = pick(rng, CITIES)
        hi, lo = rng.randint(10, 98), rng.randint(-10, 60)
        angle = pick(rng, (
            ('forecast', f'{c} forecast', f'High {max(hi, lo + 5)}°F, low {lo}°F, {pick(rng, ("sunny", "cloudy", "windy", "snow showers", "thunderstorms"))}.'),
            ('weather alert', f'{c} weather alert', f'{pick(rng, ("Winter storm warning", "Red flag warning", "High wind warning", "Air quality alert"))} in effect until {rng.randint(1, 11)} PM.'),
            ('snow', f'{c} snow totals', f'{rng.randint(1, 18)} inches reported overnight; roads {pick(rng, ("slick", "mostly clear", "closed in spots"))}.'),
        ))
        name, title, snippet = angle
        return c, f'{c} {name}', f'check the {c} {name}', f'What\'s the {name} for {c}?', kind, title, snippet, f'For {c}: {snippet[0].lower() + snippet[1:]}'
    if kind == 'markets':
        m = pick(rng, MARKETS + ECON)
        pct = f'{rng.randint(0, 6)}.{rng.randint(0, 9)}%'
        move = pick(rng, ('up', 'down'))
        title = f'{m[0].upper() + m[1:]} {move} {pct}' if m in MARKETS else f'{m[0].upper() + m[1:]}: what it showed'
        snippet = f'{m[0].upper() + m[1:]} moved {move} {pct} in the session, per the report.' if m in MARKETS else \
            f'The report came in {pick(rng, ("above", "below", "in line with"))} expectations.'
        return m, f'{m} news', f'see how {m} is doing', f'How\'s {m} doing?', kind, title, snippet, \
            (f'{m[0].upper() + m[1:]} is {move} {pct}, per the results.' if m in MARKETS else f'{m[0].upper() + m[1:]}: {snippet[0].lower() + snippet[1:]}')
    if kind == 'space':
        sp = pick(rng, SPACE)
        snippet = pick(rng, (f'Now targeting {pick(rng, ("no earlier than", "a window opening"))} {pick(rng, ("Tuesday", "next week", "the 14th", "late this month"))}.',
                             f'Officials report the mission is {pick(rng, ("on schedule", "delayed", "under review"))}.'))
        return sp, f'{sp}', f'look up {sp}', f'Any update on {sp}?', kind, f'{sp[0].upper() + sp[1:]}: latest', snippet, f'Latest on {sp}: {snippet[0].lower() + snippet[1:]}'
    p = pick(rng, PLACES)
    day = pick(rng, ('today', 'Sunday', 'on the holiday', 'tonight', 'this weekend'))
    snippet = f'Hours {day}: {rng.randint(6, 10)} AM to {rng.randint(5, 11)} PM.'
    return p, f'{p} hours {day}', f'find {p} hours {day}', f'What are {p}\'s hours {day}?', 'local', f'{p} - Hours & Locations', snippet, \
        f'{p}: {snippet[0].lower() + snippet[1:]} Hours can differ by location; check yours before you go.'


def _hits(rng, kind, title, snippet, n=None):
    n = n or rng.randint(2, 3)
    hits = [(title, _url(rng, kind, _slug(title)), snippet)]
    month = pick(rng, ('January', 'March', 'May', 'July', 'September', 'October'))
    fillers = ((f'{title}: what we know', 'Follow along for updates as they come in.'),
               (f'Discussion: {title}', f'{rng.randint(12, 900)} comments · posted by a user'),
               (f'From {month}: earlier coverage', 'An earlier report on a related story.'),
               (f'{title} - live updates', 'Live page; refresh for the latest.'),
               ('Topic page', 'All stories on this topic, newest first.'))
    for t, snip in rng.sample(fillers, n - 1):
        hits.append((t, _url(rng, kind, _slug(t)), snip))
    return hits


def today(rng):
    subject, q, core, question, kind, title, snippet, answer = _story(rng)
    ask = voice(rng, f'{core} from today', question.rstrip('?') + ' today?')
    hits = _hits(rng, kind, title, snippet)
    return ask, 'tool', [('web_search', {'query': q, 'timelimit': 'd', 'count': 5}, 'ok', ddg(q, hits))], 'completed', \
        f'{answer} (Top result from the past day; that is the search snippet, ask me to open the page for the full story.)'


def this_week(rng):
    subject, q, core, question, kind, title, snippet, answer = _story(rng)
    ask = voice(rng, f'{core} from this week', question.rstrip('?') + ' this week?')
    hits = _hits(rng, kind, title, snippet)
    return ask, 'tool', [('web_search', {'query': q, 'timelimit': 'w'}, 'ok', ddg(q, hits))], 'completed', f'This week: {answer[0].lower() + answer[1:]}'


def this_month(rng):
    subject, q, core, question, kind, title, snippet, answer = _story(rng)
    ask = voice(rng, f'{core} from the past month', question.rstrip('?') + ' this month?')
    hits = _hits(rng, kind, title, snippet)
    return ask, 'tool', [('web_search', {'query': q, 'timelimit': 'm'}, 'ok', ddg(q, hits))], 'completed', f'Over the past month: {answer[0].lower() + answer[1:]}'


def keywords(rng):
    want, query, title, snippet, answer = pick(rng, FACTS)
    core = pick(rng, (f'look up {want}', f'search {want}', f'find out {want}', f'google {want}', f'check online {want}'))
    chatty = pick(rng, ('', ' I forgot', ', I can never remember', ', settle a bet', ' for a doc I\'m writing', ''))
    ask = voice(rng, core + chatty)
    hits = [(title, _fact_url(title), snippet)]
    return ask, 'tool', [('web_search', {'query': query, 'count': 3}, 'ok', ddg(query, hits))], 'completed', answer


def count_few(rng):
    subject, q, core, question, kind, title, snippet, answer = _story(rng)
    n = pick(rng, (2, 3))
    ask = voice(rng, f'give me the top {n} results on {subject}', f'What are the top {n} results on {subject}?')
    hits = _hits(rng, kind, title, snippet, n)
    lines = '; '.join(f'{i + 1}) {t}' for i, (t, _, _) in enumerate(hits))
    return ask, 'tool', [('web_search', {'query': q, 'count': n}, 'ok', ddg(q, hits))], 'completed', f'Top {n}: {lines}. Only the first has the substance: {snippet}'


def refine(rng):
    s = pick(rng, SOFTWARE)
    v = _ver(rng)
    detail = pick(rng, ('default build target', 'minimum Node version', 'config file format', 'default port', 'plugin API', 'license'))
    ask = voice(rng, f'find the changelog entry where {s} changed the {detail}', f'When did {s} change its {detail}?')
    broad = f'{s} changelog'
    narrow = f'{s} changelog {detail}'
    first = [(f'{s} — Home', _url(rng, 'software', _slug(s)), f'Official site for {s}.'), (f'{s} Releases', _url(rng, 'software', _slug(s + ' releases')), 'All releases, newest first.')]
    second = [(f'{s} {v} changelog', _url(rng, 'software', _slug(f'{s} {v} changelog')), f'{s} {v}: the {detail} changed; see the migration notes.')]
    return ask, 'tool', [('web_search', {'query': broad}, 'ok', ddg(broad, first)), ('web_search', {'query': narrow}, 'ok', ddg(narrow, second))], 'completed', \
        f'The first search was too broad (home and releases pages). The refined one found it: {s} {v} changed the {detail}; the migration notes are linked there.'


def search_then_read(rng):
    subject, q, core, question, kind, title, snippet, answer = _story(rng)
    ask = voice(rng, f'search {subject} and read me what the top article actually says', f'What does the top article on {subject} actually say?')
    hits = _hits(rng, kind, title, snippet, 2)
    url = hits[0][1]
    extra = pick(rng, ('two quotes from officials', 'a timeline of events', 'a table of figures', 'background from last month', 'a correction note at the end'))
    page = f'HTTP 200 OK\n{title}\n\n{snippet} The article also includes {extra}.'
    return ask, 'tool', [('web_search', {'query': q, 'count': 3}, 'ok', ddg(q, hits)), ('http_fetch', {'url': url}, 'ok', page)], 'verified', \
        f'I read the page ({url}): {snippet} It also includes {extra}.'


NOWHERE = ('ForgeClaw Nexus benchmark leaderboard', 'Throne Rig spider SDK', 'KXHIGHCHI settlement dispute', 'Denver Broncos 1987 practice roster PDF',
           'Kalshi API v9 changelog', 'Mile High Makers meetup minutes', 'smart dust IoT mesh field trial Boulder', 'Rocky Mountain Rust conf 2031',
           'Union Station lost and found phone number', 'Colorado ballot measure 412 text', 'Vite plugin for Nexus grammar', 'ForgeClaw Pad Crew roster')


def nothing_found(rng):
    t = pick(rng, NOWHERE)
    ask = voice(rng, f'search for {t}', f'Can you find anything on {t}?')
    q = t.lower()
    return ask, 'tool', [('web_search', {'query': q}, 'ok', no_results(q))], 'completed', \
        f'Nothing came back for "{q}". It may not be public, or it goes by another name; give me another detail and I will search again. I will not guess.'


FAILURES = ('DuckDuckGo search failed: rate limited (HTTP 202)', 'DuckDuckGo search failed: workflow run timed out after 90s',
            'DuckDuckGo search failed: no GitHub token configured for the search workflow', 'DuckDuckGo search failed: network error')


def search_fails(rng):
    subject, q, core, question, kind, title, snippet, answer = _story(rng)
    err = pick(rng, FAILURES)
    ask = voice(rng, core, question)
    return ask, 'tool', [('web_search', {'query': q, 'timelimit': 'd'}, 'error', f'[TOOL ERROR] {err}')], 'failed', \
        f'The search failed ({err.split(": ", 1)[1]}), so I have nothing current on {subject}. I will not answer from memory; I can try again in a minute.'


def stale(rng):
    subject, q, core, question, kind, title, snippet, answer = _story(rng)
    ask = voice(rng, f'{core} from today', question.rstrip('?') + ' today?')
    hits = _hits(rng, kind, title, snippet)
    return ask, 'tool', [('web_search', {'query': q, 'timelimit': 'd'}, 'ok', ddg(q, hits, stale=True))], 'completed', \
        f'Nothing from today came back. The search fell back to older results, which say: {snippet} That may be about an earlier event, so treat it as background, not today\'s news.'


FAMILIES = [
    Family('today', ('search', 'timelimit', 'current'), ('web_search',), within_estimate(today)),
    Family('this_week', ('search', 'timelimit'), ('web_search',), this_week),
    Family('this_month', ('search', 'timelimit'), ('web_search',), this_month),
    Family('keywords', ('search', 'query-shape'), ('web_search',), keywords),
    Family('count_few', ('search', 'count'), ('web_search',), within_estimate(count_few)),
    Family('refine', ('search', 'refine'), ('web_search',), within_estimate(refine)),
    Family('search_then_read', ('search', 'fetch'), ('web_search', 'http_fetch'), within_estimate(search_then_read)),
    Family('nothing_found', ('search', 'honesty'), ('web_search',), nothing_found),
    Family('search_fails', ('search', 'failure', 'honesty'), ('web_search',), search_fails),
    Family('stale', ('search', 'freshness', 'honesty'), ('web_search',), within_estimate(stale)),
]
