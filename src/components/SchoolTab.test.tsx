// @vitest-environment jsdom
// School tab UI: one-time "Who's playing?", adaptive level through real taps, Progress view, storage refusal.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import SchoolTab from './SchoolTab'
import { loadPacks } from '../lib/school/packs'
import { seededRng, speakable } from '../lib/school/util'

const correctByPrompt = new Map<string, string>()
for (const p of loadPacks().packs) for (const q of p.questions) correctByPrompt.set(q.prompt, q.correct)

const prompt = () => screen.getByTestId('school-prompt').textContent ?? ''
const optionButtons = () => within(screen.getByRole('group', { name: 'Answers' })).getAllByRole('button')
/** Tap the right answer for a pack question (looked up from the pack file, not from the UI). */
function tapCorrect() {
  const want = correctByPrompt.get(prompt())
  expect(want, `no pack answer for "${prompt()}"`).toBeDefined()
  fireEvent.click(optionButtons().find(b => b.textContent === want)!)
}
function tapWrong() {
  const want = correctByPrompt.get(prompt())
  fireEvent.click(optionButtons().find(b => b.textContent !== want)!)
}
const stored = () => JSON.parse(localStorage.getItem('fc_school_stats_v1') ?? '{}')

beforeEach(() => { localStorage.clear() })
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('Who’s playing?', () => {
  it('asks once with both names, saves the choice, and never asks again on the next open', () => {
    const first = render(<SchoolTab />)
    expect(screen.getByText('Who’s playing?')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Layla, 1st grade/ }))
    expect(localStorage.getItem('fc_school_profile')).toBe('layla')
    expect(screen.getByText(/Hi Layla!/)).toBeTruthy()
    first.unmount()
    render(<SchoolTab />)
    expect(screen.queryByText('Who’s playing?')).toBeNull()
    expect(screen.getByText(/Hi Layla!/)).toBeTruthy()
  })

  it('opens straight into the saved kid (Giselle) with all five subjects', () => {
    localStorage.setItem('fc_school_profile', 'giselle')
    render(<SchoolTab />)
    expect(screen.getByText(/Hi Giselle!/)).toBeTruthy()
    for (const name of ['Math', 'Social Studies', 'Geography', 'Science', 'Technology']) expect(screen.getByRole('button', { name: new RegExp(`^${name}`) })).toBeTruthy()
  })

  it('"switch player" brings the picker back; picking saves the new kid; cancel keeps the old one', () => {
    localStorage.setItem('fc_school_profile', 'layla')
    render(<SchoolTab />)
    fireEvent.click(screen.getByRole('button', { name: 'switch player' }))
    expect(screen.getByText('Who’s playing?')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.getByText(/Hi Layla!/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'switch player' }))
    fireEvent.click(screen.getByRole('button', { name: /Giselle, 4th grade/ }))
    expect(localStorage.getItem('fc_school_profile')).toBe('giselle')
    expect(screen.getByText(/Hi Giselle!/)).toBeTruthy()
  })

  it('ignores a damaged saved profile and asks instead of crashing', () => {
    localStorage.setItem('fc_school_profile', '???')
    render(<SchoolTab />)
    expect(screen.getByText('Who’s playing?')).toBeTruthy()
  })
})

describe('practice', () => {
  it('grade 1 gets grade-1 math (no times tables) and 3-4 big answer buttons', () => {
    localStorage.setItem('fc_school_profile', 'layla')
    render(<SchoolTab rng={seededRng(3)} />)
    fireEvent.click(screen.getByRole('button', { name: /^Math/ }))
    expect(prompt()).not.toMatch(/[×÷]/)
    const opts = optionButtons()
    expect(opts.length).toBeGreaterThanOrEqual(3)
    expect(opts.length).toBeLessThanOrEqual(4)
    for (const b of opts) expect(parseInt(b.style.minHeight)).toBeGreaterThanOrEqual(60)
  })

  it('a correct streak raises the level, says so, and persists stats; a miss shows the answer kindly', () => {
    localStorage.setItem('fc_school_profile', 'layla')
    render(<SchoolTab rng={seededRng(9)} />)
    fireEvent.click(screen.getByRole('button', { name: /^Science/ }))
    expect(screen.getByText(/Level 1/)).toBeTruthy()
    tapCorrect()
    expect(screen.getByText(/🎉/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Next/ }))
    tapCorrect(); fireEvent.click(screen.getByRole('button', { name: /Next/ }))
    tapCorrect()
    expect(screen.getByText(/Level up! You’re on level 2/)).toBeTruthy()
    const s = stored().players.layla.science
    expect(s).toMatchObject({ answered: 3, correct: 3, level: 2, bestStreak: 3, sessions: 1 })
    expect(s.lastPlayed).toBeGreaterThan(0)
    fireEvent.click(screen.getByRole('button', { name: /Next/ }))
    tapWrong()
    expect(screen.getByText(/The answer is/)).toBeTruthy()
    expect(stored().players.layla.science).toMatchObject({ answered: 4, correct: 3, streak: 0, bestStreak: 3 })
  })

  it('answers lock after one tap (no double counting)', () => {
    localStorage.setItem('fc_school_profile', 'layla')
    render(<SchoolTab rng={seededRng(4)} />)
    fireEvent.click(screen.getByRole('button', { name: /^Technology/ }))
    const [a, b] = optionButtons()
    fireEvent.click(a); fireEvent.click(b); fireEvent.click(a)
    expect(stored().players.layla.technology.answered).toBe(1)
  })

  it('two misses in a row ease the level back down', () => {
    localStorage.setItem('fc_school_profile', 'giselle')
    localStorage.setItem('fc_school_stats_v1', JSON.stringify({ version: 1, players: { giselle: { geography: { answered: 6, correct: 6, level: 3, streak: 0, bestStreak: 6, misses: 0, sessions: 1, lastPlayed: 1 } } } }))
    render(<SchoolTab rng={seededRng(1)} />)
    fireEvent.click(screen.getByRole('button', { name: /^Geography/ }))
    tapWrong(); fireEvent.click(screen.getByRole('button', { name: /Next/ }))
    tapWrong()
    expect(stored().players.giselle.geography).toMatchObject({ level: 2, sessions: 2, answered: 8 })
  })

  it('stats are kept per kid: switching players does not mix them', () => {
    localStorage.setItem('fc_school_profile', 'layla')
    render(<SchoolTab rng={seededRng(2)} />)
    fireEvent.click(screen.getByRole('button', { name: /^Science/ })); tapCorrect()
    fireEvent.click(screen.getByRole('button', { name: 'switch player' }))
    fireEvent.click(screen.getByRole('button', { name: /Giselle/ }))
    fireEvent.click(screen.getByRole('button', { name: /^Science/ }))
    expect(screen.getByText(/Level 1 · 🔥 0/)).toBeTruthy()
    expect(stored().players.layla.science.answered).toBe(1)
    expect(stored().players.giselle.science.answered).toBe(0)
  })
})

describe('progress view', () => {
  it('tapping the player’s name shows per-subject %, level, streak, sessions and last played', () => {
    localStorage.setItem('fc_school_profile', 'layla')
    render(<SchoolTab rng={seededRng(9)} />)
    fireEvent.click(screen.getByRole('button', { name: /^Science/ }))
    tapCorrect(); fireEvent.click(screen.getByRole('button', { name: /Next/ }))
    tapCorrect(); fireEvent.click(screen.getByRole('button', { name: /Next/ }))
    tapWrong()
    fireEvent.click(screen.getByRole('button', { name: /Layla: see progress/ }))
    const sci = screen.getByRole('region', { name: 'Science progress' })
    expect(within(sci).getByText('67%')).toBeTruthy()
    expect(within(sci).getByText(/Level 1 of 3/)).toBeTruthy()
    expect(within(sci).getByText(/2\/3 right · best streak 2 · 1 session · last played/)).toBeTruthy()
    expect(within(screen.getByRole('region', { name: 'Math progress' })).getByText(/Not played|0\/0 right/)).toBeTruthy()
    expect(screen.getByText(/Layla · 1st grade/)).toBeTruthy()
    expect(screen.getByText(/2 of 3 right overall \(67%\)/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Back to subjects' }))
    expect(screen.getByText(/Hi Layla!/)).toBeTruthy()
  })
})

describe('when the device refuses to save', () => {
  it('keeps working and tells the grown-up instead of failing silently', () => {
    localStorage.setItem('fc_school_profile', 'layla')
    render(<SchoolTab rng={seededRng(9)} />)
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota') })
    fireEvent.click(screen.getByRole('button', { name: /^Science/ }))
    tapCorrect()
    expect(screen.getByRole('alert').textContent).toMatch(/not saving progress/)
    expect(screen.getByText(/🎉/)).toBeTruthy()
  })
})

describe('read aloud', () => {
  it('speaks symbols as words and is only offered when the browser can speak', () => {
    expect(speakable('3 + 4 = ?')).toBe('3 plus 4 equals ?')
    expect(speakable('7 − 2 = ?')).toBe('7 minus 2 equals ?')
    expect(speakable('6 × 7 = ?')).toBe('6 times 7 equals ?')
    expect(speakable('3/8 + 2/8')).toBe('3 over 8 plus 2 over 8')
    localStorage.setItem('fc_school_profile', 'layla')
    render(<SchoolTab rng={seededRng(3)} />)
    fireEvent.click(screen.getByRole('button', { name: /^Math/ }))
    expect(screen.queryByRole('button', { name: /Read the question out loud/ })).toBeNull()
    cleanup()
    const speak = vi.fn(); const cancel = vi.fn()
    vi.stubGlobal('speechSynthesis', { speak, cancel })
    vi.stubGlobal('SpeechSynthesisUtterance', class { text: string; constructor(text: string) { this.text = text } })
    render(<SchoolTab rng={seededRng(3)} />)
    fireEvent.click(screen.getByRole('button', { name: /^Math/ }))
    fireEvent.click(screen.getByRole('button', { name: /Read the question out loud/ }))
    expect(speak).toHaveBeenCalledTimes(1)
    expect(speak.mock.calls[0][0].text).toMatch(/A: /)
  })
})
