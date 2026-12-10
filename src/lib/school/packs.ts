// ForgeClaw — School tab. Content-pack loader.
//
// Every *.json under src/lib/school/ (any subfolder) is a content pack, picked up at build time — drop a
// file in and it is used, no code changes. Format (see README.md in this folder):
//   { "id": "science-g4-a", "subject": "science", "grade": 4, "title": "…",
//     "questions": [ { "id": "q1", "level": 2, "q": "…", "options": ["…","…","…"], "answer": "…", "explain": "…" } ] }
// Invalid packs/questions are skipped and reported in `rejected` (never silently): the Progress view shows the count.
import type { Grade, Question, RNG, Subject } from './types'
import { SUBJECTS } from './types'
import { buildOptions, pick } from './util'

export interface PackQuestion {
  id: string
  level: number
  prompt: string
  visual?: string
  options: string[]
  /** The text of the correct option. */
  correct: string
  explain?: string
}

export interface Pack {
  id: string
  subject: Subject
  grades: number[]
  title: string
  questions: PackQuestion[]
}

export interface LoadedPacks {
  packs: Pack[]
  /** Human-readable reasons for everything skipped, e.g. "science-g4.json: question q7 has no correct answer". */
  rejected: string[]
}

const SUBJECT_ALIASES: Record<string, Subject> = {
  math: 'math', maths: 'math', mathematics: 'math',
  'social-studies': 'social-studies', socialstudies: 'social-studies', social: 'social-studies', history: 'social-studies', civics: 'social-studies',
  geography: 'geography', geo: 'geography',
  science: 'science',
  technology: 'technology', tech: 'technology', computers: 'technology', 'computer-science': 'technology',
}

export function normalizeSubject(raw: unknown): Subject | null {
  if (typeof raw !== 'string') return null
  const key = raw.trim().toLowerCase().replace(/[\s_]+/g, '-')
  const hit = SUBJECT_ALIASES[key]
  return hit && (SUBJECTS as readonly string[]).includes(hit) ? hit : null
}

function normalizeGrades(raw: unknown): number[] {
  const list = Array.isArray(raw) ? raw : [raw]
  const out: number[] = []
  for (const g of list) {
    const n = typeof g === 'number' ? g : typeof g === 'string' ? Number((/\d+/.exec(g) ?? [])[0]) : NaN
    if (Number.isInteger(n) && n >= 0 && n <= 12) out.push(n)
  }
  return out
}

/** Pure parser: raw JSON values in, validated packs + reasons out. Exposed for tests. */
export function parsePacks(files: Record<string, unknown>): LoadedPacks {
  const packs: Pack[] = []
  const rejected: string[] = []
  const seenPacks = new Set<string>()
  for (const [path, raw] of Object.entries(files).sort(([a], [b]) => a.localeCompare(b))) {
    const file = path.split('/').pop() ?? path
    const doc = (raw && typeof raw === 'object' && 'default' in (raw as object) && !('questions' in (raw as object)) ? (raw as { default: unknown }).default : raw) as Record<string, unknown> | null
    if (!doc || typeof doc !== 'object' || Array.isArray(doc)) { rejected.push(`${file}: not a pack object`); continue }
    const subject = normalizeSubject(doc.subject)
    if (!subject) { rejected.push(`${file}: unknown subject ${JSON.stringify(doc.subject)}`); continue }
    const grades = normalizeGrades(doc.grades ?? doc.grade)
    if (!grades.length) { rejected.push(`${file}: missing grade`); continue }
    const id = typeof doc.id === 'string' && doc.id.trim() ? doc.id.trim() : file.replace(/\.json$/i, '')
    if (seenPacks.has(id)) { rejected.push(`${file}: duplicate pack id ${id}`); continue }
    if (!Array.isArray(doc.questions)) { rejected.push(`${file}: no questions list`); continue }
    const questions: PackQuestion[] = []
    const seenQ = new Set<string>()
    doc.questions.forEach((item, i) => {
      const r = item as Record<string, unknown>
      const label = `${file}: question ${typeof r?.id === 'string' ? r.id : `#${i + 1}`}`
      const prompt = typeof r?.q === 'string' ? r.q : typeof r?.prompt === 'string' ? r.prompt : typeof r?.question === 'string' ? r.question : ''
      const options = Array.isArray(r?.options) ? r.options.filter((o): o is string => typeof o === 'string' && o.trim() !== '').map(o => o.trim()) : []
      if (!prompt.trim()) { rejected.push(`${label} has no question text`); return }
      if (new Set(options).size !== options.length || options.length < 2 || options.length > 4) { rejected.push(`${label} needs 2-4 distinct options`); return }
      const a = r.answer
      const correct = typeof a === 'number' ? options[a] : typeof a === 'string' ? options.find(o => o === a.trim()) : undefined
      if (correct === undefined) { rejected.push(`${label} has no correct answer among its options`); return }
      const level = typeof r.level === 'number' && Number.isInteger(r.level) && r.level >= 1 && r.level <= 10 ? r.level : 1
      const qid = `${id}:${typeof r.id === 'string' && r.id ? r.id : i + 1}`
      if (seenQ.has(qid)) { rejected.push(`${label} repeats an id`); return }
      seenQ.add(qid)
      questions.push({
        id: qid, level, prompt: prompt.trim(), options, correct,
        visual: typeof r.visual === 'string' ? r.visual : undefined,
        explain: typeof r.explain === 'string' ? r.explain : undefined,
      })
    })
    if (!questions.length) { rejected.push(`${file}: no valid questions`); continue }
    seenPacks.add(id)
    packs.push({ id, subject, grades, title: typeof doc.title === 'string' ? doc.title : id, questions })
  }
  return { packs, rejected }
}

// Vite inlines these at build time; Manus's data files in this folder are included automatically.
const rawFiles = import.meta.glob('./**/*.json', { eager: true, import: 'default' }) as Record<string, unknown>
let cached: LoadedPacks | null = null
export function loadPacks(): LoadedPacks {
  if (!cached) cached = parsePacks(rawFiles)
  return cached
}

function pool(loaded: LoadedPacks, grade: Grade, subject: Subject): PackQuestion[] {
  return loaded.packs.filter(p => p.subject === subject && p.grades.includes(grade)).flatMap(p => p.questions)
}

/** Highest level this grade+subject has content for (0 = no content at all). */
export function maxPackLevel(grade: Grade, subject: Subject, loaded: LoadedPacks = loadPacks()): number {
  return pool(loaded, grade, subject).reduce((m, x) => Math.max(m, x.level), 0)
}

/**
 * Pick a question at `level` (or the nearest level that has content), skipping `recent` ids when
 * anything else is available. Returns null when the grade+subject has no content.
 */
export function pickPackQuestion(grade: Grade, subject: Subject, level: number, rng: RNG, recent: readonly string[] = [], loaded: LoadedPacks = loadPacks()): Question | null {
  const all = pool(loaded, grade, subject)
  if (!all.length) return null
  const levels = [...new Set(all.map(x => x.level))].sort((a, b) => a - b)
  const target = levels.reduce((best, l) => (Math.abs(l - level) < Math.abs(best - level) || (Math.abs(l - level) === Math.abs(best - level) && l < best) ? l : best), levels[0])
  const atLevel = all.filter(x => x.level === target)
  const fresh = atLevel.filter(x => !recent.includes(x.id))
  const chosen = pick(rng, fresh.length ? fresh : atLevel)
  const { options, answer } = buildOptions(rng, chosen.correct, chosen.options.filter(o => o !== chosen.correct), chosen.options.length)
  return { id: chosen.id, subject, level: chosen.level, prompt: chosen.prompt, visual: chosen.visual, options, answer, explain: chosen.explain }
}
