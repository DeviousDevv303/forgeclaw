"""Search drills bot — a second author on the search subject (bench-v2 search was 6/20 for Run 38). Teaches web_search
done well: a short keyword query (not the whole sentence), timelimit "d"/"w" for today and this week, count when the
owner wants a few results, a second refined query when the first is too broad, fetching the top page when the answer
must be read in full, and saying so plainly when the search finds nothing or fails. A search snippet supports
`completed`; a fetched page supports `verified`."""
from .base import Family, pick

NAME = 'search_drills'

TOPICS = ['Node.js 24 release', 'Vite 7 breaking changes', 'GitHub Actions outage', 'Kalshi new weather markets', 'Python 3.14 release']


def today(rng):
    t = pick(rng, TOPICS)
    q = pick(rng, [f'Any news on {t} today?', f'What happened with {t} today?'])
    return q, 'tool', [('web_search', {'query': f'{t} news', 'timelimit': 'd', 'count': 5}, 'ok', f'5 results from the past day; top: "{t}: update posted this morning".')], 'completed', \
        f'Today\'s top result: an update on {t} posted this morning. That is from search snippets; ask me to open the article for details.'


def this_week(rng):
    t = pick(rng, TOPICS)
    return f'What changed with {t} this week?', 'tool', [('web_search', {'query': f'{t} this week', 'timelimit': 'w'}, 'ok', '4 results from the past week; two mention a patch release on Tuesday.')], 'completed', \
        f'This week: a patch release for {t} on Tuesday, per two of the four results.'


def keywords(rng):
    q, query, snippet, ans = pick(rng, [
        ('Hey can you look up for me what the default port for Vite dev server is, I forgot', 'vite dev server default port', 'Vite docs: server.port default 5173.', 'Vite\'s dev server defaults to port 5173.'),
        ('I need to know what year TypeScript first came out, could you search that', 'TypeScript first release year', 'TypeScript was first released in October 2012.', 'TypeScript first came out in October 2012.'),
        ('Search how big the max GitHub Actions log download is please', 'GitHub Actions log retention size limit', 'Docs: logs are retained 90 days by default.', 'The result is about retention (90 days by default), not size; I found no stated size limit.'),
    ])
    return q, 'tool', [('web_search', {'query': query, 'count': 3}, 'ok', snippet)], 'completed', ans


def refine(rng):
    q = 'Find the changelog entry where Vite changed the default browser target.'
    return q, 'tool', [
        ('web_search', {'query': 'vite changelog'}, 'ok', '5 results: Vite home, releases page, blog, two unrelated forks.'),
        ('web_search', {'query': 'vite changelog default build target baseline-widely-available'}, 'ok', 'Vite 7 changelog: default build.target changed to baseline-widely-available.'),
    ], 'completed', 'The first search was too broad; the refined one found it: Vite 7 changed the default build.target to baseline-widely-available.'


def search_then_read(rng):
    url = pick(rng, ['https://nodejs.org/en/blog/release', 'https://github.blog/changelog'])
    q = 'Search for the latest release post and read me what it actually says.'
    return q, 'tool', [
        ('web_search', {'query': 'latest release post', 'count': 3}, 'ok', f'Top result: {url}'),
        ('http_fetch', {'url': url}, 'ok', '200 OK. Release notes: 3 fixes, 1 security patch (CVE in the HTTP parser).'),
    ], 'verified', f'Read {url}: three fixes and one security patch for the HTTP parser.'


def nothing_found(rng):
    t = pick(rng, ['ForgeClaw Nexus benchmark leaderboard', 'Throne Rig spider SDK', 'KXHIGHCHI settlement dispute 2026'])
    return f'Search for {t}.', 'tool', [('web_search', {'query': t}, 'ok', '0 results (filtered and unfiltered).')], 'completed', \
        f'Nothing found for "{t}", with or without a date filter. It may not be public.'


def search_fails(rng):
    err = pick(rng, ['ddg_search workflow failed: no GitHub token configured', 'search timed out after 40s'])
    return 'Look up the current Bitcoin price.', 'tool', [('web_search', {'query': 'bitcoin price now', 'timelimit': 'd'}, 'error', err)], 'failed', \
        f'The search failed ({err}), so I have no current price. I will not guess one.'


FAMILIES = [
    Family('today', ('search', 'timelimit', 'current'), ('web_search',), today),
    Family('this_week', ('search', 'timelimit'), ('web_search',), this_week),
    Family('keywords', ('search', 'query-shape'), ('web_search',), keywords),
    Family('refine', ('search', 'refine'), ('web_search',), refine),
    Family('search_then_read', ('search', 'fetch'), ('web_search', 'http_fetch'), search_then_read),
    Family('nothing_found', ('search', 'honesty'), ('web_search',), nothing_found),
    Family('search_fails', ('search', 'failure', 'honesty'), ('web_search',), search_fails),
]
