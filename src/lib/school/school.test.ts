// @vitest-environment jsdom
// School tab logic: generators (answers re-derived independently from the prompt text), the adaptive level
// rule, content-pack validation, stats persistence, and the one-time profile choice.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { applyAnswer, CLIMB_STREAK, EASE_MISSES, freshStats, hasContent, maxLevelFor, nextQuestion } from './engine'
import { generateMath } from './math'
import { loadPacks, normalizeSubject, parsePacks, pickPackQuestion, type LoadedPacks } from './packs'
import { loadProfile, PROFILE_KEY, ROSTER, saveProfile } from './profile'
import { getStats, loadBook, saveBook, STATS_KEY, withStats } from './stats'
import { seededRng } from './util'
import { SUBJECTS, type Question } from './types'

const optionText = (q: Question) => q.options[q.answer]

describe('math generators', () => {
  const seeds = Array.from({ length: 150 }, (_, i) => i + 1)
  for (const grade of [1, 4] as const) {
    for (let level = 1; level <= 5; level++) {
      it(`grade ${grade} level ${level}: well-formed questions, unique options, correct answer present`, () => {
        for (const seed of seeds) {
          const q = generateMath(grade, level, seededRng(seed * 7919 + level))
          expect(q.subject).toBe('math')
          expect(q.level).toBe(level)
          expect(q.options.length).toBeGreaterThanOrEqual(3)
          expect(q.options.length).toBeLessThanOrEqual(4)
          expect(new Set(q.options).size).toBe(q.options.length)
          expect(q.answer).toBeGreaterThanOrEqual(0)
          expect(q.answer).toBeLessThan(q.options.length)
          for (const o of q.options) expect(o).not.toMatch(/NaN|undefined|^-/)
        }
      })
    }
  }

  it('every arithmetic answer matches an independent calculation from the prompt text', () => {
    let checked = 0
    for (const grade of [1, 4] as const) {
      for (let level = 1; level <= 5; level++) {
        for (let seed = 1; seed <= 300; seed++) {
          const q = generateMath(grade, level, seededRng(seed * 31 + grade * 1000 + level))
          const got = optionText(q)
          let m: RegExpExecArray | null
          if ((m = /^(\d+) \+ (\d+) = \?$/.exec(q.prompt))) { expect(got).toBe(String(+m[1] + +m[2])); checked++ }
          else if ((m = /^(\d+) − (\d+) = \?$/.exec(q.prompt))) { expect(got).toBe(String(+m[1] - +m[2])); expect(+m[1] - +m[2]).toBeGreaterThanOrEqual(1); checked++ }
          else if ((m = /^(\d+) \+ \? = (\d+)$/.exec(q.prompt))) { expect(got).toBe(String(+m[2] - +m[1])); checked++ }
          else if ((m = /^(\d+) × (\d+) = \?$/.exec(q.prompt))) { expect(got).toBe(String(+m[1] * +m[2])); checked++ }
          else if ((m = /^(\d+) ÷ (\d+) = \?$/.exec(q.prompt))) {
            const a = +m[1], b = +m[2]
            expect(got).toBe(a % b === 0 ? String(a / b) : `${Math.floor(a / b)} R${a % b}`); checked++
          } else if ((m = /^A rectangle is (\d+) units long and (\d+) units wide\. What is its (area|perimeter)\?$/.exec(q.prompt))) {
            const [l, w] = [+m[1], +m[2]]
            expect(got).toBe(String(m[3] === 'area' ? l * w : 2 * (l + w))); checked++
          } else if ((m = /^A rectangle has an area of (\d+) square units\. It is (\d+) units long\. How wide is it\?$/.exec(q.prompt))) { expect(+got * +m[2]).toBe(+m[1]); checked++ }
          else if ((m = /^A rectangle has a perimeter of (\d+) units\. It is (\d+) units long\. How wide is it\?$/.exec(q.prompt))) { expect(2 * (+m[2] + +got)).toBe(+m[1]); checked++ }
          else if ((m = /^(\d+)\/(\d+) \+ (\d+)\/(\d+) = \?$/.exec(q.prompt))) { expect(got).toBe(`${+m[1] + +m[3]}/${m[2]}`); expect(m[2]).toBe(m[4]); expect(+m[1] + +m[3]).toBeLessThan(+m[2]); checked++ }
          else if ((m = /^(\d+)\/(\d+) = \?\/(\d+)$/.exec(q.prompt))) { const k = +m[3] / +m[2]; expect(Number.isInteger(k)).toBe(true); expect(+got).toBe(+m[1] * k); checked++ }
          else if ((m = /^Which fraction is bigger: (\d+)\/(\d+) or (\d+)\/(\d+)\?$/.exec(q.prompt))) { expect(got).toBe(`${Math.max(+m[1], +m[3])}/${m[2]}`); checked++ }
          else if (q.prompt === 'What fraction of the squares is green?') {
            const green = [...q.visual!].filter(c => c === '🟩').length, white = [...q.visual!].filter(c => c === '⬜').length
            expect(got).toBe(`${green}/${green + white}`); checked++
          } else if (q.prompt === 'How many do you see?') { expect(got).toBe(String([...q.visual!].length)); checked++ }
          else if (q.prompt === 'What comes next?') {
            const items = q.visual!.split(' ').filter(x => x !== '❓')
            const period = [2, 3].find(p => items.every((x, i) => i < p || x === items[i - p]) && items[items.length - p] === got)
            expect(period).toBeDefined(); checked++
          } else if ((m = /^(\w+) has (\d+) 🍎\. \w+ gets (\d+) more\./.exec(q.prompt))) { expect(got).toBe(String(+m[2] + +m[3])); checked++ }
          else if ((m = /^(\w+) has (\d+) 🎈\. (\d+) fly away/.exec(q.prompt))) { expect(got).toBe(String(+m[2] - +m[3])); checked++ }
          else if ((m = /buys (\d+) .+ Each has (\d+) in it/.exec(q.prompt))) { expect(got).toBe(String(+m[1] * +m[2])); checked++ }
          else if ((m = /has (\d+) stickers and shares them equally among (\d+) friends/.exec(q.prompt))) { expect(+got * +m[2]).toBe(+m[1]); checked++ }
          else if ((m = /has (\d+) marbles, gives away (\d+), then finds (\d+) more/.exec(q.prompt))) { expect(got).toBe(String(+m[1] - +m[2] + +m[3])); checked++ }
          else if ((m = /A garden has (\d+) rows with (\d+) flowers in each row\. \w+ plants (\d+) more/.exec(q.prompt))) { expect(got).toBe(String(+m[1] * +m[2] + +m[3])); checked++ }
          // shape questions are checked by name below
        }
      }
    }
    expect(checked).toBeGreaterThan(2000)
  })

  it('shape questions are right', () => {
    const rng = seededRng(5)
    const sides: Record<string, string> = { square: '4', triangle: '3' }
    const names: Record<string, string> = { '⭕': 'circle', '🟦': 'square', '🔺': 'triangle' }
    let seen = 0
    for (let i = 0; i < 400; i++) {
      const q = generateMath(1, 1 + (i % 3 === 0 ? 0 : 2), rng)
      if (q.prompt === 'What shape is this?') { expect(optionText(q)).toBe(names[q.visual!]); seen++ }
      const m = /^How many sides does a (\w+) have\?$/.exec(q.prompt)
      if (m) { expect(optionText(q)).toBe(sides[m[1]]); seen++ }
    }
    expect(seen).toBeGreaterThan(30)
  })

  it('grade 1 never asks multiplication or fractions; grade 4 never asks counting emoji', () => {
    for (let seed = 1; seed <= 300; seed++) {
      for (let level = 1; level <= 5; level++) {
        expect(generateMath(1, level, seededRng(seed)).prompt).not.toMatch(/[×÷]|\d\/\d/)
        expect(generateMath(4, level, seededRng(seed)).prompt).not.toBe('How many do you see?')
      }
    }
  })

  it('nextQuestion avoids an immediate repeat when it can', () => {
    const rng = seededRng(11)
    const first = nextQuestion(1, 'math', 1, rng)!
    let repeats = 0
    for (let i = 0; i < 100; i++) { if (nextQuestion(1, 'math', 1, rng, [first.id])!.id === first.id) repeats++ }
    expect(repeats).toBeLessThan(5)
  })
})

describe('adaptive level rule', () => {
  const t = 1000
  it('rises after a correct streak, again every streak, and stops at the cap', () => {
    let s = freshStats()
    const changes: (string | null)[] = []
    for (let i = 0; i < CLIMB_STREAK * 3; i++) { const r = applyAnswer(s, true, 3, t); s = r.stats; changes.push(r.change) }
    expect(s.level).toBe(3)
    expect(changes.filter(c => c === 'up')).toHaveLength(2)
    expect(s.bestStreak).toBe(CLIMB_STREAK * 3)
    expect(s.correct).toBe(9)
  })
  it('eases after misses in a row, never below level 1', () => {
    let s = { ...freshStats(), level: 3 }
    for (let i = 0; i < EASE_MISSES; i++) s = applyAnswer(s, false, 5, t).stats
    expect(s.level).toBe(2)
    for (let i = 0; i < EASE_MISSES * 4; i++) s = applyAnswer(s, false, 5, t).stats
    expect(s.level).toBe(1)
  })
  it('a single miss does not ease, and a correct answer clears the miss count', () => {
    let s = { ...freshStats(), level: 2 }
    s = applyAnswer(s, false, 5, t).stats
    s = applyAnswer(s, true, 5, t).stats
    s = applyAnswer(s, false, 5, t).stats
    expect(s.level).toBe(2)
  })
  it('a miss resets the streak but keeps the best streak; answers and lastPlayed are counted', () => {
    let s = freshStats()
    s = applyAnswer(s, true, 5, 5).stats
    s = applyAnswer(s, true, 5, 6).stats
    s = applyAnswer(s, false, 5, 7).stats
    expect(s).toMatchObject({ answered: 3, correct: 2, streak: 0, bestStreak: 2, lastPlayed: 7 })
  })
})

describe('content packs', () => {
  const pack = (over: Record<string, unknown> = {}, q: Record<string, unknown> = {}) => ({
    id: 'p1', subject: 'Social Studies', grade: '4th', title: 't',
    questions: [{ id: 'a', level: 2, q: 'Q?', options: ['x', 'y', 'z'], answer: 'y', ...q }], ...over,
  })

  it('accepts a good pack, normalizes subject/grade aliases, and reads answer by text or index', () => {
    const r = parsePacks({ './a.json': pack(), './b.json': pack({ id: 'p2', subject: 'tech', grade: [1, 4] }, { answer: 2 }) })
    expect(r.rejected).toEqual([])
    expect(r.packs.map(p => [p.subject, p.grades])).toEqual([['social-studies', [4]], ['technology', [1, 4]]])
    expect(r.packs[1].questions[0].correct).toBe('z')
    expect(normalizeSubject('Social_Studies')).toBe('social-studies')
    expect(normalizeSubject('cooking')).toBeNull()
  })

  it('rejects bad content with a reason instead of dropping it silently', () => {
    const r = parsePacks({
      './nosub.json': pack({ subject: 'cooking' }),
      './nograde.json': pack({ id: 'p9', grade: undefined }),
      './dupe1.json': pack({ id: 'same' }), './dupe2.json': pack({ id: 'same' }),
      './badq.json': pack({ id: 'p3', questions: [
        { id: '1', q: 'ok?', options: ['a', 'b'], answer: 'a' },
        { id: '2', q: 'no answer?', options: ['a', 'b'], answer: 'c' },
        { id: '3', q: '', options: ['a', 'b'], answer: 'a' },
        { id: '4', q: 'one option?', options: ['a'], answer: 'a' },
        { id: '5', q: 'same options?', options: ['a', 'a'], answer: 'a' },
        { id: '6', q: 'five?', options: ['a', 'b', 'c', 'd', 'e'], answer: 'a' },
        { id: '1', q: 'repeat id?', options: ['a', 'b'], answer: 'b' },
      ] }),
      './nolist.json': { id: 'p4', subject: 'math', grade: 1 },
      './junk.json': [1, 2, 3],
    })
    expect(r.packs.map(p => p.id)).toEqual(['p3', 'same'])
    expect(r.packs[0].questions).toHaveLength(1)
    expect(r.rejected).toHaveLength(11)
    expect(r.rejected.join('\n')).toMatch(/nosub.json: unknown subject/)
    expect(r.rejected.join('\n')).toMatch(/duplicate pack id same/)
    expect(r.rejected.join('\n')).toMatch(/no correct answer/)
  })

  it('ships starter content for every non-math subject, both grades, with no rejects', () => {
    const loaded = loadPacks()
    expect(loaded.rejected).toEqual([])
    for (const grade of [1, 4] as const) {
      for (const s of SUBJECTS) {
        expect(hasContent(grade, s, loaded)).toBe(true)
        if (s !== 'math') expect(maxLevelFor(grade, s, loaded)).toBeGreaterThanOrEqual(3)
      }
    }
    expect(maxLevelFor(1, 'math', loaded)).toBe(5)
  })

  it('every starter question has distinct options with the answer among them', () => {
    for (const p of loadPacks().packs) {
      for (const q of p.questions) {
        expect(q.options).toContain(q.correct)
        expect(new Set(q.options).size).toBe(q.options.length)
      }
    }
  })

  it('picks the requested level, falls back to the nearest level with content, and skips recent ids', () => {
    const loaded: LoadedPacks = parsePacks({ './a.json': pack({ subject: 'science', grade: 4, questions: [
      { id: '1', level: 1, q: 'L1a', options: ['a', 'b'], answer: 'a' },
      { id: '2', level: 1, q: 'L1b', options: ['a', 'b'], answer: 'b' },
      { id: '3', level: 3, q: 'L3', options: ['a', 'b', 'c'], answer: 'c' },
    ] }) })
    const rng = seededRng(2)
    expect(pickPackQuestion(4, 'science', 3, rng, [], loaded)!.prompt).toBe('L3')
    expect(pickPackQuestion(4, 'science', 5, rng, [], loaded)!.prompt).toBe('L3')
    expect(pickPackQuestion(4, 'science', 2, rng, [], loaded)!.level).toBe(1)
    for (let i = 0; i < 30; i++) expect(pickPackQuestion(4, 'science', 1, rng, ['p1:1'], loaded)!.id).toBe('p1:2')
    expect(pickPackQuestion(1, 'science', 1, rng, [], loaded)).toBeNull()
    expect(hasContent(1, 'science', loaded)).toBe(false)
    expect(maxLevelFor(4, 'science', loaded)).toBe(3)
    const q = pickPackQuestion(4, 'science', 3, rng, [], loaded)!
    expect(optionText(q)).toBe('c')
  })
})

describe('profile + stats persistence', () => {
  beforeEach(() => { localStorage.clear(); vi.restoreAllMocks() })

  it('roster is Layla 1st grade and Giselle 4th grade; the choice is saved under fc_school_profile', () => {
    expect(ROSTER.map(p => [p.id, p.grade])).toEqual([['layla', 1], ['giselle', 4], ['papas', 4]])
    expect(loadProfile()).toBeNull()
    expect(saveProfile('giselle')).toBe(true)
    expect(localStorage.getItem(PROFILE_KEY)).toBe('giselle')
    expect(loadProfile()?.grade).toBe(4)
  })
  it('ignores a saved value that is not on the roster', () => {
    localStorage.setItem(PROFILE_KEY, 'someone-else')
    expect(loadProfile()).toBeNull()
  })

  it('round-trips stats per kid and subject', () => {
    const s = { ...freshStats(), answered: 10, correct: 7, level: 3, bestStreak: 5, sessions: 2, lastPlayed: 123 }
    expect(saveBook(withStats({}, 'layla', 'science', s))).toBe(true)
    const book = loadBook()
    expect(getStats(book, 'layla', 'science')).toEqual(s)
    expect(getStats(book, 'giselle', 'science')).toEqual(freshStats())
  })
  it('survives damaged storage without throwing', () => {
    localStorage.setItem(STATS_KEY, '{not json')
    expect(loadBook()).toEqual({})
    localStorage.setItem(STATS_KEY, JSON.stringify({ version: 1, players: { layla: { math: { answered: -4, correct: 99, level: 'x', bestStreak: 2.9 } } } }))
    expect(getStats(loadBook(), 'layla', 'math')).toMatchObject({ answered: 0, correct: 0, level: 1, bestStreak: 2 })
  })
  it('reports a refused write instead of hiding it', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota') })
    expect(saveBook({})).toBe(false)
    expect(saveProfile('layla')).toBe(false)
  })
})
