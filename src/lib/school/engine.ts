// ForgeClaw — School tab. Question selection + the adaptive level rule.
import type { Grade, Question, RNG, Subject, SubjectStats } from './types'
import { MATH_MAX_LEVEL, MIN_LEVEL } from './types'
import { generateMath } from './math'
import { loadPacks, maxPackLevel, pickPackQuestion, type LoadedPacks } from './packs'

/** Correct answers in a row that raise the level. */
export const CLIMB_STREAK = 3
/** Misses in a row that ease the level. */
export const EASE_MISSES = 2

export function freshStats(): SubjectStats {
  return { answered: 0, correct: 0, level: MIN_LEVEL, streak: 0, bestStreak: 0, misses: 0, sessions: 0, lastPlayed: 0 }
}

/** The top level this kid can reach: math is generated (5); other subjects follow the content that exists. */
export function maxLevelFor(grade: Grade, subject: Subject, loaded: LoadedPacks = loadPacks()): number {
  return subject === 'math' ? MATH_MAX_LEVEL : Math.max(MIN_LEVEL, maxPackLevel(grade, subject, loaded))
}

export function hasContent(grade: Grade, subject: Subject, loaded: LoadedPacks = loadPacks()): boolean {
  return subject === 'math' || maxPackLevel(grade, subject, loaded) > 0
}

export function nextQuestion(grade: Grade, subject: Subject, level: number, rng: RNG, recent: readonly string[] = [], loaded: LoadedPacks = loadPacks()): Question | null {
  if (subject !== 'math') return pickPackQuestion(grade, subject, level, rng, recent, loaded)
  // Generators are random; re-roll a few times so the same question does not come back right away.
  let q = generateMath(grade, level, rng)
  for (let i = 0; i < 6 && recent.includes(q.id); i++) q = generateMath(grade, level, rng)
  return q
}

export type LevelChange = 'up' | 'down' | null

/**
 * Apply one answer. Level rises after CLIMB_STREAK correct in a row (and again every CLIMB_STREAK after that),
 * eases after EASE_MISSES misses in a row. The level is the measurement of where the kid is.
 */
export function applyAnswer(prev: SubjectStats, correct: boolean, maxLevel: number, now: number): { stats: SubjectStats; change: LevelChange } {
  const s: SubjectStats = { ...prev, answered: prev.answered + 1, lastPlayed: now }
  let change: LevelChange = null
  if (correct) {
    s.correct += 1
    s.streak += 1
    s.misses = 0
    s.bestStreak = Math.max(s.bestStreak, s.streak)
    if (s.streak % CLIMB_STREAK === 0 && s.level < maxLevel) { s.level += 1; change = 'up' }
  } else {
    s.streak = 0
    s.misses += 1
    if (s.misses >= EASE_MISSES) {
      s.misses = 0
      if (s.level > MIN_LEVEL) { s.level -= 1; change = 'down' }
    }
  }
  return { stats: s, change }
}
