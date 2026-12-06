// @vitest-environment jsdom
// App-level: under the owner's ruling of 2026-12-06 ("Qwen answers, Nexus learns"), a Nexus turn whose first segment is a
// text answer is answered by Qwen, labelled as Qwen's. The segment below is the live loop of nexus-1796536244077-o7xk3q.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

type ToolCallLike = { id?: string; name: string; input: Record<string, unknown> }
type ToolContextLike = { actor?: string; providerId?: string; actingProvider?: string }
const executeCalls: Array<{ call: ToolCallLike; ctx: ToolContextLike }> = []

const ORIGINAL = 'export const value = 1\n'
const READ_RESULT = `File: src/example.ts (${ORIGINAL.length} bytes)\n\`\`\`\n${ORIGINAL}\n\`\`\``
const QWEN_RESULT = '✓ Qwen/Qwen3-8B completed as qwen-test on DeviousDevv303/forgeclaw@main; checkpoint=qwen3-8b.\nStages: dispatch=accepted.\nRun: https://github.com/DeviousDevv303/forgeclaw/actions/runs/1\n\nLife is matter that learned to keep a record of itself.'
const NEXUS_RESULT = '✓ Nexus Intelligence completed as test-run on DeviousDevv303/forgeclaw@main.\n' +
  'Stages: dispatch=accepted; checkpoint=nexus-run38-sha256-21d24937f5e8.\n' +
  'Run: https://github.com/DeviousDevv303/forgeclaw/actions/runs/2\n\n' +
  '<|route:direct|><|ev:not_verified|><|answer|>Agentelligentelow as a more systems own evidence. This is: Bimpnce is not as ordered of intelligentelligentelligentelligent property.<|/answer|><|end|>'

const originalDescriptors: Array<{ target: object; key: PropertyKey; descriptor?: PropertyDescriptor }> = []
function preserveDescriptor(target: object, key: PropertyKey) {
  originalDescriptors.push({ target, key, descriptor: Object.getOwnPropertyDescriptor(target, key) })
}

beforeEach(() => {
  vi.resetModules()
  localStorage.clear()
  localStorage.setItem('gh_token', 'test-token')
  localStorage.setItem('fm_provider', 'nexus-intelligence')
  // The key itself is never needed by these tests; the persisted unlocked flag gates tool exposure.
  localStorage.setItem('fc_sculpt_key_v1', JSON.stringify({ salt: 'test-salt', hash: 'test-hash', iterations: 1 }))
  localStorage.setItem('fc_sculpt_unlocked_v1', '1')
  executeCalls.length = 0

  vi.doMock('./lib/forgeTools', async (load) => {
    const actual = await load<typeof import('./lib/forgeTools')>()
    return {
      ...actual,
      executeTool: async (call: ToolCallLike, ctx: ToolContextLike) => {
        executeCalls.push({ call, ctx })
        switch (call.name) {
          case 'github_read_file': return READ_RESULT
          case 'qwen_reason': return QWEN_RESULT
          case 'sculpt_self': return '✓ Self-sculpt build-validated and proposed as pull request #2'
          case 'shell_patch': return '✓ Shell patch build-validated and proposed as pull request #1'
          case 'nexus_reason': return NEXUS_RESULT
          default: return `[TOOL ERROR] Unexpected test tool: ${call.name}`
        }
      },
    }
  })

  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 404 })))
  for (const [target, key] of [
    [window, 'matchMedia'],
    [window, 'speechSynthesis'],
    [navigator, 'languages'],
    [HTMLCanvasElement.prototype, 'getContext'],
    [Element.prototype, 'scrollIntoView'],
  ] as Array<[object, PropertyKey]>) preserveDescriptor(target, key)
  Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }) })
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  HTMLCanvasElement.prototype.getContext = (() => null) as unknown as typeof HTMLCanvasElement.prototype.getContext
  Element.prototype.scrollIntoView = () => {}
  Object.defineProperty(window, 'speechSynthesis', { configurable: true, writable: true, value: { getVoices: () => [], speak() {}, cancel() {}, pause() {}, resume() {}, onvoiceschanged: null } })
  Object.defineProperty(navigator, 'languages', { configurable: true, value: ['en-US'] })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  for (const { target, key, descriptor } of originalDescriptors.splice(0).reverse()) {
    if (descriptor) Object.defineProperty(target, key, descriptor)
    else Reflect.deleteProperty(target, key)
  }
  vi.doUnmock('./lib/forgeTools')
  vi.resetModules()
})

async function renderNexusAppAndSubmit(prompt: string) {
  const { default: App } = await import('./App')
  render(<App />)
  const box = screen.getByRole('textbox') as HTMLTextAreaElement
  fireEvent.change(box, { target: { value: prompt } })
  fireEvent.keyDown(box, { key: 'Enter' })
}

describe('Nexus text answers under the ruling "Qwen answers, Nexus learns"', () => {
  it("shows Qwen's answer alone, and never the checkpoint's loop", async () => {
    await renderNexusAppAndSubmit("What's your theory on life")
    await waitFor(() => expect(document.body.textContent).toContain('Life is matter that learned to keep a record of itself.'), { timeout: 8000 })
    expect(executeCalls.map(({ call }) => call.name)).toEqual(['nexus_reason', 'qwen_reason'])
    expect(String(executeCalls[1].call.input.task)).toMatch(/^What's your theory on life/)
    // The routing note stays on the stored reply (corpus, trace); the chat render shows the answer only (owner, 2026-12-06).
    expect(document.body.textContent).not.toContain('Qwen3-8B wrote this answer')
    expect(document.body.textContent).not.toContain('— ForgeClaw')
    expect(document.body.textContent).not.toContain('intelligentelligent')
    expect(document.body.textContent).not.toContain('[GUARDIAN BLOCKED]')
  })
})
