// ForgeClaw — School tab. Procedural math generators (no content packs needed).
// Grade 1: counting, add/subtract to 20, shapes, patterns. Grade 4: multiplication, division,
// intro fractions, word problems, area/perimeter. Levels 1-5; the level picks which kinds appear.
import type { Grade, Question, RNG } from './types'
import { MATH_MAX_LEVEL } from './types'
import { buildOptions, int, nearbyNumbers, pick, shuffle } from './util'

type Maker = (rng: RNG, level: number) => Question

function q(kind: string, level: number, prompt: string, correct: string, wrong: readonly string[], rng: RNG,
  extra: { visual?: string; explain?: string; total?: number; key?: string } = {}): Question {
  const { options, answer } = buildOptions(rng, correct, wrong, extra.total ?? 4)
  // The id (kind + key) is what the no-immediate-repeat rule compares; without a key it falls back to prompt + picture.
  return {
    id: `math:${kind}:${extra.key ?? `${prompt}|${extra.visual ?? ''}`}`,
    subject: 'math', level, prompt, visual: extra.visual, options, answer, explain: extra.explain,
  }
}

const ITEMS = ['🍎', '⭐', '🐶', '🚗', '🌸', '🐟', '🎈', '🍪']

// ───────────────────────── Grade 1 ─────────────────────────

const g1Count: Maker = (rng, level) => {
  const n = int(rng, 1, level <= 1 ? 5 : 10)
  const icon = pick(rng, ITEMS)
  return q('g1-count', level, 'How many do you see?', String(n), nearbyNumbers(rng, n, 2), rng,
    { visual: icon.repeat(n), explain: `Count them one by one: ${n}.`, key: `${icon}${n}` })
}

const g1Add = (max: number): Maker => (rng, level) => {
  const sum = int(rng, 2, max)
  const a = int(rng, 1, sum - 1)
  const b = sum - a
  return q('g1-add', level, `${a} + ${b} = ?`, String(sum), nearbyNumbers(rng, sum, 3), rng, { explain: `${a} and ${b} more makes ${sum}.` })
}

const g1Sub = (max: number): Maker => (rng, level) => {
  const a = int(rng, 2, max)
  const b = int(rng, 1, a - 1)
  return q('g1-sub', level, `${a} − ${b} = ?`, String(a - b), nearbyNumbers(rng, a - b, 3), rng, { explain: `Take ${b} away from ${a}: ${a - b} left.` })
}

const g1Missing = (max: number): Maker => (rng, level) => {
  const sum = int(rng, 3, max)
  const a = int(rng, 1, sum - 1)
  const b = sum - a
  return q('g1-missing', level, `${a} + ? = ${sum}`, String(b), nearbyNumbers(rng, b, 3), rng, { explain: `${a} + ${b} = ${sum}.` })
}

const SHAPES: { name: string; emoji: string; sides: number }[] = [
  { name: 'circle', emoji: '⭕', sides: 0 },
  { name: 'square', emoji: '🟦', sides: 4 },
  { name: 'triangle', emoji: '🔺', sides: 3 },
]
const g1ShapeName: Maker = (rng, level) => {
  const s = pick(rng, SHAPES)
  return q('g1-shape', level, 'What shape is this?', s.name, SHAPES.map(x => x.name).concat('rectangle'), rng, { visual: s.emoji, key: s.name })
}
const g1ShapeSides: Maker = (rng, level) => {
  const s = pick(rng, [SHAPES[1], SHAPES[2]])
  return q('g1-sides', level, `How many sides does a ${s.name} have?`, String(s.sides), ['2', '3', '4', '5', '6'], rng,
    { visual: s.emoji, explain: `A ${s.name} has ${s.sides} sides.`, key: s.name })
}

const PATTERN_ICONS = ['🔴', '🔵', '🟢', '🟡', '⭐', '🌙']
const g1Pattern = (kind: 'AB' | 'AAB' | 'ABB' | 'ABC'): Maker => (rng, level) => {
  const [a, b, c] = shuffle(rng, PATTERN_ICONS)
  const unit = kind === 'AB' ? [a, b] : kind === 'AAB' ? [a, a, b] : kind === 'ABB' ? [a, b, b] : [a, b, c]
  const reps = 3
  const seq: string[] = []
  for (let i = 0; i < unit.length * reps; i++) seq.push(unit[i % unit.length])
  // Hide the next item after a whole number of repeats plus a partial one, so there is something to continue.
  const shown = seq.slice(0, unit.length * 2 + (kind === 'AB' ? 1 : 2))
  const correct = seq[shown.length]
  return q('g1-pattern', level, 'What comes next?', correct, PATTERN_ICONS, rng,
    { visual: `${shown.join(' ')} ❓`, explain: `The pattern is ${unit.join(' ')}, over and over.`, key: shown.join('') })
}

const NAMES = ['Mia', 'Sam', 'Ava', 'Leo', 'Zoe', 'Ben', 'Ivy', 'Max']
const g1Word: Maker = (rng, level) => {
  const name = pick(rng, NAMES)
  const adding = rng() < 0.5
  if (adding) {
    const a = int(rng, 4, 12)
    const b = int(rng, 2, 20 - a)
    return q('g1-word', level, `${name} has ${a} 🍎. ${name} gets ${b} more. How many 🍎 now?`, String(a + b), nearbyNumbers(rng, a + b, 3), rng,
      { explain: `${a} + ${b} = ${a + b}.` })
  }
  const a = int(rng, 6, 20)
  const b = int(rng, 2, a - 1)
  return q('g1-word', level, `${name} has ${a} 🎈. ${b} fly away. How many 🎈 are left?`, String(a - b), nearbyNumbers(rng, a - b, 3), rng,
    { explain: `${a} − ${b} = ${a - b}.` })
}

const G1_KINDS: Record<number, Maker[]> = {
  1: [g1Count, g1ShapeName, g1Pattern('AB'), g1Add(5)],
  2: [g1Count, g1Add(10), g1Sub(10), g1ShapeName],
  3: [g1Add(10), g1Sub(10), g1Pattern('AAB'), g1Pattern('ABB'), g1ShapeSides],
  4: [g1Add(20), g1Sub(20), g1Missing(10), g1Pattern('ABC')],
  5: [g1Add(20), g1Sub(20), g1Missing(20), g1Word],
}

// ───────────────────────── Grade 4 ─────────────────────────

const g4Mult = (lo: number, hi: number): Maker => (rng, level) => {
  const a = int(rng, lo, hi)
  const b = int(rng, 2, hi === 5 ? 10 : hi)
  const p = a * b
  return q('g4-mult', level, `${a} × ${b} = ?`, String(p), [String(p + a), String(p - a), String(p + b), String(p - b), String(p + 10)].filter(x => Number(x) > 0), rng,
    { explain: `${a} groups of ${b} is ${p}.` })
}

const g4Div = (lo: number, hi: number): Maker => (rng, level) => {
  const b = int(rng, lo, hi)
  const c = int(rng, 2, hi === 5 ? 10 : hi)
  const a = b * c
  return q('g4-div', level, `${a} ÷ ${b} = ?`, String(c), nearbyNumbers(rng, c, 3).concat(String(b)), rng,
    { explain: `${b} × ${c} = ${a}, so ${a} ÷ ${b} = ${c}.` })
}

const g4DivRemainder: Maker = (rng, level) => {
  const b = int(rng, 3, 9)
  const c = int(rng, 3, 9)
  const r = int(rng, 1, b - 1)
  const a = b * c + r
  return q('g4-divrem', level, `${a} ÷ ${b} = ?`, `${c} R${r}`, [`${c} R${r + 1 < b ? r + 1 : r - 1}`, `${c + 1} R${r}`, `${c - 1} R${r}`, `${c} R${b}`], rng,
    { explain: `${b} × ${c} = ${b * c}, and ${a} − ${b * c} = ${r} left over.` })
}

const g4MultBig: Maker = (rng, level) => {
  const a = int(rng, 12, 49)
  const b = int(rng, 2, 9)
  const p = a * b
  return q('g4-multbig', level, `${a} × ${b} = ?`, String(p), [String(p + 10), String(p - 10), String(p + b), String(p - a)], rng,
    { explain: `${a} × ${b} = ${p}.` })
}

const g4Area: Maker = (rng, level) => {
  const l = int(rng, 3, 12)
  const w = int(rng, 2, l)
  const area = rng() < 0.5
  const ans = area ? l * w : 2 * (l + w)
  const wrong = area ? [2 * (l + w), l + w, l * w + l, l * w - w] : [l * w, l + w, 2 * l + w, ans + 2]
  return q('g4-areaperim', level, `A rectangle is ${l} units long and ${w} units wide. What is its ${area ? 'area' : 'perimeter'}?`,
    `${ans}`, wrong.map(String), rng,
    { explain: area ? `Area = length × width = ${l} × ${w} = ${ans}.` : `Perimeter = 2 × (${l} + ${w}) = ${ans}.`, key: `${area}${l}x${w}` })
}

const g4MissingSide: Maker = (rng, level) => {
  const w = int(rng, 2, 9)
  const l = int(rng, w, 12)
  if (rng() < 0.5) {
    return q('g4-missingside', level, `A rectangle has an area of ${l * w} square units. It is ${l} units long. How wide is it?`, String(w), nearbyNumbers(rng, w, 3), rng,
      { explain: `${l * w} ÷ ${l} = ${w}.` })
  }
  return q('g4-missingside', level, `A rectangle has a perimeter of ${2 * (l + w)} units. It is ${l} units long. How wide is it?`, String(w), nearbyNumbers(rng, w, 3).concat(String(2 * w)), rng,
    { explain: `Half the perimeter is ${l + w}. ${l + w} − ${l} = ${w}.` })
}

const g4FractionName: Maker = (rng, level) => {
  const d = pick(rng, [2, 3, 4, 5, 6, 8])
  const n = int(rng, 1, d - 1)
  const wrong = [`${d - n}/${d}`, `${n}/${d + 1}`, `${n + 1}/${d}`, `${d}/${n}`, `${n}/${d - 1 > 1 ? d - 1 : d + 2}`]
  return q('g4-fracname', level, 'What fraction of the squares is green?', `${n}/${d}`, wrong, rng,
    { visual: '🟩'.repeat(n) + '⬜'.repeat(d - n), explain: `${n} out of ${d} squares are green: ${n}/${d}.`, key: `${n}/${d}` })
}

const g4FractionCompare: Maker = (rng, level) => {
  const d = pick(rng, [4, 5, 6, 8, 10])
  const a = int(rng, 1, d - 1)
  let b = int(rng, 1, d - 1)
  if (b === a) b = a === d - 1 ? a - 1 : a + 1
  const bigger = a > b ? a : b
  return q('g4-fraccompare', level, `Which fraction is bigger: ${a}/${d} or ${b}/${d}?`, `${bigger}/${d}`, [`${a > b ? b : a}/${d}`, 'They are equal'], rng,
    { total: 3, explain: `Same-size pieces, so more pieces is bigger: ${bigger}/${d}.`, key: `${a}${b}${d}` })
}

const g4FractionAdd: Maker = (rng, level) => {
  const d = pick(rng, [4, 5, 6, 8, 10])
  const a = int(rng, 1, d - 2)
  const b = int(rng, 1, d - 1 - a)
  const s = a + b
  return q('g4-fracadd', level, `${a}/${d} + ${b}/${d} = ?`, `${s}/${d}`, [`${s}/${d * 2}`, `${s + 1}/${d}`, `${a * b}/${d}`, `${Math.max(1, s - 1)}/${d}`], rng,
    { explain: `Same-size pieces: add the tops, keep the bottom. ${a} + ${b} = ${s}.` })
}

const g4FractionEquiv: Maker = (rng, level) => {
  const [n, d] = pick(rng, [[1, 2], [1, 3], [2, 3], [1, 4], [3, 4], [1, 5], [2, 5]] as const)
  const k = int(rng, 2, 4)
  return q('g4-fracequiv', level, `${n}/${d} = ?/${d * k}`, String(n * k), nearbyNumbers(rng, n * k, 2).concat(String(n + k)), rng,
    { explain: `Multiply the top and bottom by ${k}: ${n * k}/${d * k}.`, key: `${n}/${d}x${k}` })
}

const THINGS: { one: string; many: string; icon: string }[] = [
  { one: 'pack of stickers', many: 'packs of stickers', icon: '⭐' },
  { one: 'box of crayons', many: 'boxes of crayons', icon: '🖍️' },
  { one: 'bag of apples', many: 'bags of apples', icon: '🍎' },
  { one: 'tray of cookies', many: 'trays of cookies', icon: '🍪' },
]
const g4Word: Maker = (rng, level) => {
  const name = pick(rng, NAMES)
  const t = pick(rng, THINGS)
  const kind = int(rng, 0, 3)
  if (kind === 0) {
    const groups = int(rng, 3, 9); const each = int(rng, 4, 9)
    return q('g4-word', level, `${name} buys ${groups} ${t.many}. Each has ${each} in it. How many in all?`, String(groups * each), nearbyNumbers(rng, groups * each, 4).concat(String(groups + each)), rng,
      { visual: t.icon, explain: `${groups} × ${each} = ${groups * each}.` })
  }
  if (kind === 1) {
    const each = int(rng, 3, 9); const groups = int(rng, 3, 9)
    return q('g4-word', level, `${name} has ${each * groups} stickers and shares them equally among ${groups} friends. How many does each friend get?`, String(each), nearbyNumbers(rng, each, 3), rng,
      { visual: '⭐', explain: `${each * groups} ÷ ${groups} = ${each}.` })
  }
  if (kind === 2) {
    const total = int(rng, 40, 90); const used = int(rng, 11, total - 10); const bought = int(rng, 11, 30)
    return q('g4-word', level, `${name} has ${total} marbles, gives away ${used}, then finds ${bought} more. How many marbles now?`, String(total - used + bought), nearbyNumbers(rng, total - used + bought, 10), rng,
      { visual: '🔮', explain: `${total} − ${used} = ${total - used}, then + ${bought} = ${total - used + bought}.` })
  }
  const rows = int(rng, 4, 9); const cols = int(rng, 4, 9); const extra = int(rng, 2, 9)
  return q('g4-word', level, `A garden has ${rows} rows with ${cols} flowers in each row. ${name} plants ${extra} more flowers. How many flowers are there?`, String(rows * cols + extra), nearbyNumbers(rng, rows * cols + extra, 5), rng,
    { visual: '🌸', explain: `${rows} × ${cols} = ${rows * cols}, plus ${extra} = ${rows * cols + extra}.` })
}

const G4_KINDS: Record<number, Maker[]> = {
  1: [g4Mult(2, 5), g4Div(2, 5), g4FractionName],
  2: [g4Mult(2, 10), g4Div(2, 10), g4Area],
  3: [g4Area, g4FractionName, g4FractionCompare, g4MultBig, g4Div(2, 10)],
  4: [g4Word, g4MultBig, g4FractionCompare, g4DivRemainder, g4Area],
  5: [g4Word, g4MissingSide, g4FractionAdd, g4FractionEquiv, g4DivRemainder],
}

// ───────────────────────── Entry point ─────────────────────────

export function generateMath(grade: Grade, level: number, rng: RNG): Question {
  const lvl = Math.max(1, Math.min(MATH_MAX_LEVEL, Math.round(level)))
  const kinds = (grade === 1 ? G1_KINDS : G4_KINDS)[lvl]
  return pick(rng, kinds)(rng, lvl)
}
