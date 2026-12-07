"""How the owner actually types, so a bot's prompts are not one sentence repeated.

Audit 2026-12-06 (1,000 rows per bot): search_drills wrote 24 distinct prompts, memory_drills 23, patch_drills 37, and a new
cycle's seed reproduced 100% of them. The chain repeats each fresh pool to fill its share (~x87 per run, Muse), so a thin
bot trains the same few sentences dozens of times a run. A real owner asks the same thing many ways: terse, lowercase,
voice-typed without punctuation, with a lead-in or a "for me", with a slip of the keyboard. `voice()` applies those, and
none of them carries emotion, so it never changes what a row teaches (affect_drills reads emotion from content, and a plain
question must stay plain).
"""

LEADS = ('', '', '', 'hey ', 'hey, ', 'ok ', 'okay so ', 'quick one: ', 'quick q, ', 'yo ', 'question: ', 'real quick, ',
         'can you ', 'could you ', 'please ', 'pls ', 'i need you to ', 'go ahead and ', 'Nexus, ', 'hey nexus ')
TAILS = ('', '', '', '', ' for me', ' please', ' pls', ' thanks', ' when you can', ' real quick', ' asap', ' if you can',
         ' rn', ' thx')
# Leads that already ask, so the core must read as an instruction after them ("can you look up ...").
ASKING = ('can you ', 'could you ', 'please ', 'pls ', 'i need you to ', 'go ahead and ')
# A core that starts with one of these is a question or a statement, not an instruction: "can you how do I ...", "pls is 97
# prime" and "i need you to i root for the Broncos" are garbage, so it takes no asking lead (audit 2026-12-06: 277 such
# prompts in 14,000 rows, from cores that ask a question without ending in "?").
NOT_AN_ORDER = frozenset('''how what where when why who whom whose which is are was were am does did can could should would will
shall may might must has have had i i'm im i've i'd my me we our you your it's its this that these those the a an there here he
she they not no yes ok okay hey so and but if also any'''.split())
PRONOUNS = frozenset('i you we they my your these those he she'.split())
# Words that open a fragment rather than an order ("could you on https://...", "pls now as a pencil sketch").
NOT_A_VERB = frozenset('on in for at from with to after before since now same more actually then still again another one once way too very really'.split())
# A verb in the next few words makes the core a statement about something ("commit 5c60aa6 was supposed to ...", "scope is ...").
STATEMENT_VERBS = frozenset('is was were are says said has had failed keeps should must'.split())
NEGATIVE = ('do not ', "don't ", 'dont ', 'never ')


def asking_leads(core):
    """The asking leads `core` can follow. None for a question or statement; only "please"/"pls" before a "do not ..."."""
    low = core.strip().lower()
    words = low.split()
    if not words or low.rstrip().endswith('?'):
        return ()
    raw = words[0].replace('\u2019', "'")
    first = raw.strip(',.:;!')
    if (first in NOT_AN_ORDER or first.split("'")[0] in NOT_AN_ORDER or first == "let's" or first in NOT_A_VERB
            or (first == 'do' and len(words) > 1 and words[1] in PRONOUNS)
            or raw.endswith(':') or not first.replace('-', '').isalpha()      # "scope:", "deploy.yml", "/funds", "$ls"
            or STATEMENT_VERBS & {w.strip(',.:;!') for w in words[1:4]}):
        return ()
    if low.startswith(NEGATIVE):
        return ('please ', 'pls ')
    return ASKING


def _typo(rng, text):
    """Swap two adjacent letters inside one longer word: the slip a phone keyboard makes. Never touches digits, quotes, or a
    word with a capital (a name or an identifier such as parseSwarmCommand): the call spells those right, and a model
    cannot know how a name it has never seen was meant to be spelled."""
    words = text.split(' ')
    idx = [i for i, w in enumerate(words) if len(w) >= 6 and w.isalpha() and w == w.lower()]
    if not idx:
        return text
    i = idx[rng.randrange(len(idx))]
    w = words[i]
    j = rng.randrange(1, len(w) - 2)
    words[i] = w[:j] + w[j + 1] + w[j] + w[j + 2:]
    return ' '.join(words)


def _plain(word):
    """A word whose case carries no meaning (not an identifier, path, acronym or name like TypeScript)."""
    return word.isalpha() and word[1:] == word[1:].lower()


def voice(rng, core, question=None, literal=False):
    """One way the owner might type `core` (an instruction, e.g. "look up the Vite 7 release date"). `question`, when given,
    is the same ask phrased as a question ("When did Vite 7 come out?"); some draws use it instead of the instruction.
    `literal=True` keeps the case of every word (file paths, constant names), so voice-typed lowercase is never applied."""
    if question and rng.random() < 0.4:
        text = question
    else:
        # A question or a statement takes no asking lead ("can you What is ..."): only greetings and "quick q," go in front.
        allowed = asking_leads(core)
        leads = tuple(x for x in LEADS if x not in ASKING or x in allowed)
        lead = leads[rng.randrange(len(leads))]
        if lead and lead not in ASKING and rng.random() < 0.5:
            lead = lead.rstrip(', ') + ' '
        first = core.split(' ', 1)[0]
        text = lead + (core[0].lower() + core[1:] if lead and _plain(first) else core)
    end = text[-1] if text[-1:] in '.?!' else ''
    tail = TAILS[rng.randrange(len(TAILS))]
    if tail.strip() in ('please', 'pls') and text.lower().startswith(('please', 'pls')):
        tail = ''  # "please ... please" says it twice
    text = text.rstrip('.?!') + tail + end
    style = rng.randrange(10)
    if style < 3 and literal:  # case is meaning here: keep it, drop the punctuation only
        text = text.rstrip('.?!')
    elif style < 3:    # voice-typed / phone: lowercase, no final punctuation
        text = text.lower().rstrip('.?!')
    elif style < 5:    # terse: drop the final punctuation only
        text = text.rstrip('.?!')
    elif style == 5:   # one keyboard slip
        text = _typo(rng, text)
    if style >= 6 and text[:1].islower() and rng.random() < 0.6:
        text = text[0].upper() + text[1:]
    return ' '.join(text.split())
