import { describe, expect, it } from 'vitest'
import { closeJsonPrefix, recoverMalformedToolCalls } from './toolCallRecovery'
import { parseManualToolCalls } from './manualToolMode'

const OFFERED = new Set(['github_read_file', 'github_repo_state', 'github_write_file'])

describe('tool-call recovery', () => {
  it('a read call cut off after a complete value (the 2026-12-18 shape) is sent back, not completed by guess', () => {
    const text = 'PHASE 5 — NEXT ACTIONS: read the runner.\n```tool_call\n{"name":"github_read_file","arguments":{"path":"src/lib/queryRunner/headlessLoop.ts"'
    expect(parseManualToolCalls(text)).toEqual([])
    const out = recoverMalformedToolCalls(text, OFFERED)
    expect(out.calls).toEqual([expect.objectContaining({ name: 'github_read_file', input: {}, parseError: expect.stringContaining('cut off') })])
    expect(out.text).toBe('PHASE 5 — NEXT ACTIONS: read the runner.')
  })

  it('a cut-off number is never completed (pr_number 1 of 123 would read the wrong PR)', () => {
    const out = recoverMalformedToolCalls('{"name":"github_repo_state","arguments":{"pr_number":1', OFFERED)
    expect(out.calls[0].parseError).toBeTruthy()
  })

  it('a complete write call described inside prose is left as prose, never dispatched (Guardian review HIGH-1)', () => {
    const text = 'Done. For reference, the call would be {"name":"github_write_file","arguments":{"path":"x","content":"y"}} — I did not run it.'
    expect(recoverMalformedToolCalls(text, OFFERED)).toEqual({ calls: [], notes: [], text })
  })

  it('a call with no arguments object is sent back, not run with {}', () => {
    const out = recoverMalformedToolCalls('```tool_call\n{"name":"github_write_file",}\n```', OFFERED)
    expect(out.calls[0]).toMatchObject({ name: 'github_write_file', input: {} })
    expect(out.calls[0].parseError).toBeTruthy()
  })

  it('repairs a trailing comma and an unclosed fence on a complete call', () => {
    const out = recoverMalformedToolCalls('```tool_call\n{"name":"github_write_file","arguments":{"path":"a","content":"b",},}\n', OFFERED)
    expect(out.calls[0]).toMatchObject({ name: 'github_write_file', input: { path: 'a', content: 'b' } })
    expect(out.calls[0].parseError).toBeUndefined()
  })

  it('never runs a call cut off inside a value: it comes back with parseError', () => {
    const out = recoverMalformedToolCalls('{"name":"github_read_file","arguments":{"path":"src/lib/que', OFFERED)
    expect(out.calls).toEqual([expect.objectContaining({ name: 'github_read_file', input: {}, parseError: expect.stringContaining('cut off inside') })])
  })

  it('never completes a write tool by guessing its closing brackets', () => {
    const out = recoverMalformedToolCalls('```tool_call\n{"name":"github_write_file","arguments":{"path":"a","content":"b"', OFFERED)
    expect(out.calls[0]).toMatchObject({ name: 'github_write_file', input: {} })
    expect(out.calls[0].parseError).toBeTruthy()
  })

  it('refuses a call cut off after an argument name', () => {
    expect(closeJsonPrefix('{"name":"x","arguments":{"path"')).toMatchObject({ ok: false })
    expect(closeJsonPrefix('{"name":"x","arguments":{"path":')).toMatchObject({ ok: false })
  })

  it('leaves prose and unoffered tool names alone', () => {
    expect(recoverMalformedToolCalls('Here is the plan. No call.', OFFERED).calls).toEqual([])
    expect(recoverMalformedToolCalls('{"name":"github_create_repo","arguments":{"name":"x"', OFFERED).calls).toEqual([])
    expect(recoverMalformedToolCalls('The config is {"name": "forgeclaw", "version": "1"}', OFFERED).calls).toEqual([])
  })
})
