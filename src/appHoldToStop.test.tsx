// @vitest-environment jsdom
// ForgeClaw — Copyright (c) 2026 DeviousDevv303 (Cristian). All Rights Reserved.
// Proprietary source-available license. Commercial use requires written permission. See LICENSE.
//
// Hold-to-stop for read-aloud (owner, 2026-12-10): Layla kept killing her stories with one
// accidental tap on the stop, so stopping speech takes a deliberate 5-second hold. Play stays
// one tap. These tests pin the 5-second contract at the exact duration the app passes, and the
// wiring in App.tsx that applies it to the speaking state only.
import { fireEvent, render, screen } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HoldToConfirmButton } from './components/HoldToConfirmButton'

afterEach(() => { vi.useRealTimers() })

describe('read-aloud stop: the 5-second hold', () => {
  it('a tap never stops, 4,999 ms of holding does not stop, the full 5,000 ms stops exactly once', () => {
    vi.useFakeTimers()
    const onConfirm = vi.fn()
    render(<HoldToConfirmButton onConfirm={onConfirm} holdMs={5000}>⏸</HoldToConfirmButton>)
    const button = screen.getByRole('button', { name: '⏸' })

    // The accident this guards against: a plain tap, then time passes — nothing happens.
    fireEvent.pointerDown(button)
    fireEvent.pointerUp(button)
    vi.advanceTimersByTime(10_000)
    expect(onConfirm).not.toHaveBeenCalled()

    // A long hold that stops 1 ms short still does not stop the story.
    fireEvent.pointerDown(button)
    vi.advanceTimersByTime(4_999)
    expect(onConfirm).not.toHaveBeenCalled()
    fireEvent.pointerUp(button)
    vi.advanceTimersByTime(10_000)
    expect(onConfirm).not.toHaveBeenCalled()

    // The deliberate full hold stops it, once.
    fireEvent.pointerDown(button)
    vi.advanceTimersByTime(5_000)
    expect(onConfirm).toHaveBeenCalledTimes(1)
    fireEvent.pointerUp(button)
    vi.advanceTimersByTime(10_000)
    expect(onConfirm).toHaveBeenCalledTimes(1)
  })

  it('App wires the speaking state to a 5-second hold and leaves play a plain button', () => {
    const src = readFileSync(`${process.cwd()}/src/App.tsx`, 'utf8')
    // The speaking message renders the hold-to-confirm stop at exactly 5,000 ms…
    expect(src).toMatch(/speakingId === msg\.id \? \([\s\S]*?HoldToConfirmButton[\s\S]*?holdMs=\{5000\}/)
    // …and the not-speaking state is still the plain one-tap play button.
    expect(src).toMatch(/<button onClick=\{\(\) => handleSpeak\(msg\.id, msg\.content\)\}[^>]*>▶<\/button>/)
  })
})
