// ForgeClaw — School tab. Small random helpers; every generator takes an injectable RNG so tests are deterministic.
import type { RNG } from './types'

/** Seeded RNG (mulberry32) for tests. */
export function seededRng(seed: number): RNG {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Integer in [lo, hi], inclusive. */
export function int(rng: RNG, lo: number, hi: number): number {
  return lo + Math.floor(rng() * (hi - lo + 1))
}

export function pick<T>(rng: RNG, items: readonly T[]): T {
  return items[Math.floor(rng() * items.length)]
}

export function shuffle<T>(rng: RNG, items: readonly T[]): T[] {
  const out = items.slice()
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1))
    ;[out[i], out[j]] = [out[j], out[i]]
  }
  return out
}

/**
 * Build shuffled options from one correct answer and a pool of wrong ones.
 * Wrong answers are de-duplicated and never equal the correct one; at most `total - 1` are used.
 */
export function buildOptions(rng: RNG, correct: string, wrong: readonly string[], total = 4): { options: string[]; answer: number } {
  const seen = new Set<string>([correct])
  const distinct: string[] = []
  for (const w of shuffle(rng, wrong)) {
    if (!seen.has(w)) { seen.add(w); distinct.push(w) }
    if (distinct.length >= total - 1) break
  }
  const options = shuffle(rng, [correct, ...distinct])
  return { options, answer: options.indexOf(correct) }
}

/** Wrong numeric answers near `n` (never negative, never `n`). */
export function nearbyNumbers(rng: RNG, n: number, spread = 3): string[] {
  const out = new Set<number>()
  for (let tries = 0; tries < 40 && out.size < 6; tries++) {
    const v = n + int(rng, -spread, spread)
    if (v !== n && v >= 0) out.add(v)
  }
  return [...out].map(String)
}

/** Wall-clock time for stats. Kept behind a function so tap handlers (not render) are what call it. */
export function nowMs(): number { return Date.now() }

/** Turn symbols into words so read-aloud says "3 plus 4 equals" instead of skipping them. */
export function speakable(text: string): string {
  return text
    .replace(/\+/g, ' plus ').replace(/−/g, ' minus ').replace(/×/g, ' times ').replace(/÷/g, ' divided by ')
    .replace(/=/g, ' equals ').replace(/\?\/(\d+)/g, ' blank over $1').replace(/(\d+)\/(\d+)/g, '$1 over $2')
    .replace(/\s+/g, ' ').trim()
}
