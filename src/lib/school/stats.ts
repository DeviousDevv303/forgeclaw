// ForgeClaw — School tab. Per-kid, per-subject stats, local-first (localStorage on the kid's device).
import type { PlayerId, Subject, SubjectStats } from './types'
import { MIN_LEVEL, SUBJECTS } from './types'
import { freshStats } from './engine'

export const STATS_KEY = 'fc_school_stats_v1'

export type StatsBook = Record<string, Partial<Record<Subject, SubjectStats>>>

function num(v: unknown, lo: number, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) && v >= lo ? Math.floor(v) : fallback
}

function cleanSubject(raw: unknown): SubjectStats {
  const r = (raw ?? {}) as Record<string, unknown>
  const answered = num(r.answered, 0, 0)
  return {
    answered,
    correct: Math.min(answered, num(r.correct, 0, 0)),
    level: num(r.level, MIN_LEVEL, MIN_LEVEL),
    streak: num(r.streak, 0, 0),
    bestStreak: num(r.bestStreak, 0, 0),
    misses: num(r.misses, 0, 0),
    sessions: num(r.sessions, 0, 0),
    lastPlayed: num(r.lastPlayed, 0, 0),
  }
}

/** Read the whole book. A missing or damaged entry becomes fresh stats; it never throws. */
export function loadBook(): StatsBook {
  let parsed: unknown
  try { parsed = JSON.parse(localStorage.getItem(STATS_KEY) ?? 'null') } catch { return {} }
  const players = (parsed as { players?: unknown } | null)?.players
  if (!players || typeof players !== 'object') return {}
  const book: StatsBook = {}
  for (const [pid, subjects] of Object.entries(players as Record<string, unknown>)) {
    if (!subjects || typeof subjects !== 'object') continue
    book[pid] = {}
    for (const sub of SUBJECTS) {
      const raw = (subjects as Record<string, unknown>)[sub]
      if (raw) book[pid][sub] = cleanSubject(raw)
    }
  }
  return book
}

/** Returns false if the device refused the write (the stats then live only until the page closes). */
export function saveBook(book: StatsBook): boolean {
  try { localStorage.setItem(STATS_KEY, JSON.stringify({ version: 1, players: book })); return true } catch { return false }
}

export function getStats(book: StatsBook, player: PlayerId, subject: Subject): SubjectStats {
  return book[player]?.[subject] ?? freshStats()
}

export function withStats(book: StatsBook, player: PlayerId, subject: Subject, stats: SubjectStats): StatsBook {
  return { ...book, [player]: { ...book[player], [subject]: stats } }
}

export function percentCorrect(s: SubjectStats): number {
  return s.answered === 0 ? 0 : Math.round((s.correct / s.answered) * 100)
}
