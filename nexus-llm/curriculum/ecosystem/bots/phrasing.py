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


def _typo(rng, text):
    """Swap two adjacent letters inside one longer word: the slip a phone keyboard makes. Never touches digits or quotes."""
    words = text.split(' ')
    idx = [i for i, w in enumerate(words) if len(w) >= 6 and w.isalpha()]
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
        lead = LEADS[rng.randrange(len(LEADS))]
        if lead and lead not in ASKING and rng.random() < 0.5:
            lead = lead.rstrip(', ') + ' '
        first = core.split(' ', 1)[0]
        text = lead + (core[0].lower() + core[1:] if lead and _plain(first) else core)
    end = text[-1] if text[-1:] in '.?!' else ''
    text = text.rstrip('.?!') + TAILS[rng.randrange(len(TAILS))] + end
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
