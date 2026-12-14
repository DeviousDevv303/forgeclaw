// ForgeClaw — School tab (2026-12-10). Shared types for the kids' practice tab.

export const SUBJECTS = ['math', 'social-studies', 'geography', 'science', 'technology'] as const
export type Subject = (typeof SUBJECTS)[number]

export const SUBJECT_LABELS: Record<Subject, string> = {
  math: 'Math',
  'social-studies': 'Social Studies',
  geography: 'Geography',
  science: 'Science',
  technology: 'Technology',
}

export const SUBJECT_ICONS: Record<Subject, string> = {
  math: '🔢',
  'social-studies': '🏛️',
  geography: '🌎',
  science: '🔬',
  technology: '💻',
}

export type Grade = 1 | 4
export const MIN_LEVEL = 1
export const MATH_MAX_LEVEL = 5

/** One multiple-choice question, from a generator or a content pack. */
export interface Question {
  /** Stable id (used to avoid repeating the same question back to back). */
  id: string
  subject: Subject
  level: number
  /** The question text. */
  prompt: string
  /** Optional big picture line (emoji, pattern, shaded squares). */
  visual?: string
  /** 3-4 options, already shuffled. */
  options: string[]
  /** Index into `options` of the correct answer. */
  answer: number
  /** Optional one-line explanation shown after the answer. */
  explain?: string
}

/** Per-kid, per-subject stats. `level` is the measurement of where the kid is. */
export interface SubjectStats {
  answered: number
  correct: number
  level: number
  /** Consecutive correct answers right now. */
  streak: number
  bestStreak: number
  /** Consecutive misses right now (drives easing). */
  misses: number
  sessions: number
  /** Epoch ms of the last answer or session start; 0 = never played. */
  lastPlayed: number
}

export type PlayerId = 'layla' | 'giselle' | 'papas'

export interface Player {
  id: PlayerId
  name: string
  grade: Grade
  gradeLabel: string
}

export type RNG = () => number
