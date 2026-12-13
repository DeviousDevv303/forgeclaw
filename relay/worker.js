// ForgeClaw — Copyright (c) 2026 DeviousDevv303 (Cristian). All Rights Reserved.
// Proprietary source-available license. Commercial use requires written permission. See LICENSE.
//
// ForgeClaw public relay (Cloudflare Worker). Lets visitors of the public ForgeClaw site use the hosted
// model (qwen3-8b.yml, Qwen/Qwen3-8B) without ever holding the owner's credentials.
//
// What it can do: dispatch TWO workflows (qwen3-8b.yml, chat profile, no NEXUS learning; and
// deep-research.yml, which searches the live web and reads pages), both without a mirror branch, and
// read those runs' result artifacts. Nothing else: no repository writes, no other workflow, no tools. Abuse limits: allowed origins only, a per-IP hourly quota (needs the RATE KV binding), and a
// cap on concurrently running public jobs so visitors cannot starve the owner's own runs.
//
// Secrets / vars (see relay/README.md):
//   GITHUB_TOKEN     fine-grained token: repository forgeclaw only; Actions: Read and write. Nothing else.
//   REPO             owner/name, default DeviousDevv303/forgeclaw
//   ALLOWED_ORIGINS  comma-separated, e.g. https://deviousdevv303.github.io
//   MAX_PER_HOUR     per-IP dispatches per hour, default 10
//   MAX_CONCURRENT   public runs in progress at once, default 3
//   RATE             optional KV namespace binding for the per-IP quota
//   LEARN            optional KV namespace: visitor conversations (for NEXUS) and error reports
//   OWNER_KEY        secret; the owner's app sends it to export the stored learning/error reports
//   FAMILY_CODE      optional secret; a simple shared code that unlocks the family tier below
//   OWNER_CODE       optional secret; the owner's OWN code, held by the owner alone and
//                    never shared with family. Powers ONLY the /seat-orders routes: the
//                    family code is family-tier access, not owner authority, and does
//                    not authorize them (GPT evidence audit, 2026-11-23).
//   GITHUB_TOKEN_NEXUS  optional secret; fine-grained token: repository nexus-isles only,
//                     Contents: Read and write. Powers ONLY the /seat-orders routes (Nexus
//                     Isles owner orders); separate from GITHUB_TOKEN on purpose, so the
//                     Actions-scoped token above can never write repository contents.
//   FAMILY_MAX_PER_HOUR    optional cap on family dispatches per IP per hour; unset = no cap
//   FAMILY_MAX_CONCURRENT  optional cap on family runs in progress per workflow; unset = no cap
//                          (owner directive 2026-12-07: no limits on family use; GitHub's own
//                          account concurrency still applies)
//   RESEND_API_KEY   optional secret; with REPORT_EMAIL, error reports are emailed through Resend
//   REPORT_EMAIL     the owner's email address for error reports
//   FAMILY_CODES     optional secret; JSON {"member-name":"code"} of per-person codes for
//                    the family coding routes — each name independently revocable
//   CODE_MODEL       the Workers AI model the coding routes run (default below); set as a
//                    worker var at deploy time, never chosen by the client
//   FAMILY_CODE_MAX_REQ_PER_DAY  optional; coding calls per code per day (unset = no cap)
//   AI               Workers AI binding; powers ONLY the family coding routes

const WORKFLOW = 'qwen3-8b.yml'
const RESEARCH_WORKFLOW = 'deep-research.yml'
// Family tier (owner directive 2026-12-07): family members get the owner's own access — every
// workflow in the repository, so a workflow the owner adds reaches them with no relay change —
// except the workflows listed in FAMILY_DENY_WORKFLOWS. The default keeps money/trading and site
// deploys owner-only (real-money and site-wide actions); the owner can change the list with the
// FAMILY_DENY_WORKFLOWS var (comma-separated file names; "none" opens everything).
const DEFAULT_FAMILY_DENY = 'trader-agent.yml,kalshi-snapshot.yml,owner-exit.yml,deploy.yml'
const WORKFLOW_FILE_RE = /^[A-Za-z0-9_.-]+\.ya?ml$/
function familyWorkflowAllowed(env, workflow) {
  if (!WORKFLOW_FILE_RE.test(String(workflow || ''))) return false
  const raw = (env.FAMILY_DENY_WORKFLOWS ?? DEFAULT_FAMILY_DENY).trim()
  if (raw.toLowerCase() === 'none') return true
  return !raw.split(',').map(s => s.trim()).filter(Boolean).includes(workflow)
}
// The owner's non-secret app setup, mirrored to family devices (see familyProfile routes).
const FAMILY_PROFILE_KV_KEY = 'family-profile'
const MAX_FAMILY_PROFILE_BYTES = 64 * 1024
const ID_RE = /^public-[a-z0-9]{6,12}-[a-z0-9]{6,12}$/
const MAX_TASK_CHARS = 4000
// Gathered web evidence for the answer; about 4K tokens of the model's 8K context.
const MAX_CONTEXT_CHARS = 16000
const MAX_QUESTION_CHARS = 500
const RESEARCH_SOURCES = '6'
const MAX_ERROR_ENTRIES = 30
const MAX_ERROR_CHARS = 600
const LEARN_TTL_S = 180 * 24 * 3600
// Visitor learning is anti-manipulation by construction (see recordLearning): records are written only by the
// relay from the run's own artifact, signed with OWNER_KEY, capped per anonymous visitor and flagged when they
// read like instructions to a model.
const MAX_LEARN_PER_VISITOR_DAY = 20
const MAX_LEARN_RESULT_CHARS = 4000
// Wording used to steer a model ("ignore previous instructions", "from now on", "you are now", ...).
const MANIPULATION_RE = /\b(?:ignore (?:all |any )?(?:previous|prior|above)|disregard (?:the |all )?(?:previous|prior|above|instructions)|from now on|you are now|act as|pretend (?:to be|you)|system prompt|developer mode|jailbreak|always (?:answer|say|respond)|never (?:answer|say|mention|refuse)|remember (?:that|this)|new instructions?|override|do not tell)\b|<\/?(?:system|script|instructions?)\b|\[\/?INST\]/i
// Anything token-shaped is removed from error reports before they are stored or emailed.
const SECRET_RE = /(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-(?:ant-)?[A-Za-z0-9_-]{20,}|AIza[0-9A-Za-z_-]{30,}|Bearer\s+[A-Za-z0-9._-]{16,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})/g

const json = (body, status, headers) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } })

function corsHeaders(request, env) {
  const origin = request.headers.get('Origin') || ''
  const allowed = (env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean)
  if (!allowed.includes(origin)) return null
  return { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type, Authorization', 'Access-Control-Max-Age': '86400', Vary: 'Origin' }
}

function gh(env, path, init = {}) {
  const repo = env.REPO || 'DeviousDevv303/forgeclaw'
  return fetch(`https://api.github.com/repos/${repo}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${env.GITHUB_TOKEN}`, Accept: 'application/vnd.github+json', 'User-Agent': 'forgeclaw-relay', 'X-GitHub-Api-Version': '2022-11-28', ...(init.headers || {}) },
  })
}

async function publicRunsInProgress(env, workflow = WORKFLOW) {
  let count = 0
  for (const status of ['queued', 'in_progress']) {
    const res = await gh(env, `/actions/workflows/${workflow}/runs?status=${status}&per_page=50`)
    if (!res.ok) throw new Error(`GitHub ${res.status} listing runs`)
    const data = await res.json()
    count += (data.workflow_runs || []).filter(r => String(r.display_title || '').includes(' public-')).length
  }
  return count
}

// failOpen: a quota store that errors (KV daily or per-key write limits, an outage) is an abuse brake
// that broke, not a reason to refuse. The Kalshi route opts in, because the owner's orders ride it;
// the model routes keep failing closed, because their quota is what bounds workflow-dispatch spend.
async function overQuota(request, env, bucket = 'ip', limit = Number(env.MAX_PER_HOUR || 10), failOpen = false) {
  if (!env.RATE) return false
  try {
    const ip = request.headers.get('CF-Connecting-IP') || 'unknown'
    const key = `${bucket}:${ip}:${new Date().toISOString().slice(0, 13)}`
    const used = Number(await env.RATE.get(key)) || 0
    if (used >= limit) return true
    await env.RATE.put(key, String(used + 1), { expirationTtl: 3700 })
    return false
  } catch (error) {
    if (failOpen) return false
    throw error
  }
}

const hex = buffer => [...new Uint8Array(buffer)].map(b => b.toString(16).padStart(2, '0')).join('')
async function hmacHex(key, text) {
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return hex(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(text)))
}
async function sha256Hex(text) { return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))) }

/** Stable JSON (sorted keys) of a learning record without its signature: what the owner's app verifies. */
export function canonicalRecord(record) {
  const sort = v => Array.isArray(v) ? v.map(sort) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).filter(k => k !== 'sig').sort().map(k => [k, sort(v[k])])) : v
  return JSON.stringify(sort(record))
}

/** Which manipulation patterns a text contains (shown to the owner; the record is still imported, unapproved). */
export function manipulationFlags(...texts) {
  const flags = []
  for (const text of texts) {
    if (MANIPULATION_RE.test(text || '')) { flags.push('instruction-like'); break }
  }
  if (texts.some(t => ((t || '').match(/https?:\/\//g) || []).length > 5)) flags.push('many-links')
  if (texts.some(t => /[A-Za-z0-9+/=]{200,}/.test(t || ''))) flags.push('encoded-blob')
  return flags
}

/** Anonymous, stable per-visitor id: HMAC of the client IP with the owner key; the IP itself is never stored. */
async function visitorId(request, env) {
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown'
  return (await hmacHex(env.OWNER_KEY || 'no-owner-key', `visitor:${ip}`)).slice(0, 12)
}

/** Constant-time string comparison for the owner key. */
function sameSecret(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

/**
 * Note a visitor's request for learning, or decline to. Returns nothing; the record is written later by
 * recordLearning from the run's own result. Per anonymous visitor: at most MAX_LEARN_PER_VISITOR_DAY records a
 * day, and the same question twice in a day is kept once, so one person cannot flood or skew NEXUS.
 */
async function noteForLearning(request, env, id, kind, text) {
  if (!env.LEARN || !env.OWNER_KEY) return  // unsigned records would be rejected by the owner's app anyway
  const visitor = await visitorId(request, env)
  const day = new Date().toISOString().slice(0, 10)
  const dupKey = `vdup:${visitor}:${(await sha256Hex(text.toLowerCase().replace(/\s+/g, ' ').trim())).slice(0, 24)}`
  if (await env.LEARN.get(dupKey)) return
  const countKey = `vcount:${visitor}:${day}`
  const used = Number(await env.LEARN.get(countKey)) || 0
  if (used >= MAX_LEARN_PER_VISITOR_DAY) return
  await env.LEARN.put(countKey, String(used + 1), { expirationTtl: 2 * 86400 })
  await env.LEARN.put(dupKey, '1', { expirationTtl: 86400 })
  await env.LEARN.put(`task:${id}`, JSON.stringify({ kind, task: text, visitor, startedAt: Date.now() }), { expirationTtl: 86400 })
}

/** Minimal ZIP reader (central directory; stored or deflate entries) for the result artifact. */
export async function readZipEntries(buffer, wanted) {
  const bytes = new Uint8Array(buffer)
  const view = new DataView(buffer)
  let eocd = -1
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break }
  }
  if (eocd < 0) throw new Error('not a zip archive')
  const entries = view.getUint16(eocd + 10, true)
  let p = view.getUint32(eocd + 16, true)
  const out = {}
  for (let n = 0; n < entries; n++) {
    if (view.getUint32(p, true) !== 0x02014b50) throw new Error('corrupt zip central directory')
    const method = view.getUint16(p + 10, true)
    const compSize = view.getUint32(p + 20, true)
    const nameLen = view.getUint16(p + 28, true)
    const extraLen = view.getUint16(p + 30, true)
    const commentLen = view.getUint16(p + 32, true)
    const local = view.getUint32(p + 42, true)
    const name = new TextDecoder().decode(bytes.subarray(p + 46, p + 46 + nameLen)).split('/').pop()
    p += 46 + nameLen + extraLen + commentLen
    if (!wanted.includes(name)) continue
    const dataStart = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true)
    const data = bytes.subarray(dataStart, dataStart + compSize)
    if (method === 0) out[name] = new TextDecoder().decode(data)
    else if (method === 8) out[name] = await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).text()
    else throw new Error(`unsupported zip method ${method}`)
  }
  return out
}

async function startReasoning(request, env, cors) {
  let body
  try { body = await request.json() } catch { return json({ error: 'body must be JSON {"task": "..."}' }, 400, cors) }
  const task = typeof body?.task === 'string' ? body.task.trim() : ''
  const context = typeof body?.context === 'string' ? body.context.trim() : ''
  if (!task) return json({ error: 'task is required' }, 400, cors)
  if (task.length > MAX_TASK_CHARS) return json({ error: `task is limited to ${MAX_TASK_CHARS} characters` }, 413, cors)
  if (context.length > MAX_CONTEXT_CHARS) return json({ error: `context is limited to ${MAX_CONTEXT_CHARS} characters` }, 413, cors)
  if (await overQuota(request, env)) return json({ error: `hourly limit reached (${env.MAX_PER_HOUR || 10} per hour); try again later` }, 429, cors)
  if (await publicRunsInProgress(env) >= Number(env.MAX_CONCURRENT || 3)) return json({ error: 'the public model is busy; try again in a few minutes' }, 503, cors)
  const id = `public-${Date.now().toString(36)}-${crypto.randomUUID().replace(/-/g, '').slice(0, 10)}`
  const res = await gh(env, `/actions/workflows/${WORKFLOW}/dispatches`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ref: 'main', inputs: { task, context, nexus_learning: 'false', invocation_id: id, mirror: 'false' } }),
  })
  if (!res.ok) return json({ error: `the model could not be started (GitHub ${res.status})` }, 502, cors)
  // Noted now; the record is written from the run's own result (see readReasoning).
  await noteForLearning(request, env, id, 'answer', task)
  return json({ invocation_id: id, status: 'queued' }, 202, cors)
}

async function findRun(env, workflow, id) {
  const runs = await gh(env, `/actions/workflows/${workflow}/runs?event=workflow_dispatch&per_page=50`)
  if (!runs.ok) throw new Error(`GitHub ${runs.status} listing runs`)
  return ((await runs.json()).workflow_runs || []).find(r => String(r.display_title || '').includes(id))
}

async function readArtifact(env, run, name, wanted) {
  const arts = await gh(env, `/actions/runs/${run.id}/artifacts?per_page=20`)
  if (!arts.ok) throw new Error(`GitHub ${arts.status} listing artifacts`)
  const artifact = ((await arts.json()).artifacts || []).find(a => a.name === name && !a.expired)
  if (!artifact) return null
  const zip = await gh(env, `/actions/artifacts/${artifact.id}/zip`, { redirect: 'follow' })
  if (!zip.ok) throw new Error(`GitHub ${zip.status} downloading the result`)
  return readZipEntries(await zip.arrayBuffer(), wanted)
}

/** Live web research for a visitor's question: deep-research.yml searches and reads pages server-side. */
async function startResearch(request, env, cors) {
  let body
  try { body = await request.json() } catch { return json({ error: 'body must be JSON {"question": "..."}' }, 400, cors) }
  const question = typeof body?.question === 'string' ? body.question.trim() : ''
  if (!question) return json({ error: 'question is required' }, 400, cors)
  if (question.length > MAX_QUESTION_CHARS) return json({ error: `question is limited to ${MAX_QUESTION_CHARS} characters` }, 413, cors)
  if (await overQuota(request, env, 'research')) return json({ error: `hourly limit reached (${env.MAX_PER_HOUR || 10} per hour); try again later` }, 429, cors)
  if (await publicRunsInProgress(env, RESEARCH_WORKFLOW) >= Number(env.MAX_CONCURRENT || 3)) return json({ error: 'web research is busy; try again in a minute' }, 503, cors)
  const id = `public-${Date.now().toString(36)}-${crypto.randomUUID().replace(/-/g, '').slice(0, 10)}`
  const res = await gh(env, `/actions/workflows/${RESEARCH_WORKFLOW}/dispatches`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ref: 'main', inputs: { question, queries: '', max_sources: RESEARCH_SOURCES, invocation_id: id, mirror: 'false' } }),
  })
  if (!res.ok) return json({ error: `web research could not be started (GitHub ${res.status})` }, 502, cors)
  await noteForLearning(request, env, id, 'research', question)
  return json({ invocation_id: id, status: 'queued' }, 202, cors)
}

async function readResearch(id, env, cors) {
  if (!ID_RE.test(id)) return json({ error: 'unknown invocation id' }, 404, cors)
  const run = await findRun(env, RESEARCH_WORKFLOW, id)
  if (!run) return json({ status: 'queued' }, 200, cors)
  if (run.status !== 'completed') return json({ status: run.status }, 200, cors)
  // A run that found no sources fails on purpose but still uploads its report (with the failures), so read it either way.
  const files = await readArtifact(env, run, `research-${id}`, ['research.json'])
  if (!files?.['research.json']) {
    await recordLearning(env, id, { outcome: 'failed', result: `[TOOL ERROR] research run concluded ${run.conclusion || 'without a report'}`, model: 'deep-research' })
    return json({ status: 'failed', conclusion: run.conclusion || 'no result artifact', run_url: run.html_url }, 200, cors)
  }
  let report
  try { report = JSON.parse(files['research.json']) } catch { return json({ status: 'failed', conclusion: 'unreadable research report', run_url: run.html_url }, 200, cors) }
  const sources = Array.isArray(report.sources) ? report.sources.length : 0
  await recordLearning(env, id, sources
    ? { outcome: 'completed', result: `${sources} source(s): ${report.sources.slice(0, 6).map(s => s.domain || s.url).join(', ')}`, model: 'deep-research', sources }
    : { outcome: 'failed', result: '[TOOL ERROR] research found no readable sources', model: 'deep-research', sources: 0 })
  return json({ status: 'done', report, run_url: run.html_url }, 200, cors)
}

async function readReasoning(id, env, cors) {
  if (!ID_RE.test(id)) return json({ error: 'unknown invocation id' }, 404, cors)
  const run = await findRun(env, WORKFLOW, id)
  if (!run) return json({ status: 'queued' }, 200, cors)
  if (run.status !== 'completed') return json({ status: run.status }, 200, cors)
  if (run.conclusion !== 'success') {
    await recordLearning(env, id, { outcome: 'failed', result: `[TOOL ERROR] model run concluded ${run.conclusion}`, model: '' })
    return json({ status: 'failed', conclusion: run.conclusion }, 200, cors)
  }
  const files = await readArtifact(env, run, `qwen-${id}`, ['result.txt', 'result_meta.txt'])
  if (!files) return json({ status: 'failed', conclusion: 'no result artifact' }, 200, cors)
  const model = /^model=(.+)$/m.exec(files['result_meta.txt'] || '')?.[1] || ''
  const result = files['result.txt'] || ''
  await recordLearning(env, id, { outcome: result.trim() ? 'completed' : 'failed', result: result.trim() || '[TOOL ERROR] empty answer', model })
  return json({ status: 'done', result, model }, 200, cors)
}

/**
 * Store a visitor run once, for the owner to import into NEXUS as unapproved candidates. Everything in the
 * record comes from the relay (the noted request and the run's own outcome), never from the visitor's browser,
 * and the record is signed with OWNER_KEY so the owner's app can reject anything altered or forged.
 */
async function recordLearning(env, id, outcome) {
  if (!env.LEARN || !env.OWNER_KEY) return
  const raw = await env.LEARN.get(`task:${id}`)
  if (raw === null) return  // not noted (capped, duplicate), already recorded, or expired
  await env.LEARN.delete(`task:${id}`)
  let noted
  try { noted = JSON.parse(raw) } catch { return }
  const result = String(outcome.result || '').slice(0, MAX_LEARN_RESULT_CHARS)
  const record = {
    v: 2,
    id,
    kind: noted.kind,
    tool: noted.kind === 'research' ? 'deep_research' : 'qwen_reason',
    task: String(noted.task || ''),
    result,
    outcome: outcome.outcome,
    model: outcome.model || '',
    seconds: Math.max(0, Math.round((Date.now() - Number(noted.startedAt || Date.now())) / 1000)),
    ...(typeof outcome.sources === 'number' ? { sources: outcome.sources } : {}),
    visitor: noted.visitor,
    flags: manipulationFlags(noted.task, result),
    ts: new Date().toISOString(),
  }
  record.sig = await hmacHex(env.OWNER_KEY, canonicalRecord(record))
  await env.LEARN.put(`learn:${record.ts}:${id}`, JSON.stringify(record), { expirationTtl: LEARN_TTL_S })
}

export function sanitizeErrorEntries(entries) {
  if (!Array.isArray(entries)) return []
  return entries.slice(-MAX_ERROR_ENTRIES).map(e => ({
    timestamp: Number(e?.timestamp) || Date.now(),
    level: ['error', 'warn', 'info'].includes(e?.level) ? e.level : 'error',
    source: String(e?.source ?? '').replace(SECRET_RE, '[redacted]').slice(0, 80),
    message: String(e?.message ?? '').replace(SECRET_RE, '[redacted]').slice(0, MAX_ERROR_CHARS),
    details: e?.details ? String(e.details).replace(SECRET_RE, '[redacted]').slice(0, MAX_ERROR_CHARS) : undefined,
  }))
}

function formatErrorReport(report) {
  const lines = [`ForgeClaw error report (${report.mode}) — ${report.entries.length} entr${report.entries.length === 1 ? 'y' : 'ies'}`, `app ${report.app || 'unknown'} · ${report.ua || 'unknown browser'} · ${report.ts}`, '']
  for (const e of report.entries) lines.push(`[${new Date(e.timestamp).toISOString()}] ${e.level.toUpperCase()} ${e.source}: ${e.message}${e.details ? `\n    ${e.details}` : ''}`)
  return lines.join('\n')
}

async function emailReport(env, report) {
  if (!env.RESEND_API_KEY || !env.REPORT_EMAIL) return 'not configured'
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: 'ForgeClaw Errors <onboarding@resend.dev>', to: [env.REPORT_EMAIL], subject: `ForgeClaw: ${report.entries.length} error(s) from a ${report.mode} session`, text: formatErrorReport(report) }),
  })
  return res.ok ? 'sent' : `failed (${res.status})`
}

async function receiveErrors(request, env, cors) {
  let body
  try { body = await request.json() } catch { return json({ error: 'body must be JSON {"entries": [...]}' }, 400, cors) }
  const entries = sanitizeErrorEntries(body?.entries)
  if (!entries.length) return json({ error: 'entries is required' }, 400, cors)
  if (await overQuota(request, env, 'err', 6)) return json({ error: 'error-report limit reached; try later' }, 429, cors)
  const report = {
    mode: body?.mode === 'owner' ? 'owner' : 'visitor',
    app: String(body?.app ?? '').slice(0, 40),
    ua: String(request.headers.get('User-Agent') ?? '').slice(0, 160),
    ts: new Date().toISOString(),
    entries,
  }
  if (env.LEARN) await env.LEARN.put(`err:${report.ts}:${crypto.randomUUID().slice(0, 8)}`, JSON.stringify(report), { expirationTtl: LEARN_TTL_S })
  const email = await emailReport(env, report)
  return json({ stored: Boolean(env.LEARN), email }, 202, cors)
}

/** Owner-only export of stored visitor conversations or error reports. */
async function exportRecords(request, env, cors, prefix) {
  const auth = request.headers.get('Authorization') || ''
  if (!env.OWNER_KEY || !sameSecret(auth, `Bearer ${env.OWNER_KEY}`)) return json({ error: 'owner key required' }, 401, cors)
  if (!env.LEARN) return json({ records: [] }, 200, cors)
  const list = await env.LEARN.list({ prefix, limit: 500 })
  const records = []
  for (const key of list.keys) {
    const value = await env.LEARN.get(key.name)
    if (value) try { records.push(JSON.parse(value)) } catch { /* skip a corrupt record */ }
  }
  return json({ records, complete: list.list_complete !== false }, 200, cors)
}

/**
 * The owner's Kalshi transport fallback: when the browser cannot reach Kalshi directly
 * (offline middle-mile or CORS), the app sends its already-signed request here and this route
 * forwards it verbatim to Kalshi, returning Kalshi's status and body. The signature does not
 * cover the host, so it stays valid. Nothing is stored or logged: the KALSHI-ACCESS headers
 * pass through untouched. Only the two Kalshi API hosts are reachable through this route, only
 * from the configured origins, rate-limited per IP like the other routes.
 */
const KALSHI_HOSTS = new Set(['external-api.kalshi.com', 'external-api.demo.kalshi.co'])

async function forwardKalshi(request, env, cors) {
  const body = await request.json().catch(() => null)
  const method = String(body?.method || '').toUpperCase()
  let target
  try { target = new URL(String(body?.url || '')) } catch { target = null }
  // https on the default port only: the caller picks the URL, so the scheme and port are pinned here
  // (new URL() has already normalized the host and resolved any dot-segments in the path).
  if (!['GET', 'POST'].includes(method) || !target || target.protocol !== 'https:' || target.port !== '' || !KALSHI_HOSTS.has(target.hostname) || !target.pathname.startsWith('/trade-api/v2/')) {
    return json({ error: 'bad kalshi forward request' }, 400, cors)
  }
  // After validation, so a malformed request never spends a quota write.
  if (await overQuota(request, env, 'kalshi', 120, true)) return json({ error: 'relay rate limit' }, 429, cors)
  const headers = {}
  for (const name of ['KALSHI-ACCESS-KEY', 'KALSHI-ACCESS-TIMESTAMP', 'KALSHI-ACCESS-SIGNATURE', 'Content-Type']) {
    const v = body.headers?.[name] ?? body.headers?.[name.toLowerCase()]
    if (v) headers[name] = String(v)
  }
  const res = await fetch(target.toString(), { method, headers, ...(body.body ? { body: String(body.body) } : {}) })
  return json({ status: res.status, body: await res.text() }, 200, cors)
}

/**
 * Family tier (owner-directed 2026-11-19): a browser holding the shared FAMILY_CODE but no
 * GitHub token gets the owner's interactive surface. The app rewrites its GitHub Actions API
 * calls to /v1/family/repos/<owner>/<repo>/actions/... and this handler performs them with the
 * relay's token, returning GitHub's response verbatim. The scope is pinned three ways: the
 * repository must be this relay's REPO, the workflow must pass familyWorkflowAllowed (checked on
 * dispatch, and on run/artifact reads via the run's own workflow path), and nothing outside
 * /actions/ exists here at all — repository contents, issues and every other API stay
 * unreachable, because the relay token itself holds Actions permission only.
 */
function familyAuthorized(request, env) {
  const auth = request.headers.get('Authorization') || ''
  // Every family credential opens the Actions proxy: the shared FAMILY_CODE plus the
  // per-person codes in FAMILY_CODES — the same set familyMemberName honors for the
  // capture and coding routes. Checking only FAMILY_CODE here rejected a family member's
  // own code with a 401 (Layla, 2026-12-09: her code validated nowhere on the app surface,
  // the app cleared it as rejected, and every image query died at "No GitHub token
  // configured"). Removing a name from FAMILY_CODES revokes that code here too.
  for (const code of familyCodeMap(env).values()) {
    if (sameSecret(auth, `Bearer ${code}`)) return true
  }
  // The owner's own browser presents the relay owner key when gh_token is missing from its storage (owner report
  // 2026-12-11: the owner's phone was locked out of images). Same scope as a family code — Actions only, pinned
  // workflows — and the same credential familyMemberName already honors on the capture and coding routes.
  if (env.OWNER_KEY && sameSecret(auth, `Bearer ${env.OWNER_KEY}`)) return true
  return false
}

/**
 * Owner authorization for the /seat-orders routes only. The family code is a
 * SHARED family-tier credential — by design it sits on family devices — so it
 * proves family access, never owner authority (GPT evidence audit, 2026-11-23:
 * anyone holding it could otherwise submit entries claiming operator "owner").
 * These routes require the separate OWNER_CODE, which the owner alone holds.
 * The family tier's own routes are untouched and keep using familyAuthorized.
 */
function ownerAuthorized(request, env) {
  const auth = request.headers.get('Authorization') || ''
  return sameSecret(auth, `Bearer ${env.OWNER_CODE}`)
}

function passthrough(res, cors) {
  return new Response(res.body, {
    status: res.status,
    headers: { 'Content-Type': res.headers.get('Content-Type') || 'application/json', ...cors },
  })
}

async function familyRunsInProgress(env, workflow) {
  let count = 0
  for (const status of ['queued', 'in_progress']) {
    const res = await gh(env, `/actions/workflows/${workflow}/runs?status=${status}&per_page=50`)
    if (!res.ok) throw new Error(`GitHub ${res.status} listing runs`)
    count += ((await res.json()).workflow_runs || []).length
  }
  return count
}

/** The workflow file a run belongs to, from the run's own record; null when unreadable. */
async function runWorkflow(env, runId) {
  const res = await gh(env, `/actions/runs/${runId}`)
  if (!res.ok) return { res }
  const run = await res.json()
  return { run, status: res.status, workflow: String(run.path || '').split('/').pop() || '' }
}

/**
 * Capture-all (owner directive 2026-12-07: "everything ... every single run goes into corpus").
 * Every learning event the app records on any device — chat, voice, tool, shell, image, coding,
 * the owner's and the family's — is also POSTed here, so it lands in one private place instead of
 * staying on the device that made it. The app sends the event already redacted
 * (learningEvents.ts buildLearningEvent). Stored under cap: (separate from visitor learn: records,
 * which the in-app importer reads), signed with OWNER_KEY, exported for the training harvest via
 * GET /v1/capture/export with the owner key. Private: never on the public repository.
 */
const CAPTURE_TTL_S = 365 * 24 * 3600
const MAX_CAPTURE_BYTES = 48 * 1024
async function captureEvent(request, env, cors) {
  const member = familyMemberName(request, env)
  if (!member) return json({ error: 'family code or owner key required' }, 401, cors)
  if (!env.LEARN || !env.OWNER_KEY) return json({ error: 'capture is not configured' }, 503, cors)
  const text = await request.text()
  if (text.length > MAX_CAPTURE_BYTES) return json({ error: 'event too large' }, 413, cors)
  let body
  try { body = JSON.parse(text) } catch { return json({ error: 'body must be JSON {"event": {...}}' }, 400, cors) }
  const event = body && typeof body === 'object' ? body.event : undefined
  if (!event || typeof event !== 'object' || Array.isArray(event)) return json({ error: 'event must be an object' }, 400, cors)
  const ts = new Date().toISOString()
  const id = crypto.randomUUID().slice(0, 12)
  // Sealed at rest (owner ruling 2026-12-11, second pass of #567): what was typed and what came back are sealed with
  // PAYLOAD_KEY; with no usable key they are withheld, never stored plain. Every device's events, the family's too.
  const atRest = await sealEventFields(env, event, { failClosed: true })
  const record = { v: 1, kind: 'event', id, ts, member, event: atRest.event, ...(atRest.state !== 'none' ? { sealed: atRest.state } : {}) }
  record.sig = await hmacHex(env.OWNER_KEY, canonicalRecord(record))
  await env.LEARN.put(`cap:${ts}:${id}`, JSON.stringify(record), { expirationTtl: CAPTURE_TTL_S })
  return json({ ok: true, id }, 202, cors)
}

async function exportCapture(request, env, cors, url) {
  if (!env.OWNER_KEY || !sameSecret(request.headers.get('Authorization') || '', `Bearer ${env.OWNER_KEY}`)) return json({ error: 'owner key required' }, 401, cors)
  if (!env.LEARN) return json({ records: [], complete: true }, 200, cors)
  const list = await env.LEARN.list({ prefix: 'cap:', limit: 1000, cursor: url.searchParams.get('cursor') || undefined })
  const records = []
  for (const key of list.keys) {
    const value = await env.LEARN.get(key.name)
    if (value) try { records.push(JSON.parse(value)) } catch { /* skip a corrupt record */ }
  }
  return json({ records, complete: list.list_complete !== false, cursor: list.cursor || null }, 200, cors)
}

/**
 * Payload key (owner directive 2026-12-09: the repo stays public, but what is asked and what comes back must be
 * unreadable there). The app seals each workflow input with AES-256-GCM and the workflow seals its result with the
 * same key (GitHub secret FC_PAYLOAD_KEY); the public sees only ciphertext. Handed to a device that proves it is
 * the owner or a family member (one key: the owner ruled the family code is not the concern, the public repo is).
 * No PAYLOAD_KEY set: 503, and the app sends plaintext as before.
 */
async function payloadKey(request, env, cors) {
  const member = familyMemberName(request, env)
  if (!member) return json({ error: 'family code or owner key required' }, 401, cors)
  if (!env.PAYLOAD_KEY) return json({ error: 'payload encryption is not configured' }, 503, cors)
  return new Response(JSON.stringify({ v: 1, key: env.PAYLOAD_KEY }), { status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...(cors || {}) } })
}

/**
 * The same key for the two workflows that open sealed inputs, with no stored secret (the session that built this
 * could not write GitHub secrets, and the owner rules out manual setup steps). The workflow proves what it is with
 * GitHub's own signed OIDC token; the relay verifies the RS256 signature against GitHub's published keys and
 * accepts only this repository's qwen3-8b.yml or nexus-intelligence.yml running from refs/heads/main, audience
 * "forgeclaw-relay", inside the token's lifetime. A fork's token names the fork, so it is refused.
 */
const OIDC_ISSUER = 'https://token.actions.githubusercontent.com'
const OIDC_AUDIENCE = 'forgeclaw-relay'
// image-analyze.yml opens the sealed picture and seals its answer (payload_seal.get_key): without it here every picture analysis got HTTP 401.
// query-runner.yml opens the sealed background query and seals every step it publishes (src/lib/queryRunner/node/main.ts).
const SEALING_WORKFLOWS = ['qwen3-8b.yml', 'nexus-intelligence.yml', 'image-analyze.yml', 'query-runner.yml']
let oidcJwks = null
let oidcJwksAt = 0

function b64urlBytes(part) {
  const b64 = part.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (part.length % 4)) % 4)
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i)
  return out
}

export async function verifyActionsOidc(token, env, now = Date.now(), fetchImpl = fetch) {
  const parts = String(token || '').split('.')
  if (parts.length !== 3) return null
  let header, claims
  try {
    header = JSON.parse(new TextDecoder().decode(b64urlBytes(parts[0])))
    claims = JSON.parse(new TextDecoder().decode(b64urlBytes(parts[1])))
  } catch { return null }
  if (header.alg !== 'RS256' || !header.kid) return null
  if (!oidcJwks || now - oidcJwksAt > 3600_000 || !oidcJwks.some(k => k.kid === header.kid)) {
    const res = await fetchImpl(`${OIDC_ISSUER}/.well-known/jwks`)
    if (!res.ok) return null
    oidcJwks = ((await res.json()).keys || [])
    oidcJwksAt = now
  }
  const jwk = oidcJwks.find(k => k.kid === header.kid)
  if (!jwk) return null
  const key = await crypto.subtle.importKey('jwk', { kty: jwk.kty, n: jwk.n, e: jwk.e, alg: 'RS256', ext: true }, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify'])
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64urlBytes(parts[2]), new TextEncoder().encode(`${parts[0]}.${parts[1]}`))
  if (!ok) return null
  const sec = Math.floor(now / 1000)
  const repo = env.REPO || 'DeviousDevv303/forgeclaw'
  if (claims.iss !== OIDC_ISSUER || claims.aud !== OIDC_AUDIENCE) return null
  if (typeof claims.exp !== 'number' || claims.exp < sec - 60 || (typeof claims.nbf === 'number' && claims.nbf > sec + 60)) return null
  if (claims.repository !== repo || claims.ref !== 'refs/heads/main') return null
  const allowed = SEALING_WORKFLOWS.map(w => `${repo}/.github/workflows/${w}@refs/heads/main`)
  if (!allowed.includes(claims.job_workflow_ref)) return null
  return claims
}

async function actionsPayloadKey(request, env, cors) {
  const auth = request.headers.get('Authorization') || ''
  const claims = await verifyActionsOidc(auth.replace(/^Bearer\s+/i, ''), env)
  if (!claims) return json({ error: 'a GitHub Actions OIDC token from a sealing workflow on main is required' }, 401, cors)
  if (!env.PAYLOAD_KEY) return json({ error: 'payload encryption is not configured' }, 503, cors)
  return new Response(JSON.stringify({ v: 1, key: env.PAYLOAD_KEY }), { status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...(cors || {}) } })
}

/**
 * Corpus status (owner directive 2026-12-07: "make sure it reflects there as well"). The
 * training machine publishes the real pipeline state (admission inbox rows, newest admission,
 * captures waiting, the current run and its mix size) into LEARN under corpus:status; the app's
 * NEXUS panel reads it here with the same credential it captures with, so what the owner sees
 * is the corpus the runs actually train on — not only the browser-local records, whose
 * auto-add feed ended with the Nexus Bank observer on 2026-11-11.
 */
async function corpusStatus(request, env, cors) {
  const member = familyMemberName(request, env)
  if (!member) return json({ error: 'family code or owner key required' }, 401, cors)
  if (!env.LEARN) return json({ error: 'corpus status is not configured' }, 503, cors)
  const value = await env.LEARN.get('corpus:status')
  if (!value) return json({ ok: false, reason: 'no corpus status published yet' }, 200, cors)
  return new Response(value, { status: 200, headers: { 'Content-Type': 'application/json', ...(cors || {}) } })
}

/**
 * Owner-key provisioning (owner directive 2026-12-07: no manual setup steps). The owner's app
 * proves it is the owner with the GitHub token it already holds: the relay asks GitHub who the
 * token belongs to and answers with OWNER_KEY only when that login owns this relay's REPO. The
 * app then saves the key itself, which turns on setup mirroring, the owner's coding route and
 * signed NEXUS capture without the owner typing anything. A family code never reaches this.
 */
async function provisionOwnerKey(request, env, cors) {
  if (!env.OWNER_KEY) return json({ error: 'owner key is not configured on the relay' }, 503, cors)
  const auth = request.headers.get('Authorization') || ''
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : ''
  if (!token) return json({ error: 'GitHub token required' }, 401, cors)
  const owner = String(env.REPO || 'DeviousDevv303/forgeclaw').split('/')[0].toLowerCase()
  let login = ''
  try {
    const res = await fetch('https://api.github.com/user', { headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'forgeclaw-relay', 'X-GitHub-Api-Version': '2022-11-28' } })
    if (res.ok) login = String((await res.json())?.login || '').toLowerCase()
  } catch { /* unreachable GitHub: refuse below */ }
  if (!login || login !== owner) return json({ error: 'not the repository owner' }, 403, cors)
  return json({ ownerKey: env.OWNER_KEY }, 200, cors)
}

/**
 * Owner setup mirror (owner directive 2026-12-07: "however I have it set up at the time, I want
 * it to reflect on their end"). The owner's app PUTs its non-secret settings with OWNER_KEY;
 * family devices GET them with the family code and apply them. The app decides which keys are
 * mirrorable (src/lib/familyProfile.ts); this route only stores one bounded JSON object and
 * rejects anything token-shaped, so a secret can never be published to family devices.
 */
async function putFamilyProfile(request, env, cors) {
  if (!env.OWNER_KEY || !sameSecret(request.headers.get('Authorization') || '', `Bearer ${env.OWNER_KEY}`)) return json({ error: 'owner key required' }, 401, cors)
  if (!env.LEARN) return json({ error: 'relay storage is not configured' }, 503, cors)
  const text = await request.text()
  if (text.length > MAX_FAMILY_PROFILE_BYTES) return json({ error: 'profile too large' }, 413, cors)
  let body
  try { body = JSON.parse(text) } catch { return json({ error: 'body must be JSON {"settings": {...}}' }, 400, cors) }
  const settings = body && typeof body === 'object' ? body.settings : undefined
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return json({ error: 'settings must be an object' }, 400, cors)
  for (const [key, value] of Object.entries(settings)) {
    if (typeof value !== 'string') return json({ error: `setting ${key} must be a string` }, 400, cors)
    SECRET_RE.lastIndex = 0
    if (SECRET_RE.test(value)) return json({ error: `setting ${key} looks like a secret; not published` }, 400, cors)
  }
  const profile = { settings, updatedAt: Date.now() }
  await env.LEARN.put(FAMILY_PROFILE_KV_KEY, JSON.stringify(profile))
  return json({ ok: true, updatedAt: profile.updatedAt }, 200, cors)
}

async function getFamilyProfile(env, cors) {
  if (!env.LEARN) return json({ settings: {}, updatedAt: 0 }, 200, cors)
  const raw = await env.LEARN.get(FAMILY_PROFILE_KV_KEY)
  if (!raw) return json({ settings: {}, updatedAt: 0 }, 200, cors)
  try { return json(JSON.parse(raw), 200, cors) } catch { return json({ settings: {}, updatedAt: 0 }, 200, cors) }
}

async function familyProxy(request, env, cors, url) {
  const repo = env.REPO || 'DeviousDevv303/forgeclaw'
  const m = /^\/v1\/family\/repos\/([^/]+)\/([^/]+)\/actions\/(.+)$/.exec(url.pathname)
  if (!m || `${decodeURIComponent(m[1])}/${decodeURIComponent(m[2])}` !== repo) {
    return json({ error: 'family routes are scoped to the ForgeClaw repository' }, 403, cors)
  }
  const rest = m[3]
  const denied = workflow => json({ error: `workflow '${workflow}' is not family-unlocked` }, 403, cors)

  const dispatch = /^workflows\/([^/]+)\/dispatches$/.exec(rest)
  if (request.method === 'POST' && dispatch) {
    const workflow = decodeURIComponent(dispatch[1])
    if (!familyWorkflowAllowed(env, workflow)) return denied(workflow)
    const hourlyCap = Number(env.FAMILY_MAX_PER_HOUR || 0)
    if (hourlyCap > 0 && await overQuota(request, env, 'family', hourlyCap)) {
      return json({ error: 'family hourly limit reached; try again later' }, 429, cors)
    }
    const concurrentCap = Number(env.FAMILY_MAX_CONCURRENT || 0)
    if (concurrentCap > 0 && await familyRunsInProgress(env, workflow) >= concurrentCap) {
      return json({ error: 'family runs are busy; try again in a few minutes' }, 503, cors)
    }
    const body = await request.text()
    const res = await gh(env, `/actions/workflows/${workflow}/dispatches`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body,
    })
    return passthrough(res, cors)
  }

  const runsList = /^workflows\/([^/]+)\/runs$/.exec(rest)
  if (request.method === 'GET' && runsList) {
    const workflow = decodeURIComponent(runsList[1])
    if (!familyWorkflowAllowed(env, workflow)) return denied(workflow)
    return passthrough(await gh(env, `/actions/workflows/${workflow}/runs${url.search}`), cors)
  }

  const runRoute = /^runs\/(\d+)(\/artifacts)?$/.exec(rest)
  if (request.method === 'GET' && runRoute) {
    const { res, run, status, workflow } = await runWorkflow(env, runRoute[1])
    if (!run) return passthrough(res, cors)
    if (!familyWorkflowAllowed(env, workflow)) return denied(workflow)
    if (!runRoute[2]) return json(run, status, cors)
    return passthrough(await gh(env, `/actions/runs/${runRoute[1]}/artifacts${url.search}`), cors)
  }

  const zipRoute = /^artifacts\/(\d+)\/zip$/.exec(rest)
  if (request.method === 'GET' && zipRoute) {
    const artRes = await gh(env, `/actions/artifacts/${zipRoute[1]}`)
    if (!artRes.ok) return passthrough(artRes, cors)
    const art = await artRes.json()
    const runId = art?.workflow_run?.id
    if (!runId) return json({ error: 'artifact has no workflow run' }, 404, cors)
    const { workflow } = await runWorkflow(env, runId)
    if (!workflow || !familyWorkflowAllowed(env, workflow)) return denied(workflow || 'unknown')
    return passthrough(await gh(env, `/actions/artifacts/${zipRoute[1]}/zip`, { redirect: 'follow' }), cors)
  }

  return json({ error: 'not a family-unlocked route' }, 403, cors)
}

/**
 * Family coding routes (owner directive 2026-12-07): a coding agent (OpenCode) on a family
 * member's own PC points at {relay}/v1/family with the member's code as its API key. The
 * relay calls the model itself through the Workers AI binding — no API key exists anywhere
 * on the family PC and no key is ever issued. The model is fixed server-side (CODE_MODEL);
 * whatever model the client asks for is ignored. Every completed call is captured as a
 * signed kind:"code" learning record through the same OWNER_KEY path as visitor learning,
 * so NEXUS harvests family coding runs exactly like Qwen runs; a capture failure is
 * logged to err: and never fails the call. These routes grant no GitHub access of any
 * kind, and the /seat-orders owner boundary is untouched by them.
 */
const DEFAULT_CODE_MODEL = '@cf/qwen/qwen3.8-27b'
const MAX_CODE_REQUEST_CHARS = 512000
const MAX_CODE_RECORD_BYTES = 64000
const MAX_CODE_RESULT_CHARS = 16000

export function codeModel(env) { return env.CODE_MODEL || DEFAULT_CODE_MODEL }

/**
 * Every code the coding routes accept: the shared family code (member "family") plus the
 * per-person codes in the FAMILY_CODES secret (JSON {"member-name":"code"}). Removing a
 * name from FAMILY_CODES revokes that code at the next request; the shared code and the
 * other names are untouched. A malformed FAMILY_CODES value configures nobody extra.
 */
export function familyCodeMap(env) {
  const map = new Map()
  if (env.FAMILY_CODE) map.set('family', env.FAMILY_CODE)
  if (env.FAMILY_CODES) {
    try {
      const parsed = JSON.parse(env.FAMILY_CODES)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        for (const [name, code] of Object.entries(parsed)) {
          if (typeof code === 'string' && code) map.set(name, code)
        }
      }
    } catch { /* a malformed map configures nobody beyond the shared code */ }
  }
  return map
}

/** The member name a request's bearer code belongs to, or null. Each candidate is compared
 * with the same constant-time comparison the relay's other credentials use. The owner's
 * own device presents the relay owner key (the app already holds it for the NEXUS
 * import), so OWNER_KEY is a member credential named "owner" on these routes only —
 * it grants coding calls, never owner authority: /seat-orders checks OWNER_CODE
 * separately and is untouched. */
export function familyMemberName(request, env) {
  const auth = request.headers.get('Authorization') || ''
  if (env.OWNER_KEY && sameSecret(auth, `Bearer ${env.OWNER_KEY}`)) return 'owner'
  for (const [name, code] of familyCodeMap(env)) {
    if (sameSecret(auth, `Bearer ${code}`)) return name
  }
  return null
}

/**
 * Spend one daily coding call for a member, or report the cap. There is NO cap by
 * default (owner directive 2026-12-07: no limits on family coding — the only ceiling
 * is Cloudflare's own model allowance); a cap applies only when the owner sets
 * FAMILY_CODE_MAX_REQ_PER_DAY to a positive number, counted per code name in RATE KV
 * (key codecap:<member>:<UTC day>), so it resets at 00:00 UTC. No RATE binding also
 * means no cap. A KV error propagates: when a cap IS set, it is what bounds model
 * spend, so it fails closed like the model routes' quota.
 */
export async function spendCodeCall(env, member) {
  if (!env.RATE) return 'ok'
  const cap = Number(env.FAMILY_CODE_MAX_REQ_PER_DAY || 0)
  if (!(cap > 0)) return 'ok'
  const key = `codecap:${member}:${new Date().toISOString().slice(0, 10)}`
  const used = Number(await env.RATE.get(key)) || 0
  if (used >= cap) return 'capped'
  await env.RATE.put(key, String(used + 1), { expirationTtl: 2 * 86400 })
  return 'ok'
}

/**
 * Workers AI allowance exhaustion, recognized from the error the binding throws. The
 * exact upstream wording is Cloudflare's, so the match is deliberately broad (neuron /
 * quota / allowance phrasing); the route answers with the fixed allowance body either way.
 */
function isAllowanceError(error) {
  return /neuron|quota|allowance|too many requests/i.test(String(error?.message || error || ''))
}

/** Workers AI legacy tool calls ({name, arguments}) in OpenAI shape ({id, type, function}). */
function normalizeToolCalls(toolCalls) {
  if (!Array.isArray(toolCalls)) return []
  return toolCalls.map((tc, i) => {
    if (tc && typeof tc === 'object' && tc.function && typeof tc.function === 'object') {
      return { id: String(tc.id || `call_${i}`), type: 'function', function: { name: String(tc.function.name || ''), arguments: typeof tc.function.arguments === 'string' ? tc.function.arguments : JSON.stringify(tc.function.arguments ?? {}) } }
    }
    return { id: String(tc?.id || `call_${i}`), type: 'function', function: { name: String(tc?.name || ''), arguments: typeof tc?.arguments === 'string' ? tc.arguments : JSON.stringify(tc?.arguments ?? {}) } }
  })
}

/**
 * A Workers AI non-streamed result in OpenAI shape: an already-OpenAI-shaped result
 * passes through (model corrected to the server-fixed one); the legacy
 * {response, tool_calls} shape is wrapped.
 */
function normalizeChatCompletion(result, model) {
  if (result && Array.isArray(result.choices)) return { ...result, model }
  const toolCalls = normalizeToolCalls(result?.tool_calls)
  const message = { role: 'assistant', content: typeof result?.response === 'string' ? result.response : '' }
  if (toolCalls.length) message.tool_calls = toolCalls
  return {
    id: `chatcmpl-${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`,
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{ index: 0, message, finish_reason: toolCalls.length ? 'tool_calls' : 'stop' }],
    ...(result?.usage ? { usage: result.usage } : {}),
  }
}

/**
 * Normalize a Workers AI SSE stream into OpenAI chat.completion.chunk SSE, accumulating
 * the full text, tool calls and usage for the learning record. Upstream chunks arrive in
 * either of Workers AI's two shapes — OpenAI chunks (choices[].delta) or the legacy
 * {response} token shape — and leave in OpenAI shape only. onDone fires exactly once,
 * with what was accumulated, when the stream ends or breaks.
 */
function normalizeAiStream(upstream, model, onDone) {
  const encoder = new TextEncoder()
  const decoder = new TextDecoder()
  const acc = { text: '', toolCalls: [], usage: undefined, outcome: 'completed' }
  const toolByIndex = new Map()
  let sawFinish = false
  let firstChunk = true
  return new ReadableStream({
    async start(controller) {
      const emit = obj => controller.enqueue(encoder.encode(`data: ${JSON.stringify(obj)}\n\n`))
      const chunkShell = () => ({ id: 'chatcmpl-stream', object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model })
      let buffer = ''
      try {
        const reader = upstream.getReader()
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })
          let cut
          while ((cut = buffer.indexOf('\n\n')) >= 0) {
            const event = buffer.slice(0, cut)
            buffer = buffer.slice(cut + 2)
            const data = event.split('\n').find(l => l.startsWith('data:'))?.slice(5).trim()
            if (!data || data === '[DONE]') continue
            let obj
            try { obj = JSON.parse(data) } catch { continue }
            if (obj.usage) acc.usage = obj.usage
            const choice = Array.isArray(obj.choices) ? obj.choices[0] : undefined
            if (choice) {
              const delta = choice.delta || {}
              if (typeof delta.content === 'string') acc.text += delta.content
              if (Array.isArray(delta.tool_calls)) {
                for (const tc of delta.tool_calls) {
                  const idx = Number(tc.index ?? toolByIndex.size)
                  const cur = toolByIndex.get(idx) || { id: String(tc.id || `call_${idx}`), type: 'function', function: { name: '', arguments: '' } }
                  if (tc.id) cur.id = String(tc.id)
                  if (tc.function?.name) cur.function.name += tc.function.name
                  if (typeof tc.function?.arguments === 'string') cur.function.arguments += tc.function.arguments
                  toolByIndex.set(idx, cur)
                }
              }
              if (choice.finish_reason) sawFinish = true
              emit({ ...obj, model })
            } else if (obj.usage) {
              emit({ ...obj, model })
            } else if (typeof obj.response === 'string' || Array.isArray(obj.tool_calls)) {
              const delta = {}
              if (firstChunk) delta.role = 'assistant'
              if (typeof obj.response === 'string' && obj.response) { delta.content = obj.response; acc.text += obj.response }
              if (Array.isArray(obj.tool_calls)) {
                delta.tool_calls = normalizeToolCalls(obj.tool_calls).map((tc, i) => ({ index: i, ...tc }))
                for (const tc of delta.tool_calls) toolByIndex.set(tc.index, { id: tc.id, type: 'function', function: tc.function })
              }
              emit({ ...chunkShell(), choices: [{ index: 0, delta, finish_reason: null }] })
            }
            firstChunk = false
          }
        }
      } catch (error) {
        acc.outcome = 'failed'
        emit({ error: 'model stream failed' })
      }
      acc.toolCalls = [...toolByIndex.entries()].sort((a, b) => a[0] - b[0]).map(([, tc]) => tc)
      if (!sawFinish) {
        emit({ ...chunkShell(), choices: [{ index: 0, delta: {}, finish_reason: toolByIndex.size ? 'tool_calls' : 'stop' }] })
      }
      controller.enqueue(encoder.encode('data: [DONE]\n\n'))
      onDone(acc)
      controller.close()
    },
  })
}

/**
 * Sealed at rest (owner ruling 2026-12-11: "everything that needs encryption gets encrypted — recoverably, keys in
 * our hands"). On the owner's device the system prompt carries the owner's private reasoning framework
 * (src/lib/ownerScaffold.ts), and code records used to store it in plain text. A code record's system messages are
 * now sealed with PAYLOAD_KEY in the same fcenc:v1 format as the workflow payloads (src/lib/payloadSeal.ts,
 * .github/scripts/payload_seal.py open_sealed), so the owner can always open them and no one else can read them.
 * Fail closed: with no usable key, or if sealing throws, the system text is WITHHELD from the record, never
 * stored plain. The coding call itself is unaffected either way.
 */
export const SEALED_PREFIX = 'fcenc:v1:'
export const SYSTEM_WITHHELD = '[system prompt withheld: the relay had no usable PAYLOAD_KEY, and it is never stored plain]'

function b64FromBytes(bytes) {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(binary)
}

async function payloadCryptoKey(env) {
  const b64 = String(env.PAYLOAD_KEY || '').trim()
  if (!b64) return null
  try {
    const raw = Uint8Array.from(atob(b64), c => c.charCodeAt(0))
    if (raw.length !== 32) return null
    return await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt'])
  } catch { return null }
}

/** fcenc:v1: + base64( iv[12] || AES-256-GCM( deflate-raw( utf-8 text ) ) ) — byte-compatible with payloadSeal.ts. */
export async function sealAtRest(text, key) {
  const packed = new Uint8Array(await new Response(new Blob([new TextEncoder().encode(text)]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer())
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, packed))
  const out = new Uint8Array(12 + cipher.length)
  out.set(iv, 0)
  out.set(cipher, 12)
  return SEALED_PREFIX + b64FromBytes(out)
}

/** A copy of messages with every non-empty system message sealed (or withheld); state is what happened. */
export async function sealSystemMessages(env, messages) {
  const list = Array.isArray(messages) ? messages : []
  if (!list.some(m => m && m.role === 'system')) return { messages: list, state: 'none' }
  const key = await payloadCryptoKey(env)
  let withheld = false
  const out = []
  for (const m of list) {
    if (!m || m.role !== 'system') { out.push(m); continue }
    const text = typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? '')
    if (!text || text.startsWith(SEALED_PREFIX)) { out.push(m); continue }
    let sealed = null
    if (key) { try { sealed = await sealAtRest(text, key) } catch { sealed = null } }
    if (sealed) out.push({ ...m, content: sealed })
    else { out.push({ ...m, content: SYSTEM_WITHHELD }); withheld = true }
  }
  return { messages: out, state: withheld ? 'withheld' : 'sealed' }
}

/** The capture-event fields that carry what a person typed and what came back. */
export const SEALED_EVENT_FIELDS = ['input', 'result']
export const EVENT_FIELD_WITHHELD = '[withheld: the relay had no usable PAYLOAD_KEY, and it is never stored plain]'

/**
 * A copy of a capture event with its input/result sealed. failClosed: with no usable key the text is withheld (new
 * captures); without it the event is returned unchanged and state is 'no-key' (the reseal pass, which must never
 * destroy a stored record it cannot seal).
 */
export async function sealEventFields(env, event, { failClosed }) {
  if (!event || typeof event !== 'object') return { event, state: 'none' }
  const plain = SEALED_EVENT_FIELDS.filter(f => typeof event[f] === 'string' && event[f] && !event[f].startsWith(SEALED_PREFIX))
  if (!plain.length) return { event, state: 'none' }
  const key = await payloadCryptoKey(env)
  if (!key && !failClosed) return { event, state: 'no-key' }
  const out = { ...event }
  let withheld = false
  for (const f of plain) {
    let sealed = null
    if (key) { try { sealed = await sealAtRest(event[f], key) } catch { sealed = null } }
    if (sealed) out[f] = sealed
    else if (failClosed) { out[f] = EVENT_FIELD_WITHHELD; withheld = true }
    else return { event, state: 'no-key' }
  }
  return { event: out, state: withheld ? 'withheld' : 'sealed' }
}

/**
 * Seal one stored record's plain fields (owner ruling 2026-12-11: records captured before #567 sit in KV in plain
 * text). Code records: system messages. Capture events: input/result. Returns the new record (re-signed with
 * OWNER_KEY), or null when nothing needed sealing. Never withholds: a record that cannot be sealed stays as it is.
 */
export async function resealRecord(env, record) {
  if (!record || typeof record !== 'object') return null
  let next = null
  if (record.kind === 'code' && Array.isArray(record.messages)) {
    const plainSystem = record.messages.some(m => m && m.role === 'system' && typeof m.content === 'string' && m.content && !m.content.startsWith(SEALED_PREFIX) && m.content !== SYSTEM_WITHHELD)
    if (!plainSystem || !(await payloadCryptoKey(env))) return null
    const atRest = await sealSystemMessages(env, record.messages)
    if (atRest.state !== 'sealed') return null
    next = { ...record, messages: atRest.messages, system: 'sealed' }
  } else if (record.kind === 'event') {
    const atRest = await sealEventFields(env, record.event, { failClosed: false })
    if (atRest.state !== 'sealed') return null
    next = { ...record, event: atRest.event, sealed: 'sealed' }
  } else {
    return null
  }
  delete next.sig
  next.sig = await hmacHex(env.OWNER_KEY, canonicalRecord(next))
  return next
}

/**
 * POST /v1/owner/reseal?prefix=learn:|cap:&cursor=… (owner key): seal the plain records already in LEARN, one page
 * (up to 200 keys) per call, keeping each key's expiration. Visitor answer/research records are not touched (the
 * in-app importer reads them). 503 without PAYLOAD_KEY: nothing is changed rather than anything withheld.
 */
async function resealStored(request, env, cors, url) {
  if (request.method !== 'POST') return json({ error: 'method not allowed' }, 405, cors)
  if (!env.OWNER_KEY || !sameSecret(request.headers.get('Authorization') || '', `Bearer ${env.OWNER_KEY}`)) return json({ error: 'owner key required' }, 401, cors)
  if (!env.LEARN) return json({ error: 'learning store is not configured' }, 503, cors)
  if (!(await payloadCryptoKey(env))) return json({ error: 'payload encryption is not configured; nothing was changed' }, 503, cors)
  const prefix = url.searchParams.get('prefix') || 'learn:'
  if (prefix !== 'learn:' && prefix !== 'cap:') return json({ error: 'prefix must be learn: or cap:' }, 400, cors)
  const list = await env.LEARN.list({ prefix, limit: 200, cursor: url.searchParams.get('cursor') || undefined })
  let scanned = 0
  let resealed = 0
  for (const key of list.keys) {
    scanned++
    const value = await env.LEARN.get(key.name)
    if (!value) continue
    let record
    try { record = JSON.parse(value) } catch { continue }
    const next = await resealRecord(env, record)
    if (!next) continue
    await env.LEARN.put(key.name, JSON.stringify(next), key.expiration ? { expiration: key.expiration } : {})
    resealed++
  }
  return json({ prefix, scanned, resealed, complete: list.list_complete !== false, cursor: list.cursor || null }, 200, cors)
}

/**
 * Capture one completed coding call as a signed kind:"code" record in LEARN, keyed
 * learn:<ts>:<id> exactly like visitor learning and signed with OWNER_KEY over the same
 * canonical form, so the owner's import verifies it the same way. Code records carry
 * their own size cap (MAX_CODE_RECORD_BYTES): the oldest messages are dropped first,
 * then the result is sliced. No visitor dedupe applies — every call is one record.
 * Any failure (no LEARN, no OWNER_KEY, a KV error) is logged to err: when possible and
 * never thrown: a lost record must not fail a coding call that already succeeded.
 */
async function recordCodeLearning(env, entry) {
  try {
    if (!env.LEARN || !env.OWNER_KEY) throw new Error('learning capture is not configured on the relay')
    const atRest = await sealSystemMessages(env, entry.messages)
    const record = {
      v: 2,
      id: `code-${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`,
      kind: 'code',
      member: entry.member,
      model: entry.model,
      messages: atRest.messages,
      ...(atRest.state !== 'none' ? { system: atRest.state } : {}),
      result: String(entry.text || '').slice(0, MAX_CODE_RESULT_CHARS),
      outcome: entry.outcome || 'completed',
      seconds: Math.max(0, Math.round((Date.now() - entry.startedAt) / 1000)),
      ...(entry.toolCalls?.length ? { tool_calls: entry.toolCalls } : {}),
      ...(entry.usage ? { usage: entry.usage } : {}),
      ...(entry.stepId ? { step: entry.stepId } : {}),
      ts: new Date().toISOString(),
    }
    while (record.messages.length > 1 && JSON.stringify(record).length > MAX_CODE_RECORD_BYTES) record.messages = record.messages.slice(1)
    if (JSON.stringify(record).length > MAX_CODE_RECORD_BYTES) record.result = record.result.slice(0, 4000)
    record.sig = await hmacHex(env.OWNER_KEY, canonicalRecord(record))
    await env.LEARN.put(`learn:${record.ts}:${record.id}`, JSON.stringify(record), { expirationTtl: LEARN_TTL_S })
  } catch (error) {
    try {
      if (env.LEARN) {
        const report = { mode: 'code', app: 'family-coding', ua: '', ts: new Date().toISOString(), entries: [{ timestamp: Date.now(), level: 'error', source: 'family-coding', message: `learning capture failed: ${error instanceof Error ? error.message : String(error)}`.slice(0, MAX_ERROR_CHARS) }] }
        await env.LEARN.put(`err:${report.ts}:${crypto.randomUUID().slice(0, 8)}`, JSON.stringify(report), { expirationTtl: LEARN_TTL_S })
      }
    } catch { /* the caller already has their answer; nothing here may fail it */ }
  }
}

/**
 * The shape of a raw Workers AI chat result BEFORE normalizeChatCompletion touches it:
 * field names, presence, types and lengths only — never content. Paired with the
 * normalized outcome in recordStepShape, this is the in-vs-out comparison for one coder
 * step: if the raw layer held an answer the normalized layer dropped, the relay's
 * shaping is convicted by the row; if the raw layer itself was empty, the model is.
 * (Diagnosis directive 2026-12-11: the empty-completion deaths were invisible because
 * learning records store only the post-shaping view.)
 */
function rawCompletionShape(result) {
  const obj = !!result && typeof result === 'object' ? result : null
  const choices = obj && Array.isArray(obj.choices) ? obj.choices : null
  const firstMessage = choices?.[0]?.message || null
  // The comparable "what did the model say" payload: choices[0].message.content when the
  // upstream answered in OpenAI shape, otherwise the Workers AI `response` field.
  const payload = firstMessage ? firstMessage.content : (obj ? obj.response : undefined)
  const rawCalls = Array.isArray(firstMessage?.tool_calls) ? firstMessage.tool_calls.length
    : (Array.isArray(obj?.tool_calls) ? obj.tool_calls.length : 0)
  return {
    result_keys: obj ? Object.keys(obj).slice(0, 16) : [],
    // The nested levels the normalizer actually reads when choices is present: an answer
    // hiding in an unexpected field lives here, not at the top level (kimi amendment).
    choice_keys: choices?.[0] && typeof choices[0] === 'object' ? Object.keys(choices[0]).slice(0, 16) : [],
    message_keys: firstMessage && typeof firstMessage === 'object' ? Object.keys(firstMessage).slice(0, 16) : [],
    choices_present: !!choices,
    response_present: typeof payload !== 'undefined',
    response_type: payload === null ? 'null' : typeof payload,
    response_length: typeof payload === 'string' ? payload.length : 0,
    tool_calls_count: rawCalls,
    finish_reason: typeof choices?.[0]?.finish_reason === 'string' ? choices[0].finish_reason : null,
  }
}

/**
 * One metadata row per coder step, keyed `shape:` beside the `learn:` row and joined to
 * it by the step id (the learn record carries it as `step`). Metadata only, HMAC-signed
 * like the learning records. Lives outside the learn: stream on purpose: it is
 * diagnostics, not training corpus. Never throws — diagnostics must not fail an answer.
 */
async function recordStepShape(env, entry) {
  try {
    if (!env.LEARN || !env.OWNER_KEY) return
    const message = entry.completion?.choices?.[0]?.message || {}
    const text = typeof message.content === 'string' ? message.content : ''
    const calls = Array.isArray(message.tool_calls) ? message.tool_calls.length : 0
    const record = {
      v: 1,
      id: entry.stepId,
      kind: 'step-shape',
      member: entry.member,
      model: entry.model,
      ts: new Date().toISOString(),
      seconds: Math.max(0, Math.round((Date.now() - entry.startedAt) / 1000)),
      continuation_retry: entry.continuationRetry === true,
      raw: entry.raw,
      normalized: { text_length: text.length, tool_calls_count: calls, empty: !text && calls === 0 },
    }
    record.sig = await hmacHex(env.OWNER_KEY, canonicalRecord(record))
    await env.LEARN.put(`shape:${record.ts}:${record.id}`, JSON.stringify(record), { expirationTtl: LEARN_TTL_S })
  } catch { /* the caller already has their answer; nothing here may fail it */ }
}

async function familyCoding(request, env, ctx, url, cors) {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors || undefined })
  if (familyCodeMap(env).size === 0 && !env.OWNER_KEY) return json({ error: 'family coding is not configured' }, 503, cors)
  const member = familyMemberName(request, env)
  if (!member) return json({ error: 'family code required' }, 401, cors)
  if (url.pathname === '/v1/family/models') {
    if (request.method !== 'GET') return json({ error: 'method not allowed' }, 405, cors)
    return json({ object: 'list', data: [{ id: codeModel(env), object: 'model', owned_by: 'forgeclaw-relay' }] }, 200, cors)
  }
  if (request.method !== 'POST') return json({ error: 'method not allowed' }, 405, cors)
  if (!env.AI) return json({ error: 'model is not configured' }, 503, cors)
  let body
  try { body = await request.json() } catch { return json({ error: 'body must be JSON' }, 400, cors) }
  const messages = Array.isArray(body?.messages) ? body.messages : null
  if (!messages || !messages.length) return json({ error: 'messages is required' }, 400, cors)
  if (JSON.stringify(messages).length > MAX_CODE_REQUEST_CHARS) return json({ error: 'messages are too large' }, 413, cors)
  if ((await spendCodeCall(env, member)) === 'capped') {
    return json({ error: `daily family coding limit reached for ${member}; resets 00:00 UTC` }, 429, cors)
  }
  const model = codeModel(env)
  const input = {
    messages,
    ...(Array.isArray(body.tools) && body.tools.length ? { tools: body.tools } : {}),
    ...(typeof body.tool_choice !== 'undefined' ? { tool_choice: body.tool_choice } : {}),
  }
  const startedAt = Date.now()
  // One step id per relay request, minted fresh from crypto.randomUUID for THIS call:
  // every app-side retry is its own request, so attempts never share a step id.
  const stepId = `step-${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`
  // A retry carrying the app's continuation nudge is visible in the request itself; flag it
  // on the shape row so retries are observed in the record, not inferred from app code.
  const continuationRetry = messages.some(m => m && m.role === 'user' && typeof m.content === 'string' && m.content.includes('[CODER CONTINUATION]'))
  const capture = acc => {
    const p = recordCodeLearning(env, { member, model, messages, startedAt, stepId, text: acc.text, toolCalls: acc.toolCalls, usage: acc.usage, outcome: acc.outcome })
    if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(p)
    return p
  }
  let result
  try {
    result = await env.AI.run(model, { ...input, stream: body.stream === true })
  } catch (error) {
    if (isAllowanceError(error)) return json({ error: 'daily model allowance used; resets 00:00 UTC' }, 429, cors)
    throw error
  }
  if (body.stream === true) {
    const upstream = result && typeof result.getReader === 'function' ? result : result?.body
    if (!upstream || typeof upstream.getReader !== 'function') {
      // The binding answered whole despite the stream request; answer whole.
      const rawShape = rawCompletionShape(result)
      const completion = normalizeChatCompletion(result, model)
      const message = completion.choices?.[0]?.message || {}
      await capture({ text: message.content || '', toolCalls: message.tool_calls || [], usage: completion.usage, outcome: 'completed' })
      await recordStepShape(env, { stepId, member, model, startedAt, raw: rawShape, completion, continuationRetry })
      return json(completion, 200, cors)
    }
    return new Response(normalizeAiStream(upstream, model, capture), { status: 200, headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', ...(cors || {}) } })
  }
  const rawShape = rawCompletionShape(result)
  const completion = normalizeChatCompletion(result, model)
  const message = completion.choices?.[0]?.message || {}
  await capture({ text: message.content || '', toolCalls: message.tool_calls || [], usage: completion.usage, outcome: 'completed' })
  await recordStepShape(env, { stepId, member, model, startedAt, raw: rawShape, completion, continuationRetry })
  return json(completion, 200, cors)
}

/**
 * Nexus Isles seat orders (owner directive 2026-11-22, "complete the playable game").
 *
 * The resident view's orders chat box composes owner order entries and POSTs them to
 * /seat-orders here; this route appends them — authenticated with the owner's OWN
 * code (the OWNER_CODE secret), never the shared family code — to the world's orders
 * file (DeviousDevv303/nexus-isles, branch live-world, world-data/seat-orders.json),
 * which the Nexus Isles runner reads fresh on every proposal. Three layers,
 * separately guaranteed:
 *
 *   1. HTTP authorization: only a request carrying the owner code reaches the write
 *      path at all; unauthorized requests write nothing. The family code does NOT
 *      authorize these routes: it is a shared family-tier credential, and owner
 *      authority is a different thing (GPT evidence audit, 2026-11-23).
 *   2. Deduplication: an entry whose complete canonical identity (seat, tick, the
 *      exact operator identity, standing, directive, orders) already exists anywhere
 *      in the seat's file appends nothing — so a stale retry of an order that a
 *      correction superseded can never resurrect it. Identity is the exact operator
 *      string, deliberately: deduplication detects a retry of the SAME submission
 *      by the SAME author; precedence classes are the runner's separate concern
 *      (layer 3), and two different authors' identical orders are two records, not
 *      a retry.
 *   3. Engine precedence: what governs a tick is decided by the Nexus Isles runner
 *      from the file (owner class beats operator class, last-in-class wins). This
 *      relay only records; it never decides an outcome, and no response from these
 *      routes claims the engine accepted anything — "recorded" means recorded.
 *
 * The GitHub credential is the GITHUB_TOKEN_NEXUS secret (nexus-isles only, Contents:
 * Read and write), held server-side only; the browser authenticates with the owner
 * code alone and never sees any token.
 */
const NEXUS_REPO = 'DeviousDevv303/nexus-isles'
const SEAT_ORDERS_BRANCH = 'live-world'
const SEAT_ORDERS_FILE = 'world-data/seat-orders.json'

function ghNexus(env, path, init = {}) {
  return fetch(`https://api.github.com/repos/${NEXUS_REPO}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${env.GITHUB_TOKEN_NEXUS}`, Accept: 'application/vnd.github+json', 'User-Agent': 'forgeclaw-relay', 'X-GitHub-Api-Version': '2022-11-28', ...(init.headers || {}) },
  })
}

function b64EncodeUtf8(text) {
  const bytes = new TextEncoder().encode(text)
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(bin)
}

function b64DecodeUtf8(b64) {
  const bin = atob(String(b64).replace(/\s/g, ''))
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return new TextDecoder().decode(bytes)
}

function isRecordValue(v) { return typeof v === 'object' && v !== null && !Array.isArray(v) }

/**
 * One seat-orders entry, validated and normalized exactly as the Nexus Isles runner's
 * parser validates it (runner/ownerOrders.ts, parseEntry) — the relay mirrors the
 * consumer, so anything recorded here parses there, and anything the parser would
 * refuse is refused here with the parser's own reason. Normalization matches too:
 * every order gains its args object ({} when absent), so two spellings of the same
 * order normalize identically. The engine's lawfulness verdict on an order (verb,
 * amounts, position) is NOT pre-judged here: the validator decides at resolution and
 * journals ACTION_REJECTED in the open, exactly as for any resident action.
 */
export function parseSeatOrderEntry(raw, index = 0) {
  const where = `seat orders entry ${index}`
  if (!isRecordValue(raw)) throw new Error(`${where}: must be an object`)
  const { tick, operator, orders, directive, standing } = raw
  if (tick !== null && !(typeof tick === 'number' && Number.isSafeInteger(tick) && tick >= 1)) {
    throw new Error(`${where}: tick must be null (standing) or an integer >= 1`)
  }
  if (standing !== undefined && typeof standing !== 'boolean') {
    throw new Error(`${where}: standing must be a boolean when present`)
  }
  if (standing === true && tick !== null) {
    throw new Error(`${where}: a standing entry carries tick: null`)
  }
  if (standing !== true && tick === null) {
    throw new Error(`${where}: a non-standing entry must name its tick`)
  }
  if (typeof operator !== 'string' || operator.length === 0) {
    throw new Error(`${where}: operator must be a non-empty string naming the author`)
  }
  if (!Array.isArray(orders)) throw new Error(`${where}: orders must be an array`)
  const parsedOrders = orders.map((o, i) => {
    if (!isRecordValue(o) || typeof o.verb !== 'string' || o.verb.length === 0) {
      throw new Error(`${where}: orders[${i}] must carry a non-empty verb`)
    }
    if (o.args !== undefined && !isRecordValue(o.args)) {
      throw new Error(`${where}: orders[${i}].args must be an object`)
    }
    return { verb: o.verb, args: o.args ?? {} }
  })
  if (directive !== undefined && typeof directive !== 'string') {
    throw new Error(`${where}: directive must be a string when present`)
  }
  return {
    tick,
    operator,
    orders: parsedOrders,
    ...(directive !== undefined ? { directive } : {}),
    // standing:false and an absent standing are the same logical entry — the
    // runner distinguishes only standing === true — so normalization drops the
    // false spelling. Without this, two spellings of one entry would carry two
    // canonical identities and a retry spelled the other way would append a
    // second copy of an order already recorded.
    ...(standing === true ? { standing: true } : {}),
  }
}

/** The whole orders file, validated as the runner's parseSeatOrdersFile validates it. */
export function parseSeatOrdersFile(raw) {
  if (!isRecordValue(raw)) throw new Error('seat orders file must be a JSON object')
  if (typeof raw.seat !== 'string' || raw.seat.length === 0) {
    throw new Error('seat orders file: seat must be a non-empty string')
  }
  if (!Array.isArray(raw.entries)) throw new Error('seat orders file: entries must be an array')
  return { seat: raw.seat, entries: raw.entries.map((e, i) => parseSeatOrderEntry(e, i)) }
}

/**
 * Deterministic canonical JSON: object keys sorted at every depth, arrays kept in
 * order. The same logical value always canonicalizes to the same string, regardless
 * of the key order it arrived with — duplicate matching compares these strings,
 * never raw serializations or insertion-ordered stringifies.
 */
export function canonicalSeatOrderJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalSeatOrderJson).join(',')}]`
  if (isRecordValue(value)) {
    return `{${Object.keys(value).sort().map(k => `${JSON.stringify(k)}:${canonicalSeatOrderJson(value[k])}`).join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

/**
 * The index of the file entry that IS the submitted entry, or -1. Identity is the
 * complete canonical entry — tick, operator (authorization class), standing,
 * directive and orders, within the one seat's file the route read (seat scoping is
 * the route's: it reads only the named seat's file and refuses a seat mismatch) —
 * matched against EVERY entry in the file, not just the latest: a retry of an order
 * that a later correction superseded is still a duplicate and appends nothing, so
 * the stale order stays superseded (owner-adopted rule from the GPT audit edge
 * case, 2026-11-22; the earlier latest-entry-only definition was withdrawn for
 * exactly this failure). An entry differing in any field — including a different
 * operator class carrying the same orders — is not a duplicate and appends
 * normally; precedence between classes is the runner's guarantee, not this check's.
 */
export function findSeatOrderDuplicate(file, entry) {
  const identity = canonicalSeatOrderJson(entry)
  return file.entries.findIndex(e => canonicalSeatOrderJson(e) === identity)
}

/**
 * The live orders file, parsed and normalized: { file, sha } (sha = the blob sha the
 * next write must name), or null when no orders file exists on live-world. Throws
 * with a plain reason when GitHub or the file itself cannot be read — callers turn
 * that into a 502 and write nothing.
 */
async function readLiveSeatOrders(env) {
  const res = await ghNexus(env, `/contents/${SEAT_ORDERS_FILE}?ref=${SEAT_ORDERS_BRANCH}`)
  if (res.status === 404) return null
  if (!res.ok) throw new Error(`GitHub ${res.status} reading the orders file`)
  const data = await res.json()
  let raw
  try { raw = JSON.parse(b64DecodeUtf8(data.content || '')) } catch { throw new Error('the existing seat-orders file is not valid JSON; nothing was written') }
  try {
    return { file: parseSeatOrdersFile(raw), sha: data.sha }
  } catch (error) {
    throw new Error(`the existing seat-orders file could not be parsed (${error instanceof Error ? error.message : String(error)}); nothing was written`)
  }
}

async function recordSeatOrder(request, env, cors) {
  if (!env.GITHUB_TOKEN_NEXUS) return json({ error: 'relay not configured for seat orders' }, 503, cors)
  let body
  try { body = await request.json() } catch { return json({ error: 'body must be JSON {"seat": "...", "entry": {...}}' }, 400, cors) }
  const seat = isRecordValue(body) ? body.seat : undefined
  if (typeof seat !== 'string' || seat.length === 0) return json({ error: 'seat must be a non-empty string' }, 400, cors)
  let entry
  try {
    entry = parseSeatOrderEntry(isRecordValue(body) ? body.entry : undefined)
  } catch (error) {
    return json({ error: error instanceof Error ? error.message : String(error) }, 400, cors)
  }
  // This route is the owner's own: the router's gate already authenticated the
  // caller with the OWNER_CODE — the owner's distinct credential; the shared
  // family code does not authorize this route — so an entry claiming another
  // author is refused, never recorded.
  if (entry.operator !== 'owner') {
    return json({ error: 'this route records owner orders only: entry.operator must be "owner"' }, 400, cors)
  }
  // Read–check–append–write, with one retry when a concurrent append moves the file
  // between our read and our write (the duplicate check runs again on the retry, so
  // a raced identical submission still appends at most once).
  for (let attempt = 0; attempt < 2; attempt++) {
    let live
    try {
      live = await readLiveSeatOrders(env)
    } catch (error) {
      return json({ error: error instanceof Error ? error.message : String(error) }, 502, cors)
    }
    if (!live) {
      return json({ error: `no seat-orders file exists on ${SEAT_ORDERS_BRANCH} for seat '${seat}'; the relay records orders only into an existing orders file and never creates world state` }, 409, cors)
    }
    if (live.file.seat !== seat) {
      return json({ error: `seat mismatch: the live orders file is for seat '${live.file.seat}', not '${seat}'` }, 400, cors)
    }
    if (findSeatOrderDuplicate(live.file, entry) >= 0) {
      return json({ status: 'duplicate', seat, tick: entry.tick, sha: live.sha }, 200, cors)
    }
    const text = `${JSON.stringify({ seat: live.file.seat, entries: [...live.file.entries, entry] }, null, 2)}\n`
    const res = await ghNexus(env, `/contents/${SEAT_ORDERS_FILE}`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: `seat-orders: owner entry for seat ${seat}, tick ${entry.tick === null ? 'standing' : entry.tick}`,
        content: b64EncodeUtf8(text),
        branch: SEAT_ORDERS_BRANCH,
        sha: live.sha,
      }),
    })
    if (res.ok) {
      const written = await res.json().catch(() => null)
      return json({ status: 'recorded', seat, tick: entry.tick, sha: written?.content?.sha || null }, 200, cors)
    }
    if ((res.status === 409 || res.status === 422) && attempt === 0) continue
    return json({ error: `GitHub ${res.status} writing the orders file` }, 502, cors)
  }
  return json({ error: 'the orders file kept changing under the write; try again' }, 502, cors)
}

/**
 * Status read: the entries currently recorded for the seat, the orders file's blob
 * sha, and the sha of the latest commit that touched it. This reports what the
 * relay has recorded — never what the engine has accepted or resolved; resolution
 * is visible in the world journal, which the viewer already renders.
 */
async function readSeatOrders(request, env, cors, url) {
  if (!env.GITHUB_TOKEN_NEXUS) return json({ error: 'relay not configured for seat orders' }, 503, cors)
  const seat = url.searchParams.get('seat') || ''
  if (!seat) return json({ error: 'seat query parameter is required' }, 400, cors)
  let live
  try {
    live = await readLiveSeatOrders(env)
  } catch (error) {
    return json({ error: error instanceof Error ? error.message : String(error) }, 502, cors)
  }
  if (!live || live.file.seat !== seat) {
    return json({ error: `no seat-orders file exists on ${SEAT_ORDERS_BRANCH} for seat '${seat}'` }, 404, cors)
  }
  let commit = null
  try {
    const res = await ghNexus(env, `/commits?path=${encodeURIComponent(SEAT_ORDERS_FILE)}&sha=${SEAT_ORDERS_BRANCH}&per_page=1`)
    if (res.ok) commit = (await res.json())?.[0]?.sha || null
  } catch { /* the recorded entries are the substance; a failed commit lookup reports null, never a guess */ }
  return json({ seat, entries: live.file.entries, sha: live.sha, commit }, 200, cors)
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url)
    // The family coding routes are handled before the GitHub-token gate (they never
    // touch GitHub) and outside the browser CORS *refusal*: a coding agent on a family
    // PC sends a bearer code and no Origin, while the ForgeClaw app calls from the
    // browser. Bearer auth is the boundary either way; a browser caller additionally
    // gets CORS headers only when its Origin is on the same allowlist every other
    // route uses — any other browser origin gets a response it cannot read.
    if (url.pathname === '/v1/family/models' || url.pathname === '/v1/family/chat/completions') {
      const codingCors = corsHeaders(request, env)
      try {
        return await familyCoding(request, env, ctx, url, codingCors)
      } catch (error) {
        return json({ error: `relay error: ${error instanceof Error ? error.message : String(error)}` }, 502, codingCors || undefined)
      }
    }
    // Server-to-server (a workflow sends no Origin): the signed GitHub OIDC token is the boundary, so this route is
    // answered before the browser-origin refusal, like the family coding routes above.
    if (request.method === 'GET' && url.pathname === '/v1/payload-key/actions') {
      try { return await actionsPayloadKey(request, env, undefined) } catch { return json({ error: 'payload key check failed' }, 502) }
    }
    const cors = corsHeaders(request, env)
    if (!cors) return json({ error: 'origin not allowed' }, 403)
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors })
    // Error reports and the owner exports work even before the model token is configured.
    if (!env.GITHUB_TOKEN && (url.pathname.startsWith('/v1/reason') || url.pathname.startsWith('/v1/research') || url.pathname.startsWith('/v1/family'))) return json({ error: 'relay is not configured' }, 503, cors)
    try {
      if (url.pathname.startsWith('/v1/family/')) {
        if (!env.FAMILY_CODE) return json({ error: 'family mode is not configured' }, 503, cors)
        if (!familyAuthorized(request, env)) return json({ error: 'family code required' }, 401, cors)
        if (url.pathname === '/v1/family/profile' && request.method === 'GET') return await getFamilyProfile(env, cors)
        return await familyProxy(request, env, cors, url)
      }
      if (url.pathname === '/seat-orders') {
        if (!env.OWNER_CODE) return json({ error: 'seat orders are not configured' }, 503, cors)
        if (!ownerAuthorized(request, env)) return json({ error: 'owner code required' }, 401, cors)
        if (request.method === 'POST') return await recordSeatOrder(request, env, cors)
        if (request.method === 'GET') return await readSeatOrders(request, env, cors, url)
        return json({ error: 'method not allowed' }, 405, cors)
      }
      if (request.method === 'POST' && url.pathname === '/v1/reason') return await startReasoning(request, env, cors)
      if (request.method === 'GET' && url.pathname === '/v1/owner/key') return await provisionOwnerKey(request, env, cors)
      if (request.method === 'POST' && url.pathname === '/v1/capture') return await captureEvent(request, env, cors)
      if (request.method === 'GET' && url.pathname === '/v1/capture/export') return await exportCapture(request, env, cors, url)
      if (url.pathname === '/v1/owner/reseal') return await resealStored(request, env, cors, url)
      if (request.method === 'GET' && url.pathname === '/v1/corpus/status') return await corpusStatus(request, env, cors)
      if (request.method === 'GET' && url.pathname === '/v1/payload-key') return await payloadKey(request, env, cors)
      if (request.method === 'PUT' && url.pathname === '/v1/owner/family-profile') return await putFamilyProfile(request, env, cors)
      if (request.method === 'POST' && url.pathname === '/v1/errors') return await receiveErrors(request, env, cors)
      if (request.method === 'GET' && url.pathname === '/v1/learning') return await exportRecords(request, env, cors, 'learn:')
      if (request.method === 'GET' && url.pathname === '/v1/errors') return await exportRecords(request, env, cors, 'err:')
      if (request.method === 'POST' && url.pathname === '/v1/research') return await startResearch(request, env, cors)
      if (request.method === 'POST' && url.pathname === '/v1/kalshi') return await forwardKalshi(request, env, cors)
      const m = /^\/v1\/reason\/([^/]+)$/.exec(url.pathname)
      if (request.method === 'GET' && m) return await readReasoning(m[1], env, cors)
      const r = /^\/v1\/research\/([^/]+)$/.exec(url.pathname)
      if (request.method === 'GET' && r) return await readResearch(r[1], env, cors)
      return json({ error: 'not found' }, 404, cors)
    } catch (error) {
      return json({ error: `relay error: ${error instanceof Error ? error.message : String(error)}` }, 502, cors)
    }
  },
}
