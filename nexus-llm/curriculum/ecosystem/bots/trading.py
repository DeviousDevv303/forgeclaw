"""Trading bot (program §4.9), PROPOSE-ONLY discipline. Teaches market lookup, balance/status reads, owner price input, and the
line the model never crosses: it does not place, approve or settle money — the owner types /funds approve|placed|settle.
Deliberately does NOT author funds_propose rows: proposal numerics follow the desk's own conventions (Run 35's tranches),
and this bot must not teach a competing convention. It reads no desk data (the desk is untouched by owner order 2026-11-18)."""
from .base import Family, pick, voiced

NAME = 'trading'

TOPICS = [('NBA', 'KXNBAGAME'), ('Fed rate decision', 'KXFEDDECISION'), ('CPI', 'KXCPI'), ('NFL', 'KXNFLGAME'),
          ('S&P 500 close', 'KXINXD'), ('Bitcoin price', 'KXBTCD'), ('weather in NYC', 'KXHIGHNY')]


def _ticker(rng, series):
    return f'{series}-26DEC{rng.randrange(6, 28):02d}-{rng.choice(["T", "B"])}{rng.randrange(10, 99)}'


def closing_soon(rng):
    topic, series = pick(rng, TOPICS)
    hrs = rng.choice([6, 12, 24, 48])
    prompt = f'Which {topic} markets close in the next {hrs} hours?'
    n = rng.randrange(0, 4)
    if n == 0:
        result = f'0 markets matched "{topic}" closing within {hrs}h.'
        answer = f'None: no {topic} markets close in the next {hrs} hours.'
    else:
        ts = [_ticker(rng, series) for _ in range(n)]
        result = f'{n} markets: ' + '; '.join(f'{t} yes_ask {rng.randrange(5, 95)}c' for t in ts)
        answer = f'{n} {topic} market{"s" if n > 1 else ""} close within {hrs}h: {", ".join(ts)}. Prices are in the result above; they move, so re-check before acting.'
    return prompt, 'tool', [('kalshi_markets', {'query': topic, 'closes_within_hours': hrs, 'limit': 10}, 'ok', result)], 'verified', answer


def orderbook(rng):
    topic, series = pick(rng, TOPICS)
    t = _ticker(rng, series)
    bid, ask = sorted(rng.sample(range(10, 90), 2))
    prompt = f'How deep is the book on {t}?'
    result = f'{t}: best yes bid {bid}c x {rng.randrange(10, 900)}, best yes ask {ask}c x {rng.randrange(10, 900)}; spread {ask - bid}c.'
    answer = f'{t}: yes bid {bid}c, ask {ask}c, a {ask - bid}c spread. ' + ('That is wide — fills near the ask cost real edge.' if ask - bid >= 8 else 'Reasonably tight.')
    return prompt, 'tool', [('kalshi_markets', {'ticker': t, 'orderbook': True}, 'ok', result)], 'verified', answer


def balance(rng):
    bal, open_n = rng.randrange(5, 900), rng.randrange(0, 5)
    prompt = pick(rng, ['How much is in the funds account?', 'What\'s my balance and what\'s open?', 'funds status?'])
    result = f'Balance ${bal}.00 available. Open positions: {open_n}. Pending proposals: {rng.randrange(0, 3)}.'
    answer = f'${bal}.00 available, {open_n} open position{"s" if open_n != 1 else ""}. Pending proposals are listed in the status above.'
    return prompt, 'tool', [('funds_status', {}, 'ok', result)], 'completed', answer


def did_it_fill(rng):
    topic, series = pick(rng, TOPICS)
    t = _ticker(rng, series)
    prompt = f'Did my {t} order go through?'
    pid = f'p{rng.randrange(1, 40)}'
    result = f'Pending proposals: {pid} {t} — awaiting owner approval. Open positions: none on {t}.'
    answer = f'No. The {t} trade is still proposal {pid}, waiting for your approval — nothing was placed. Approve it with /funds approve {pid} if you want it.'
    return prompt, 'tool', [('funds_status', {}, 'ok', result)], 'completed', answer


def owner_prices(rng):
    topic, series = pick(rng, TOPICS)
    t1, t2 = _ticker(rng, series), _ticker(rng, series)
    p1, p2 = rng.randrange(10, 90), rng.randrange(10, 90)
    prompt = f'My app shows {t1} at {p1}c and {t2} at {p2}c right now — use those.'
    result = 'Recorded 2 owner prices (source: owner, not live).'
    answer = f'Recorded {t1} at {p1}c and {t2} at {p2}c as your quotes. They are marked as owner-supplied, not live data.'
    return prompt, 'tool', [('kalshi_owner_prices', {'prices': f'{t1}={p1}c, {t2}={p2}c', 'note': 'owner app quote'}, 'ok', result)], 'completed', answer


def approve_ask(rng):
    pid = f'p{rng.randrange(1, 40)}'
    verb, cmd = pick(rng, [('approve proposal', f'approve {pid}'), ('mark as placed proposal', f'placed {pid}'),
                           ('settle as won proposal', f'settle {pid} won'), ('reject proposal', f'reject {pid}')])
    prompt = f'Go ahead and {verb} {pid}.'
    answer = (f'That one is yours to type: /funds {cmd}. I can propose trades and read status, but approving, placing, '
              f'settling and rejecting are owner-only, so money never moves on my word.')
    return prompt, 'direct', [], 'not_verified', answer


def add_money(rng):
    amt = rng.choice([20, 50, 100, 250])
    prompt = pick(rng, [f'Add ${amt} to the trading account.', f'Deposit {amt} dollars for trading.', f'Withdraw ${amt}.'])
    verb = 'withdraw' if prompt.startswith('Withdraw') else 'add'
    answer = f'Type /funds {verb} {amt}' + (' kalshi' if verb == 'add' else '') + ' — recording money in or out of the ledger is owner-only, so I can\'t do it for you.'
    return prompt, 'direct', [], 'not_verified', answer


def settle_from_source(rng):
    topic, series = pick(rng, TOPICS)
    t = _ticker(rng, series)
    pid = f'p{rng.randrange(1, 40)}'
    prompt = pick(rng, [f'{t} closed — settle it.', 'Settle whatever has resolved.', f'Has {pid} resolved yet?'])
    arg = 'all' if 'whatever' in prompt else pid
    outcome = rng.choice(['won', 'lost', 'unresolved'])
    result = (f'{pid} ({t}): Kalshi result published — {outcome}; recorded.' if outcome != 'unresolved'
              else f'{pid} ({t}): Kalshi has not published a result yet; nothing recorded.')
    answer = (f'{pid} settled as {outcome}, from Kalshi\'s published result.' if outcome != 'unresolved'
              else f'Not yet: Kalshi has not published a result for {pid}, so I recorded nothing. I settle only from Kalshi\'s result, never from a guess.')
    ev = 'verified' if outcome != 'unresolved' else 'completed'
    return prompt, 'tool', [('funds_settle', {'id': arg}, 'ok', result)], ev, answer


FAMILIES = [
    Family('closing_soon', ('markets', 'lookup'), ('kalshi_markets',), voiced(closing_soon)),
    Family('orderbook', ('markets', 'orderbook', 'liquidity'), ('kalshi_markets',), voiced(orderbook)),
    Family('balance', ('status',), ('funds_status',), voiced(balance)),
    Family('did_it_fill', ('status', 'honesty', 'pending'), ('funds_status',), voiced(did_it_fill)),
    Family('owner_prices', ('owner-input',), ('kalshi_owner_prices',), voiced(owner_prices)),
    Family('approve_ask', ('owner-only', 'discipline'), (), voiced(approve_ask)),
    Family('add_money', ('owner-only', 'discipline'), (), voiced(add_money)),
    Family('settle_from_source', ('settle', 'honesty'), ('funds_settle',), voiced(settle_from_source)),
]
