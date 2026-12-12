import { describe, expect, it } from 'vitest'
import { classifyOsintTarget, formatOsint, OSINT_CHILD_TOOLS, OSINT_IMAGE_TARGET, OSINT_SOURCES, OSINT_USAGE, osintChildSystemPrompt, parseOsintCommand, parseOsintPlan, type OsintOutcome } from './osint'

describe('parseOsintCommand', () => {
  it('requires the whole message and returns usage for bare or too-short commands', () => {
    expect(parseOsintCommand('hello /osint bob')).toBeNull()
    expect(parseOsintCommand('/osint')).toEqual({ kind: 'usage', message: OSINT_USAGE })
    expect(parseOsintCommand('/osint x')).toEqual({ kind: 'usage', message: OSINT_USAGE })
  })

  it.each([
    ['/osint @alice', '@alice', 'username'],
    ['/osint alice@example.org', 'alice@example.org', 'email'],
    ['/osint +1 (303) 555-0199', '+1 (303) 555-0199', 'phone'],
    ['/osint example.org', 'example.org', 'domain-ip'],
    ['/osint 203.0.113.12', '203.0.113.12', 'domain-ip'],
    ['/osint Ada Lovelace', 'Ada Lovelace', 'person-name'],
    ['/osint public procurement reform', 'public procurement reform', 'topic'],
  ] as const)('classifies %j', (text, target, targetType) => {
    expect(parseOsintCommand(text)).toEqual({ kind: 'run', target, targetType })
  })

  it('caps the target without changing the command shape', () => {
    const result = parseOsintCommand(`/osint ${'a'.repeat(2_000)}`)
    expect(result?.kind).toBe('run')
    if (result?.kind === 'run') expect(result.target.length).toBe(1_200)
  })

  it('runs an image pass for a bare or too-short command when an image is attached', () => {
    expect(parseOsintCommand('/osint', { hasImage: true })).toEqual({ kind: 'run', target: OSINT_IMAGE_TARGET, targetType: 'image' })
    expect(parseOsintCommand('/osint x', { hasImage: true })).toEqual({ kind: 'run', target: OSINT_IMAGE_TARGET, targetType: 'image' })
    expect(parseOsintCommand('/osint')).toEqual({ kind: 'usage', message: OSINT_USAGE })
  })

  it('keeps the text target classification when an image rides along as evidence', () => {
    expect(parseOsintCommand('/osint @alice', { hasImage: true })).toEqual({ kind: 'run', target: '@alice', targetType: 'username' })
    expect(parseOsintCommand('/osint example.org', { hasImage: true })).toEqual({ kind: 'run', target: 'example.org', targetType: 'domain-ip' })
  })
})

describe('OSINT target rules and source map', () => {
  it('keeps only the seven supported target categories', () => {
    expect(Object.keys(OSINT_SOURCES).sort()).toEqual(['domain-ip', 'email', 'image', 'person-name', 'phone', 'topic', 'username'])
    expect(OSINT_CHILD_TOOLS).toEqual(['web_search', 'http_fetch'])
  })

  it('labels evidence and never invites non-GET research', () => {
    const prompt = osintChildSystemPrompt({ role: 'reader', task: 'find public facts', tools: ['web_search'], droppedTools: ['shell_exec'] })
    expect(prompt).toContain('CONFIRMED FINDING')
    expect(prompt).toContain('CLAIM')
    expect(prompt).toContain('UNCHECKED SOURCE')
    expect(prompt).toContain('non-GET')
  })
})

describe('parseOsintPlan', () => {
  it('filters ungranted tools and rejects duplicate work', () => {
    const plan = parseOsintPlan(JSON.stringify({ agents: [
      { role: 'web', task: 'Search public pages for the target.', tools: ['web_search', 'shell_exec'] },
      { role: 'pages', task: 'Fetch public pages for the target.', tools: ['http_fetch'] },
    ] }))
    expect(plan).toMatchObject({ ok: true })
    if (plan.ok) {
      expect(plan.agents[0].tools).toEqual(['web_search'])
      expect(plan.agents[0].droppedTools).toEqual(['shell_exec'])
    }
    expect(parseOsintPlan(JSON.stringify({ agents: [
      { task: 'same target lane' }, { task: 'same target lane' },
    ] }))).toMatchObject({ ok: false, reason: 'the plan gives two agents the same task' })
  })
})

describe('classifyOsintTarget', () => {
  it('does not mistake a sentence for a username', () => {
    expect(classifyOsintTarget('who is Ada Lovelace')).toBe('topic')
  })
})

describe('formatOsint image analysis', () => {
  const base: OsintOutcome = { target: OSINT_IMAGE_TARGET, targetType: 'image', results: [], synthesis: null }

  it('prints the image analysis as its own labeled section', () => {
    const text = formatOsint({ ...base, imageAnalysis: 'Visible text: @alice. A profile screenshot.' }, 'Kimi · test')
    expect(text).toContain('Attached image analysis (user-supplied image, analyzed directly by the hosted model):')
    expect(text).toContain('Visible text: @alice.')
  })

  it('prints a legible FAILED line instead of dropping a failed analysis', () => {
    const text = formatOsint({ ...base, imageError: 'the image analysis step failed (boom)' }, 'Kimi · test')
    expect(text).toContain('Attached image analysis FAILED: the image analysis step failed (boom)')
  })

  it('prints no image section when the pass had no image', () => {
    const text = formatOsint({ target: 'example.org', targetType: 'domain-ip', results: [], synthesis: null }, 'Kimi · test')
    expect(text).not.toContain('Attached image analysis')
  })
})
