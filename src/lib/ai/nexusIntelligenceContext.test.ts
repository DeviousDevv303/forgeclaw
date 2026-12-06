import { describe, expect, it } from 'vitest'
import {
  buildNexusPrompt,
  buildNexusTranscript,
  parseNexusSegment,
  stripNexusGrammar,
  NEXUS_PROMPT_MAX_CHARS,
} from './nexusIntelligenceContext'
import type { AIMessage } from './types'

describe('buildNexusPrompt', () => {
  it('puts the current task last and flattens prior turns ahead of it', () => {
    const prompt = buildNexusPrompt(
      [
        { role: 'user', content: 'first question' },
        { role: 'assistant', content: 'first answer' },
      ],
      'second question',
    )
    expect(prompt).toBe('first question\nfirst answer\nsecond question')
  })

  it('drops the oldest history first when the budget bites, keeping the current task', () => {
    const prior = Array.from({ length: 40 }, (_, i) => ({ role: 'user' as const, content: `old turn ${i} ${'x'.repeat(60)}` }))
    const prompt = buildNexusPrompt(prior, 'the current task')
    expect(prompt.length).toBeLessThanOrEqual(NEXUS_PROMPT_MAX_CHARS)
    expect(prompt.endsWith('the current task')).toBe(true)
    expect(prompt).not.toContain('old turn 0')
  })

  it('skips tool messages in the flattened history', () => {
    const prompt = buildNexusPrompt(
      [{ role: 'tool', content: 'raw tool output' }, { role: 'user', content: 'kept' }],
      'now',
    )
    expect(prompt).toBe('kept\nnow')
  })
})

describe('buildNexusTranscript', () => {
  const turn: AIMessage[] = [
    { role: 'user', content: 'read package.json' },
    { role: 'assistant', content: '', tool_calls: [{ id: 'b1', name: 'nexus_reason', input: { task: 'read package.json' } }] },
    { role: 'tool', tool_call_id: 'b1', content: '✓ Nexus Intelligence completed as nexus-1 on o/r@main.\nStages: x\nRun: u\n\n<|route:tool|><|call|>{"name":"github_read_file","arguments":{"path":"package.json"}}<|/call|>' },
    { role: 'assistant', content: '', tool_calls: [{ id: 'c1', name: 'github_read_file', input: { path: 'package.json' } }] },
    { role: 'tool', tool_call_id: 'c1', content: '{"name":"forgeclaw"}' },
  ]

  it('rebuilds the call/result spans and skips nexus_reason itself', () => {
    const { transcript, calls } = buildNexusTranscript(turn)
    expect(calls).toBe(1)
    expect(transcript).toBe('<|route:tool|><|call|>{"name":"github_read_file","arguments":{"path":"package.json"}}<|/call|><|result:ok|>{"name":"forgeclaw"}<|/result|>')
  })

  it('marks failed tool results as result:error', () => {
    const failed: AIMessage[] = [
      { role: 'assistant', content: '', tool_calls: [{ id: 'c1', name: 'shell_exec', input: { command: 'ls' } }] },
      { role: 'tool', tool_call_id: 'c1', content: '[TOOL ERROR] boom' },
    ]
    const { transcript } = buildNexusTranscript(failed)
    expect(transcript).toContain('<|result:error|>[TOOL ERROR] boom<|/result|>')
  })

  it('ignores calls whose result has not arrived yet', () => {
    const pending: AIMessage[] = [
      { role: 'assistant', content: '', tool_calls: [{ id: 'c1', name: 'github_read_file', input: { path: 'x' } }] },
    ]
    expect(buildNexusTranscript(pending)).toEqual({ transcript: '', calls: 0 })
  })
})

describe('parseNexusSegment', () => {
  it('parses the frozen Run 25 v1 tool-call output verbatim', () => {
    // run25/eval/v1.jsonl, ev1-tool_choice-001 — the graded prediction this provider serves.
    const parsed = parseNexusSegment('<|route:tool|><|call|>{"name":"github_read_file","arguments":{"path":"package.json"}}<|/call|>')
    expect(parsed).toMatchObject({ kind: 'call', name: 'github_read_file', input: { path: 'package.json' } })
  })

  it('parses a direct answer with its evidence token', () => {
    const parsed = parseNexusSegment('<|route:direct|><|ev:not_verified|><|answer|>Glad to help.<|/answer|><|end|>')
    expect(parsed).toMatchObject({ kind: 'answer', text: 'Glad to help.' })
  })

  it('parses a continuation answer (no route token after a result)', () => {
    const parsed = parseNexusSegment('<|ev:verified|><|answer|>Here is what the tool returned above.<|/answer|><|end|>')
    expect(parsed).toMatchObject({ kind: 'answer', text: 'Here is what the tool returned above.' })
  })

  it('surfaces a runner failure instead of rendering it as an answer', () => {
    const parsed = parseNexusSegment('[NEXUS RUN FAILED] checkpoint sha256 mismatch')
    expect(parsed).toMatchObject({ kind: 'failed', message: 'checkpoint sha256 mismatch' })
  })

  it('fails an empty segment', () => {
    expect(parseNexusSegment('   ')).toMatchObject({ kind: 'failed' })
  })

  it('fails a segment whose call never closed (the decoder dead-ended mid-call)', () => {
    // The live gibberish shape: a corrupted number in the arguments and no <|/call|> —
    // the raw call JSON must fail the segment, never render as the chat answer.
    const parsed = parseNexusSegment('<|route:tool|><|call|>{"name":"funds_propose","arguments":{"max_stake":0.57306e-306300')
    expect(parsed).toMatchObject({ kind: 'failed', message: 'Nexus Intelligence produced a tool call that did not finish (its segment ended mid-call), so there is no answer to show.' })
  })

  it('fails a closed call whose JSON does not parse', () => {
    const parsed = parseNexusSegment('<|route:tool|><|call|>{"name":"funds_propose","arguments":{"max_stake":}}<|/call|>')
    expect(parsed).toMatchObject({ kind: 'failed', message: 'Nexus Intelligence produced a tool call that did not finish (its segment ended mid-call), so there is no answer to show.' })
  })

  it('marks truncated-call failures (and only those) for the segment retry', () => {
    // Both truncation shapes — unclosed call and closed call with broken JSON —
    // carry the flag the router's bounded re-request keys on.
    expect(parseNexusSegment('<|route:tool|><|call|>{"name":"funds_propose","arguments":{"max_stake":0.57')).toMatchObject({ kind: 'failed', truncatedCall: true })
    expect(parseNexusSegment('<|route:tool|><|call|>{"name":"funds_propose","arguments":{"max_stake":}}<|/call|>')).toMatchObject({ kind: 'failed', truncatedCall: true })
    expect(parseNexusSegment('[NEXUS RUN FAILED] checkpoint sha256 mismatch')).not.toMatchObject({ truncatedCall: true })
    expect(parseNexusSegment('   ')).not.toMatchObject({ truncatedCall: true })
  })

  it('strips grammar from unstructured text instead of dropping it', () => {
    expect(stripNexusGrammar('<|route:direct|>plain words<|end|>')).toBe('plain words')
    expect(parseNexusSegment('<|route:defer|>I need the file path first.')).toMatchObject({ kind: 'answer', text: 'I need the file path first.' })
  })
})

describe('Nexus follow-up context: ForgeClaw-authored text is not conversation', () => {
  it('feeds the model only its own words from earlier replies, not the notes the app appended', async () => {
    const { NEXUS_TEXT_ANSWER_NOTE, NEXUS_TRIM_NOTE } = await import('./nexusIntelligenceContext')
    const prompt = buildNexusPrompt(
      [
        { role: 'user', content: 'what is the package name?' },
        { role: 'assistant', content: `The package is named forgeclaw.\n\n${NEXUS_TRIM_NOTE}\n\n${NEXUS_TEXT_ANSWER_NOTE}` },
      ],
      'and the version?',
    )
    expect(prompt).toBe('what is the package name?\nThe package is named forgeclaw.\nand the version?')
  })

  it('drops replies that were entirely the app speaking (generator line, call cap, simulation notice, search provenance)', async () => {
    const { NEXUS_IMAGE_GENERATOR_NOTE } = await import('./nexusIntelligenceContext')
    const { SIMULATION_UNAVAILABLE_NOTICE } = await import('../simulationRequest')
    const prompt = buildNexusPrompt(
      [
        { role: 'user', content: 'draw a fox' }, { role: 'assistant', content: NEXUS_IMAGE_GENERATOR_NOTE },
        { role: 'user', content: 'run a simulation' }, { role: 'assistant', content: SIMULATION_UNAVAILABLE_NOTICE },
        { role: 'user', content: 'fix everything' }, { role: 'assistant', content: 'Nexus Intelligence reached its 6-call loop limit still mid-task. Its last segment was a call to `shell_exec` that was not run.' },
        { role: 'user', content: 'search the web for a quokka then draw one' }, { role: 'assistant', content: 'Searched the web first ("a quokka") and used what it found as reference for this picture.' },
      ],
      'thanks',
    )
    expect(prompt).toBe('draw a fox\nrun a simulation\nfix everything\nsearch the web for a quokka then draw one\nthanks')
  })

  it('keeps the photo analysis itself and removes only the attribution line after it', () => {
    const analysis = 'A red car parked beside a brick wall.'
    const viaNexus = `${analysis}\n\nPhoto analyzed by ForgeClaw's vision workflow (Qwen2-VL-2B via GitHub Actions); the text-only Nexus checkpoint was not asked to interpret the image.`
    const viaQwen = `${analysis}\n\n(Looked at by Qwen2-VL-2B via GitHub Actions)`
    expect(buildNexusPrompt([{ role: 'assistant', content: viaNexus }], 'what color is the car?')).toBe(`${analysis}\nwhat color is the car?`)
    expect(buildNexusPrompt([{ role: 'assistant', content: viaQwen }], 'what color is the car?')).toBe(`${analysis}\nwhat color is the car?`)
  })

  // The live prompt of 2026-12-06 05:50 (nexus-1796536244077-o7xk3q): the BLOCKED notice of an earlier turn reached the
  // checkpoint as a line of conversation ahead of "What's your theory on life".
  it('drops the completion notices the app appends (STATUS / PRIMARY REASONING) and keeps the words before them', () => {
    const blockedOnly = "STATUS: BLOCKED\nA requested tool execution failed and was not successfully resolved; the task was not accepted as complete.\n\n— ForgeClaw"
    const withAnswer = 'Here is the plan.\n\nSTATUS: BLOCKED\nRepository evidence was not obtained from an actual GitHub tool result; the model response was not accepted as completion.'
    const primary = 'Partial answer.\n\nPRIMARY REASONING: Qwen failed at dispatch. No fallback model was invoked.\nworkflow not found'
    const prior = [
      { role: 'user', content: 'Generate me Rick and Morty image of an unseen episode' }, { role: 'assistant', content: blockedOnly },
      { role: 'user', content: 'make a plan' }, { role: 'assistant', content: withAnswer },
      { role: 'user', content: 'go on' }, { role: 'assistant', content: primary },
    ]
    expect(buildNexusPrompt(prior, "What's your theory on life")).toBe(
      "Generate me Rick and Morty image of an unseen episode\nmake a plan\nHere is the plan.\ngo on\nPartial answer.\nWhat's your theory on life")
  })
})
