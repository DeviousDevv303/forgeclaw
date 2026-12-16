import { describe, expect, it } from 'vitest'
import type { QueryRunStep } from './protocol'
import { progressView, shortModelName, toolDetail, toolTitle } from './progressView'

const at = '2026-12-16T00:00:00Z'
// The exact shape the owner saw raw in the bubble (2026-12-16 screenshot).
const STEPS: QueryRunStep[] = [
  { n: 1, at, kind: 'model', provider: 'nexus-intelligence', model: '@cf/qwen/qwen3.8-27b', stopReason: 'coding-tool-call' },
  { n: 2, at, kind: 'tool', tool: 'shell_exec', input: '{"command":"git log --oneline -5","cwd":"."}', ok: true, output: 'abc' },
  { n: 3, at, kind: 'model', provider: 'nexus-intelligence', model: '@cf/qwen/qwen3.8-27b', stopReason: 'coding-tool-call' },
  { n: 4, at, kind: 'tool', tool: 'github_read_file', input: '{"path":"src/App.tsx","ref":"main"', ok: false, output: 'not found' },
]

describe('progressView', () => {
  it('turns tool names into plain words and JSON input into one detail', () => {
    expect(toolTitle('shell_exec')).toBe('Ran a command')
    expect(toolDetail('{"command":"ls -la"}')).toBe('ls -la')
    // truncated JSON still yields the value, never raw JSON
    expect(toolDetail('{"path":"src/App.tsx","ref":"ma')).toBe('src/App.tsx')
    expect(shortModelName('@cf/qwen/qwen3.8-27b')).toBe('qwen3.8-27b')
  })

  it('folds model steps away and never shows raw JSON or model paths', () => {
    const view = progressView(STEPS)
    expect(view.rows.map(r => [r.state, r.title, r.detail])).toEqual([
      ['done', 'Ran a command', 'git log --oneline -5'],
      ['failed', 'Read a file', 'src/App.tsx'],
    ])
    const all = JSON.stringify(view)
    expect(all).not.toContain('@cf/')
    expect(all).not.toContain('{\\"')
    expect(all).not.toContain('coding-tool-call')
  })

  it('says what it is doing now', () => {
    expect(progressView([]).current.title).toBe('Starting the runner')
    expect(progressView(STEPS.slice(0, 1)).current.title).toBe('Working')
  })

  it('keeps the timeline short and counts what it hides', () => {
    const many: QueryRunStep[] = Array.from({ length: 9 }, (_, i) => ({ n: i, at, kind: 'tool', tool: 'web_search', input: `{"query":"q${i}"}`, ok: true }))
    const view = progressView(many)
    expect(view.rows).toHaveLength(5)
    expect(view.hidden).toBe(4)
    expect(view.rows.at(-1)!.detail).toBe('q8')
  })
})
