// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { FORGE_TOOLS } from '../forgeTools'
import { reviewToolCall, toolExpertLessons, recordCorrections, loadExpertLedger, withNextStep } from './index'
import { canonicalToolName } from './nameExpert'

const env = { tools: FORGE_TOOLS, owner: 'DeviousDevv303', repo: 'forgeclaw' }
const call = (name: string, input: Record<string, unknown>) => ({ id: 'c1', name, input })

describe('name expert', () => {
  it('maps the names other frameworks use to the ForgeClaw tool', () => {
    expect(reviewToolCall(call('read_file', { path: 'a.ts' }), env).call.name).toBe('github_read_file')
    expect(reviewToolCall(call('bash', { command: 'ls' }), env).call.name).toBe('shell_exec')
    expect(reviewToolCall(call('functions.web_search', { query: 'x' }), env).call.name).toBe('web_search')
    expect(reviewToolCall(call('githubReadFile', { path: 'a.ts' }), env).call.name).toBe('github_read_file')
    expect(reviewToolCall(call('github_reed_file', { path: 'a.ts' }), env).call.name).toBe('github_read_file')
    expect(canonicalToolName('tools:WebSearch')).toBe('web_search')
  })
  it('renames only to an offered tool, and leaves an unplaceable name alone', () => {
    const offered = new Set(['web_search'])
    expect(reviewToolCall(call('read_file', { path: 'a' }), { ...env, offered }).call.name).toBe('read_file')
    const unknown = reviewToolCall(call('summon_dragon', { x: 1 }), env)
    expect(unknown.call.name).toBe('summon_dragon')
    expect(unknown.corrections).toEqual([])
  })
})

describe('argument expert', () => {
  it('fixes synonym and camelCase keys and the types the schema states', () => {
    const v = reviewToolCall(call('github_read_file', { file: 'src/App.tsx', startLine: '40' }), env)
    expect(v.call.input).toEqual({ path: 'src/App.tsx', start_line: 40 })
    expect(v.corrections.map(c => c.rule)).toEqual(expect.arrayContaining(['alias:github_read_file:file->path', 'alias:github_read_file:start_line->start_line', 'coerce:github_read_file:start_line:number']))
    expect(reviewToolCall(call('web_search', { q: 'ufc tonight' }), env).call.input).toEqual({ query: 'ufc tonight' })
    expect(reviewToolCall(call('shell_exec', { cmd: 'ls' }), env).call.input).toMatchObject({ command: 'ls' })
  })
  it('refuses a missing required argument with the fix, and never guesses it', () => {
    const v = reviewToolCall(call('github_read_file', {}), env)
    expect(v.refusal).toMatch(/^\[TOOL ERROR\] github_read_file was not run: missing "path" \(string: File path relative to repo root/)
    expect(v.refusal).toContain('Call github_read_file again with {"path":"<path>"}')
  })
  it('a correct call comes back as the same object, with no corrections', () => {
    const c = call('github_read_file', { path: 'src/App.tsx' })
    const v = reviewToolCall(c, env)
    expect(v.call).toBe(c)
    expect(v.corrections).toEqual([])
    expect(v.refusal).toBeUndefined()
  })
  it('is idempotent: a corrected call needs no second correction', () => {
    const once = reviewToolCall(call('read_file', { file: 'https://github.com/DeviousDevv303/forgeclaw/blob/main/src/App.tsx' }), env)
    const twice = reviewToolCall(once.call, env)
    expect(twice.corrections).toEqual([])
    expect(twice.call).toBe(once.call)
  })
})

describe('family experts', () => {
  it('turns a GitHub URL into the repository path and its branch', () => {
    const v = reviewToolCall(call('github_read_file', { path: 'https://github.com/DeviousDevv303/forgeclaw/blob/main/src/lib/elapsed.ts' }), env)
    expect(v.call.input.path).toBe('src/lib/elapsed.ts')
    expect(v.call.input.owner).toBe('DeviousDevv303')
    expect(v.call.input.repo).toBe('forgeclaw')
  })
  it('strips ./, / and an owner/repo prefix; splits owner/repo', () => {
    expect(reviewToolCall(call('github_read_file', { path: './src/a.ts' }), env).call.input.path).toBe('src/a.ts')
    expect(reviewToolCall(call('github_read_file', { path: '/DeviousDevv303/forgeclaw/src/a.ts' }), env).call.input.path).toBe('src/a.ts')
    expect(reviewToolCall(call('github_read_file', { path: 'a.ts', repo: 'octo/demo' }), env).call.input).toMatchObject({ owner: 'octo', repo: 'demo' })
  })
  it('makes a shell command one bare line', () => {
    expect(reviewToolCall(call('shell_exec', { command: ['git', 'status'] }), env).call.input.command).toBe('git status')
    expect(reviewToolCall(call('shell_exec', { command: '$ ls -la' }), env).call.input.command).toBe('ls -la')
    expect(reviewToolCall(call('shell_exec', { command: '```bash\npwd\n```' }), env).call.input.command).toBe('pwd')
  })
  it('cuts a paragraph-long search to a search', () => {
    const long = 'what are the latest '.repeat(30)
    const q = String(reviewToolCall(call('web_search', { query: long }), env).call.input.query)
    expect(q.length).toBeLessThanOrEqual(300)
  })
})

describe('failure doctor', () => {
  it('names the next call after a missing file', () => {
    const out = withNextStep(call('github_read_file', { path: 'src/lib/missing.ts' }), '[TOOL ERROR] GitHub 404: Not Found')
    expect(out.startsWith('[TOOL ERROR] GitHub 404')).toBe(true)
    expect(out).toContain('[NEXT STEP] The path "src/lib/missing.ts" does not exist on that branch. Call github_list_files with path "src/lib"')
  })
  it('says not to repeat a Guardian-stopped call or a credential failure', () => {
    expect(withNextStep(call('github_write_file', {}), '[GUARDIAN BLOCK] needs co-sign')).toContain('Do not repeat this call')
    expect(withNextStep(call('gmail_read', {}), '[TOOL ERROR] 401 Unauthorized')).toContain('credential')
  })
  it('adds nothing when it has nothing specific', () => {
    expect(withNextStep(call('run_js', {}), '[TOOL ERROR] SyntaxError')).toBe('[TOOL ERROR] SyntaxError')
  })
})

describe('ledger and prompt lessons', () => {
  beforeEach(() => localStorage.clear())
  it('counts corrections and teaches the repeated ones for the offered tools only', () => {
    const fix = reviewToolCall(call('github_read_file', { file: 'a.ts' }), env)
    recordCorrections('github_read_file', fix.corrections)
    expect(toolExpertLessons(['github_read_file'])).toBe('') // once is not a lesson yet
    recordCorrections('github_read_file', fix.corrections)
    expect(loadExpertLedger()[0]).toMatchObject({ tool: 'github_read_file', count: 2 })
    const lessons = toolExpertLessons(['github_read_file'])
    expect(lessons).toContain('github_read_file takes "path", not "file". (corrected 2×)')
    expect(toolExpertLessons(['web_search'])).toBe('')
  })
})
