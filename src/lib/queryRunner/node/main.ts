// ForgeClaw — Copyright (c) 2026 DeviousDevv303 (Cristian). All Rights Reserved.
// Proprietary source-available license. Commercial use requires written permission. See LICENSE.
//
// Query Runner entry point (.github/workflows/query-runner.yml bundles this file with esbuild and runs it on Node).
// It opens the sealed request the app wrote, runs the headless loop with the app's own router and tools, and
// publishes every step and the final answer, sealed, to the query-runs branch. Nothing here prints the request,
// a tool result or a credential: the workflow log is public.

import { isQueryRunId, requestPath, stepPath, finalPath, type QueryRunFinal, type QueryRunRequest, type QueryRunStep } from '../protocol'
import { readRunFile, writeRunFile, type BranchStore } from '../branchStore'

const env = (name: string) => (process.env[name] || '').trim()

/** The browser APIs the app's modules read: one in-memory localStorage. */
function installStorage(seed: Record<string, string>): void {
  const data = new Map(Object.entries(seed))
  const storage = {
    get length() { return data.size },
    key: (i: number) => [...data.keys()][i] ?? null,
    getItem: (k: string) => (data.has(k) ? data.get(k)! : null),
    setItem: (k: string, v: string) => { data.set(k, String(v)) },
    removeItem: (k: string) => { data.delete(k) },
    clear: () => data.clear(),
  }
  Object.assign(globalThis, { localStorage: storage, sessionStorage: storage })
}

async function payloadKey(): Promise<string> {
  const fromSecret = env('FC_PAYLOAD_KEY')
  if (fromSecret) return fromSecret
  // Same path as .github/scripts/payload_seal.py: this job's OIDC token buys the key from the relay.
  const reqUrl = env('ACTIONS_ID_TOKEN_REQUEST_URL'); const reqToken = env('ACTIONS_ID_TOKEN_REQUEST_TOKEN')
  const relay = env('RELAY_URL').replace(/\/+$/, '')
  if (!reqUrl || !reqToken || !relay) throw new Error('no FC_PAYLOAD_KEY, and no OIDC token or RELAY_URL to fetch it with')
  const oidc = await fetch(`${reqUrl}${reqUrl.includes('?') ? '&' : '?'}audience=forgeclaw-relay`, { headers: { Authorization: `Bearer ${reqToken}` } })
  if (!oidc.ok) throw new Error(`OIDC token request failed: HTTP ${oidc.status}`)
  const token = (await oidc.json() as { value: string }).value
  const res = await fetch(`${relay}/v1/payload-key/actions`, { headers: { Authorization: `Bearer ${token}`, 'User-Agent': 'forgeclaw-query-runner' } })
  if (!res.ok) throw new Error(`relay refused the payload key: HTTP ${res.status}`)
  return (await res.json() as { key: string }).key
}

async function main(): Promise<void> {
  const runId = env('RUN_ID')
  if (!isQueryRunId(runId)) throw new Error('RUN_ID is not a query-run id')
  const [owner, repo] = env('GITHUB_REPOSITORY').split('/')
  const store: BranchStore = { token: env('GITHUB_TOKEN'), owner, repo }
  const keyB64 = await payloadKey()
  console.log(`::add-mask::${keyB64}`)
  const { importPayloadKey, openWithKey, sealWithKey } = await import('../../payloadSeal')
  const key = await importPayloadKey(keyB64)
  const seal = (value: unknown) => sealWithKey(JSON.stringify(value), key)

  const sealedRequest = await readRunFile(store, requestPath(runId))
  if (!sealedRequest) throw new Error(`no request file for ${runId}`)
  const request = JSON.parse(await openWithKey(sealedRequest, key)) as QueryRunRequest
  if (request.relayCredential) console.log(`::add-mask::${request.relayCredential}`)

  installStorage({
    gh_token: store.token,
    fc_gh_owner: request.owner || owner,
    fc_gh_repo: request.repo || repo,
    fc_payload_key_v1: keyB64,
    ...(request.relayCredential ? { fc_relay_owner_key: request.relayCredential } : {}),
  })
  // The app's modules are loaded only now, after the storage they read exists.
  const { sendViaRouter } = await import('../../ai/providerRouter')
  const { executeTool, loadToolContext, FORGE_TOOLS } = await import('../../forgeTools')
  const { runHeadlessLoop } = await import('../headlessLoop')
  const { runHeadlessCommand } = await import('../commands')
  const { FORGECLAW_AGENT_ID, applyAttributionContract } = await import('../../githubAttribution')
  const { rememberAttachedImage } = await import('../../imageInput')
  const { takeGeneratedImage } = await import('../../imageArtifact')
  // analyze_image with image_url "attached" reads the turn's picture from here, as it does in the page.
  rememberAttachedImage(request.imageUrl)

  const budgetMinutes = Number(env('RUN_BUDGET_MINUTES')) || 80
  const deadlineMs = Date.now() + budgetMinutes * 60_000
  let published = 0
  const onStep = async (step: QueryRunStep) => {
    await writeRunFile(store, stepPath(runId, step.n), await seal(step), `query-run ${runId} step ${step.n}`)
    published = step.n
    console.log(`step ${step.n}: ${step.kind}${step.tool ? ` ${step.tool}` : ''}${step.ok === false ? ' (failed)' : ''}`)
  }
  const { runSubAgent } = await import('../../managedAgent')
  const allTools = applyAttributionContract(FORGE_TOOLS)
  type Ctx = Parameters<typeof executeTool>[1]
  const ctx: Ctx = {
    ...loadToolContext(),
    agentId: FORGECLAW_AGENT_ID,
    runId,
    providerId: request.provider,
    actingProvider: request.provider,
    guardianPosture: request.guardianPosture ?? 'autonomous',
    // Nobody is at the page to co-sign: a tool that needs it is refused, and the step log says so.
    requestGuardianApproval: async () => false,
    sculptUnlocked: !!request.sculptUnlocked,
    // GitHub calls go straight to GitHub with this job's own token (it may dispatch workflows). The relay credential stays
    // in storage for the coding model only: with it in the tool context, every Actions call was rerouted to the relay's
    // family proxy, which refuses a caller with no browser Origin ("origin not allowed", owner report 2026-12-13: the
    // image and the Nexus/Qwen dispatches of every background run that carried the owner relay key).
    familyCode: undefined,
    ownerRelayKey: undefined,
    familyRelayUrl: undefined,
  }
  // spawn_agent: a sub-agent on the same provider and key, with the same context (the page's spawnAgent).
  ctx.spawnAgent = (systemPrompt: string, task: string, tools?: string[]) =>
    runSubAgent(systemPrompt, task, tools, request.provider as Parameters<typeof runSubAgent>[3], request.model, '', allTools, { ...ctx })
  let final: QueryRunFinal
  try {
    final = request.command
      ? await runHeadlessCommand(request, {
          execute: (call, toolCtx) => executeTool(call, toolCtx),
          toolCtx: ctx,
          allTools,
          onStep,
        })
      : await runHeadlessLoop(request, {
          takeGeneratedImage,
      send: (r, apiKey, provider) => sendViaRouter(r, apiKey, provider as Parameters<typeof sendViaRouter>[2]),
      execute: call => executeTool(call, ctx),
      onStep,
      deadlineMs,
      requiresRepositoryEvidence: !!request.repositoryTask,
    })
  } catch (error) {
    const now = new Date().toISOString()
    final = { status: 'error', text: '', provider: request.provider, model: request.model, notice: `The runner failed: ${error instanceof Error ? error.message : String(error)}`, steps: published, toolResults: [], startedAt: request.createdAt, endedAt: now }
  }
  await writeRunFile(store, finalPath(runId), await seal(final), `query-run ${runId} final`)
  console.log(`final: ${final.status} after ${final.steps} steps`)
}

main().then(() => process.exit(0)).catch(error => {
  console.error(`::error::query runner failed: ${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
})
