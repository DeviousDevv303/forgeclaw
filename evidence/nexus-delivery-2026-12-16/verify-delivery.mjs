// Real-browser verification of the delivery guarantee (reload case) at 375x667 and 412x915.
// The app is served by `vite preview`; every GitHub call is scripted here, nothing reaches the network.
import { chromium } from 'playwright'
import { webcrypto as crypto } from 'node:crypto'
import { deflateRawSync, inflateRawSync } from 'node:zlib'
import { writeFileSync } from 'node:fs'

const BASE = process.env.BASE || 'http://localhost:4173/'
const OUT = process.env.OUT || '.'
const KEY_B64 = Buffer.from(Uint8Array.from({ length: 32 }, (_, i) => 40 + i)).toString('base64')
const INV = 'nexus-1797448034292-9hu2dv'
const RUN_URL = 'https://github.com/DeviousDevv303/forgeclaw/actions/runs/49880346858'
const SEGMENT = '<|route:direct|><|ev:not_verified|><|answer|>Life records itself.<|/answer|><|end|>'
const ANSWER = 'Life is matter that learned to keep a record of itself: every cell copies a memory forward.'
const SHA = process.env.NEXUS_SHA

const key = await crypto.subtle.importKey('raw', Buffer.from(KEY_B64, 'base64'), 'AES-GCM', false, ['encrypt', 'decrypt'])
async function seal(text) {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, deflateRawSync(Buffer.from(text, 'utf8'))))
  return 'fcenc:v1:' + Buffer.concat([iv, cipher]).toString('base64')
}
async function open(sealed) {
  const bytes = Buffer.from(sealed.trim().slice('fcenc:v1:'.length), 'base64')
  return inflateRawSync(Buffer.from(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.subarray(0, 12) }, key, bytes.subarray(12)))).toString('utf8')
}

const results = []
for (const [w, h] of [[375, 667], [412, 915]]) {
  const files = new Map()
  const counts = { nexusDispatch: 0, qwenDispatch: 0, runnerDispatch: [] }
  const now = Date.now()
  const browser = await chromium.launch()
  const context = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 2 })
  // The state a phone leaves behind: the reply still waiting on page-dispatched Nexus run INV, and its delivery record.
  await context.addInitScript(([KEY, INV, now]) => {
    if (sessionStorage.getItem('seeded')) return
    sessionStorage.setItem('seeded', '1')
    localStorage.setItem('gh_token', 'test-token')
    localStorage.setItem('fm_provider', 'nexus-intelligence')
    localStorage.setItem('fc_payload_key_v1', KEY)
    localStorage.setItem('forgemind_history', JSON.stringify([
      { id: 'u1', role: 'user', content: "What's your theory on life", timestamp: now - 90000 },
      { id: 'r1', role: 'assistant', content: 'Failed to fetch Running here instead…', timestamp: now - 89000, source: 'cloud', streaming: true },
    ]))
    localStorage.setItem('fc_nexus_deliveries_v1', JSON.stringify([{
      invocationId: INV, messageId: 'r1', dispatchedAt: now - 85000, owner: 'DeviousDevv303', repo: 'forgeclaw', ref: 'main',
      call: { id: 'bootstrap-nexus-1', name: 'nexus_reason', input: { task: "What's your theory on life", mode: 'create' } },
      continuation: { provider: 'nexus-intelligence', model: 'nexus-run39', systemPrompt: 'sys', tools: [], messages: [{ role: 'user', content: "What's your theory on life" }], question: "What's your theory on life", owner: 'DeviousDevv303', repo: 'forgeclaw' },
    }]))
  }, [KEY_B64, INV, now])
  await context.route(/^https?:\/\/(?!localhost)/, async route => {
    const req = route.request(); const url = req.url(); const method = req.method()
    if (url.endsWith('/git/ref/heads/query-runs')) return route.fulfill({ json: { object: { sha: 'x' } } })
    const c = /\/contents\/([^?]+)/.exec(url)
    if (c && method === 'PUT') { files.set(c[1], Buffer.from(JSON.parse(req.postData()).content, 'base64').toString('utf8')); return route.fulfill({ status: 201, json: {} }) }
    if (c && url.includes('ref=query-runs')) { const f = files.get(c[1]); return f === undefined ? route.fulfill({ status: 404, json: {} }) : route.fulfill({ json: { encoding: 'base64', content: Buffer.from(f).toString('base64') } }) }
    if (url.includes('/query-runner.yml/dispatches')) { counts.runnerDispatch.push(JSON.parse(req.postData()).inputs.run_id); return route.fulfill({ status: 204, body: '' }) }
    if (url.includes('/query-runner.yml/runs')) return route.fulfill({ json: { workflow_runs: counts.runnerDispatch.map((id, i) => ({ id: 900 + i, status: 'in_progress', conclusion: null, html_url: 'u', display_title: `Query Runner ${id}` })) } })
    if (url.includes('/nexus-intelligence.yml/dispatches')) { counts.nexusDispatch++; return route.fulfill({ status: 204, body: '' }) }
    if (url.includes('/qwen3-8b.yml/dispatches')) { counts.qwenDispatch++; return route.fulfill({ status: 204, body: '' }) }
    if (url.includes('/nexus-intelligence.yml/runs')) return route.fulfill({ json: { workflow_runs: [{ id: 49880346858, run_number: 412, name: 'Nexus Intelligence', display_title: `Nexus Intelligence ${INV}`, event: 'workflow_dispatch', head_branch: 'main', status: 'completed', conclusion: 'success', created_at: new Date(now - 84000).toISOString(), updated_at: new Date(now - 30000).toISOString(), html_url: RUN_URL }] } })
    if (url.includes(`/nexus-results/${INV}.meta.txt`)) return route.fulfill({ body: `model=nexus-run39\ncheckpoint_sha256=${SHA}\n` })
    if (url.includes(`/nexus-results/${INV}.txt`)) return route.fulfill({ body: SEGMENT })
    return route.fulfill({ status: 404, body: '{}' })
  })
  const page = await context.newPage()
  await page.goto(BASE)
  const body = () => page.evaluate(() => document.body.innerText)
  await page.waitForFunction(() => document.body.innerText.includes('Writing the answer in the background') || document.body.innerText.includes('Running in the background'), null, { timeout: 30000 })
  await page.waitForTimeout(500)
  const tag = `${w}x${h}`
  await page.screenshot({ path: `${OUT}/delivery-${tag}-1-picked-up.png` })
  const pickedUp = await body()
  // The runner continues the turn (Qwen writes the answer under the seated policy) and publishes its final record.
  const runId = counts.runnerDispatch[0]
  const request = JSON.parse(await open(files.get(`runs/${runId}/request.txt`)))
  files.set(`runs/${runId}/final.txt`, await seal(JSON.stringify({ status: 'complete', text: ANSWER, provider: 'nexus-intelligence', model: 'Qwen/Qwen3-8B Actions', notice: '', steps: 2, toolResults: [], startedAt: 'a', endedAt: 'b' })))
  await page.waitForFunction(a => document.body.innerText.includes(a), ANSWER, { timeout: 30000 })
  await page.waitForTimeout(500)
  await page.screenshot({ path: `${OUT}/delivery-${tag}-2-rendered.png` })
  const rendered = await body()
  await page.waitForTimeout(11000) // one more reconciler sweep: the record is discharged only after render
  const ledger = await page.evaluate(() => localStorage.getItem('fc_nexus_deliveries_v1'))
  const tail = request.messages.slice(-2)
  results.push({
    viewport: tag,
    interruptedShown: /Interrupted|Send it again|Tap RESUME/.test(pickedUp + rendered),
    answerRendered: rendered.includes(ANSWER),
    nexusDispatches: counts.nexusDispatch, qwenDispatchesFromPage: counts.qwenDispatch, runnerDispatches: counts.runnerDispatch.length,
    continuationTail: [tail[0].tool_calls?.[0]?.name, tail[1].content.slice(0, 60)],
    ledgerAfterRender: ledger,
    horizontalOverflow: await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth),
  })
  await browser.close()
}
writeFileSync(`${OUT}/delivery-verification.json`, JSON.stringify(results, null, 2))
console.log(JSON.stringify(results, null, 2))
