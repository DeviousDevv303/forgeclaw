// @vitest-environment node
// The background runner runs the app's real tools on Node, with the job's own GitHub token. Owner reports 2026-12-13: every
// background dispatch came back 403 "origin not allowed" (the relay credential rerouted Actions calls through the relay), and
// every background picture question failed in a second (the vision shrinker needed a browser canvas). This drives the real
// tools under Node, exactly as node/main.ts sets them up, and checks where each request goes.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const KEY_B64 = Buffer.from(new Uint8Array(32).map((_, i) => 90 + i)).toString('base64')
const seen: Array<{ url: string; method: string; auth: string; body: string }> = []
// A small JPEG as the page sends it after pictureForBackground (no canvas needed on this side).
const JPEG = `data:image/jpeg;base64,${Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 0xff, 0xd9]).toString('base64')}`

beforeAll(() => {
  const data = new Map<string, string>([
    ['gh_token', 'runner-job-token'], ['fc_gh_owner', 'DeviousDevv303'], ['fc_gh_repo', 'forgeclaw'],
    ['fc_payload_key_v1', KEY_B64], ['fc_relay_owner_key', 'owner-relay-key-for-the-coding-model'],
  ])
  const storage = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v) }, removeItem: (k: string) => { data.delete(k) }, clear: () => data.clear(), key: () => null, get length() { return data.size } }
  vi.stubGlobal('localStorage', storage)
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const headers = new Headers(init.headers)
    seen.push({ url: String(input), method: init.method || 'GET', auth: headers.get('Authorization') || '', body: typeof init.body === 'string' ? init.body : '' })
    // Every dispatch is refused with a plain GitHub 422, so each tool stops at its first request.
    return new Response(JSON.stringify({ message: 'stop here' }), { status: 422 })
  }))
})
afterAll(() => { vi.unstubAllGlobals() })

describe('runner tools on Node', () => {
  it('dispatch straight to GitHub with the job token, never through the relay, and send pictures sealed without a canvas', async () => {
    const { executeTool, loadToolContext } = await import('../forgeTools')
    const { runnerToolContext } = await import('./runnerContext')
    const { rememberAttachedImage } = await import('../imageInput')
    const ctx = { ...runnerToolContext(loadToolContext(), { provider: 'nexus-intelligence' }, 'qr-test-run1', 'agent'), timeoutMs: 2000 }
    expect(ctx.ownerRelayKey).toBeUndefined()
    rememberAttachedImage(JPEG)
    const outputs: Record<string, string> = {}
    for (const [name, input] of [
      ['generate_image', { prompt: 'a gold-armored warrior' }],
      ['qwen_reason', { task: 'say hi', nexus_learn: false }],
      ['nexus_reason', { task: 'say hi' }],
      ['analyze_image', { image_url: 'attached', prompt: 'what is this' }],
    ] as const) {
      outputs[name] = await executeTool({ id: `t-${name}`, name, input: { ...input } }, ctx)
    }
    const dispatches = seen.filter(r => r.method === 'POST')
    for (const r of seen) expect(r.url.startsWith('https://api.github.com/'), r.url).toBe(true)
    expect(seen.some(r => /relay|workers\.dev/.test(r.url))).toBe(false)
    for (const r of dispatches) expect(r.auth).toMatch(/runner-job-token/)
    const workflows = dispatches.map(r => /workflows\/([^/]+)\/dispatches/.exec(r.url)?.[1])
    expect(workflows).toEqual(expect.arrayContaining(['generate-image.yml', 'qwen3-8b.yml', 'nexus-intelligence.yml']))
    const vision = dispatches.find(r => /image-analyze|vision/.test(r.url))
    expect(vision, `analyze_image never dispatched: ${outputs.analyze_image}`).toBeTruthy()
    expect(JSON.parse(vision!.body).inputs.image_b64).toMatch(/^fcenc:v1:/)
    expect(outputs.analyze_image).not.toMatch(/canvas|createImageBitmap|document/)
  }, 30_000)
})
