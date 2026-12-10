// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { failedToolSummary } from './toolFailureSummary'

describe('failedToolSummary: a blocked turn names what failed instead of "(empty response)"', () => {
  it('names the last failed tool and the first line of its error', () => {
    expect(failedToolSummary([
      { name: 'web_search', output: 'ok', isError: false },
      { name: 'generate_image', output: '\nworkflow dispatch refused: 403 family code missing\nmore detail', isError: true },
    ])).toBe('The generate_image step failed: workflow dispatch refused: 403 family code missing')
  })
  it('is empty when nothing failed, and shortens a very long error', () => {
    expect(failedToolSummary([{ name: 'web_search', output: 'ok', isError: false }])).toBe('')
    const long = failedToolSummary([{ name: 'x', output: 'e'.repeat(500), isError: true }])
    expect(long.length).toBeLessThan(260); expect(long.endsWith('...')).toBe(true)
  })
  it('an error with no text still says which step failed', () => {
    expect(failedToolSummary([{ name: 'nexus_reason', output: '  \n ', isError: true }])).toBe('The nexus_reason step failed.')
  })
})
