// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { BackgroundRunCard } from './BackgroundRunCard'

afterEach(cleanup)

describe('BackgroundRunCard', () => {
  it('renders steps in plain words with a live line, no raw JSON or model path', () => {
    render(<BackgroundRunCard startedAt={Date.now() - 65_000} steps={[
      { n: 1, at: 'a', kind: 'model', provider: 'nexus-intelligence', model: '@cf/qwen/qwen3.8-27b', stopReason: 'coding-tool-call' },
      { n: 2, at: 'a', kind: 'tool', tool: 'shell_exec', input: '{"command":"npm test"}', ok: true },
    ]} />)
    const card = screen.getByTestId('background-run-card')
    expect(card.textContent).toContain('Working in the background')
    expect(card.textContent).toContain('Ran a command')
    expect(card.textContent).toContain('npm test')
    expect(card.textContent).toContain('1:05')
    expect(screen.getByRole('status').textContent).toContain('Thinking…')
    expect(card.textContent).not.toContain('@cf/')
    expect(card.textContent).not.toContain('{"')
    expect(card.textContent).not.toContain('shell_exec')
  })
})
