// ForgeClaw — Copyright (c) 2026 DeviousDevv303 (Cristian). All Rights Reserved.
// Proprietary source-available license. Commercial use requires written permission. See LICENSE.
//
// End-to-end bridge for the repository-owned image generation workflow.
// generate_image dispatches .github/workflows/generate-image.yml, then this
// module correlates the exact workflow run via invocation_id, waits for
// completion, downloads the generated-image artifact ZIP, extracts the PNG
// with jszip, and converts it to a browser-displayable data URL.
//
// The data URL never enters model context: it travels through a module-level
// registry keyed by invocation_id, and the App.tsx direct-image fast path
// attaches it to Message.imageUrl for the existing <img> renderer.

import { hasQueuedUntitledRun, QUEUED_WAIT_MAX_MS, stillQueuedError } from './queuedRun'
import JSZip from 'jszip'
import type { ToolContext } from './forgeTools'
import { isCorrelatedShellRun, type ShellWorkflowRun } from './shellCorrelation'
import { describeGithubHttpFailure, githubStage, toolFetch } from './githubFetch'

export interface ImageWorkflowRun {
  id: number
  name: string
  display_title: string
  event: string
  status: string
  conclusion: string | null
  created_at: string
  head_branch: string
  html_url: string
  run_number: number
}

export interface ArtifactInfo {
  id: number
  name: string
  size_in_bytes: number
  archive_download_url: string
  expired: boolean
}

export const IMAGE_WORKFLOW_ID = 'generate-image.yml'
export const IMAGE_ARTIFACT_PREFIX = 'generated-image-'
export const IMAGE_MIRROR_BRANCH = 'generated-images'
// The workflow job is killed at 45 minutes; wait slightly longer so a run alive in minute 40-45 is not
// reported as timed out while it is still generating.
export const IMAGE_MAX_WAIT_MS = 46 * 60 * 1000
// Matches shell/Qwen run discovery (120s). 30s was 4x shorter than the other paths for no reason.
const IMAGE_DISCOVERY_TIMEOUT_MS = 120_000

const discoveryDelays = [100, 250, 500, 1000, 2000] as const
const statusDelays = [1000, 2000, 3000, 5000, 8000] as const
// The dispatched run is the newest one. 100 rows is ~1.6 MB per poll; 20 is enough
// and far kinder to phone links (same fix as qwenArtifact.ts #131).
export const IMAGE_DISCOVERY_PAGE_SIZE = 20
const IMAGE_MIRROR_TIMEOUT_MS = 20_000
const IMAGE_ARTIFACT_LIST_TIMEOUT_MS = 30_000
const IMAGE_ARTIFACT_DOWNLOAD_TIMEOUT_MS = 60_000
// Statuses that will not change by asking again: bad credential, missing permission, wrong repo/workflow.
// Matches the describeGithubHttpFailure() text both stages throw.
const PERSISTENT_DISCOVERY_STATUS = /GitHub HTTP (?:401|403|404)\b/
// Bounds every GitHub read. Raw fetch has no timeout, so one dead connection used to hang the tool forever.
const IMAGE_GITHUB_READ_TIMEOUT_MS = 30_000
const DISCOVERY_STAGE = 'image-run-discovery GET /actions/workflows/generate-image.yml/runs'
const STATUS_STAGE = 'image-run-poll GET /actions/runs/{run_id}'

export interface GeneratedImagePng {
  dataUrl: string
  width: number
  height: number
  bytes: number
}

function ghHeaders(ctx: ToolContext): Record<string, string> {
  return {
    Authorization: `token ${ctx.ghToken}`,
    Accept: 'application/vnd.github.v3+json',
  }
}

// Set by findCorrelatedImageRun: a queued run from this dispatch window has no run-name yet (see queuedRun.ts).
let lastDiscoveryQueuedPending = false

async function findCorrelatedImageRun(
  ctx: ToolContext,
  owner: string,
  repo: string,
  invocationId: string,
  dispatchedAt: number,
): Promise<ImageWorkflowRun | undefined> {
  const runsRes = await githubStage(DISCOVERY_STAGE, () => toolFetch(
    { ...ctx, timeoutMs: IMAGE_GITHUB_READ_TIMEOUT_MS },
    `https://api.github.com/repos/${owner}/${repo}/actions/workflows/${IMAGE_WORKFLOW_ID}/runs?event=workflow_dispatch&per_page=${IMAGE_DISCOVERY_PAGE_SIZE}`,
    { headers: ghHeaders(ctx), cache: 'no-store' },
  ))
  if (!runsRes.ok) throw new Error(describeGithubHttpFailure(DISCOVERY_STAGE, runsRes.status, runsRes.statusText))
  const runsData = await githubStage(`${DISCOVERY_STAGE} response JSON`, () => runsRes.json()) as { workflow_runs?: Array<Partial<ShellWorkflowRun>> }
  const runs = runsData.workflow_runs || []
  lastDiscoveryQueuedPending = hasQueuedUntitledRun(runs, dispatchedAt)
  const match = runs.find(run => isCorrelatedShellRun(run, invocationId, dispatchedAt))
  return match as ImageWorkflowRun | undefined
}

export async function waitForImageRun(
  ctx: ToolContext,
  owner: string,
  repo: string,
  invocationId: string,
  dispatchedAt: number,
): Promise<ImageWorkflowRun> {
  let discoveryDeadline = Date.now() + IMAGE_DISCOVERY_TIMEOUT_MS
  const queuedPatienceUntil = Date.now() + QUEUED_WAIT_MAX_MS
  lastDiscoveryQueuedPending = false
  let run: ImageWorkflowRun | undefined
  let attempt = 0
  let lastReadError: string | undefined

  // The deadline is checked after each read (below), never before: the last sleep ends at the deadline, and a
  // check here would skip the final look. A run first listed then was reported "not found".
  while (!run) {
    if (ctx.signal?.aborted) throw new DOMException('Run aborted', 'AbortError')
    // The dispatch already succeeded, so one slow or failed list read must not abandon a run that is
    // executing on GitHub. Keep polling until the deadline; only persistent HTTP statuses stop early.
    try {
      run = await findCorrelatedImageRun(ctx, owner, repo, invocationId, dispatchedAt)
      lastReadError = undefined
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') throw error
      const message = error instanceof Error ? error.message : String(error)
      if (PERSISTENT_DISCOVERY_STATUS.test(message)) throw error
      lastReadError = message
      console.warn(`[image-discovery] read failed for ${invocationId}, retrying: ${message}`)
    }
    if (run) break

    const remaining = discoveryDeadline - Date.now()
    if (remaining <= 0) {
      // Queued with no runner yet: keep waiting instead of reporting a lost run.
      if (lastDiscoveryQueuedPending && Date.now() < queuedPatienceUntil) { discoveryDeadline = Math.min(Date.now() + 60_000, queuedPatienceUntil); continue }
      break
    }

    const delay = Math.min(
      discoveryDelays[Math.min(attempt, discoveryDelays.length - 1)],
      remaining,
    )
    attempt += 1
    await new Promise<void>(resolve => setTimeout(resolve, delay))
  }

  if (!run && lastDiscoveryQueuedPending) throw stillQueuedError('image-run-discovery', invocationId)

  if (!run && lastReadError) {
    throw new Error(`Image generation dispatched, but GitHub could not be read to find run "${invocationId}" within ${IMAGE_DISCOVERY_TIMEOUT_MS / 1000}s. Last read error: ${lastReadError}`)
  }
  if (!run) {
    throw new Error(`Image generation dispatched but correlated run "${invocationId}" was not found within ${IMAGE_DISCOVERY_TIMEOUT_MS / 1000}s.`)
  }

  const startTime = Date.now()
  let finalRun = run
  let statusAttempt = 0

  while (Date.now() - startTime < IMAGE_MAX_WAIT_MS) {
    if (ctx.signal?.aborted) throw new DOMException('Run aborted', 'AbortError')

    // A single failed status read must not kill a 46-minute image job; a refused credential must.
    try {
      const statusRes = await githubStage(STATUS_STAGE, () => toolFetch(
        { ...ctx, timeoutMs: IMAGE_GITHUB_READ_TIMEOUT_MS },
        `https://api.github.com/repos/${owner}/${repo}/actions/runs/${run.id}`,
        { headers: ghHeaders(ctx), cache: 'no-store' },
      ))
      if (!statusRes.ok) throw new Error(describeGithubHttpFailure(STATUS_STAGE, statusRes.status, statusRes.statusText))
      finalRun = await githubStage(`${STATUS_STAGE} response JSON`, () => statusRes.json()) as ImageWorkflowRun
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') throw error
      const message = error instanceof Error ? error.message : String(error)
      if (PERSISTENT_DISCOVERY_STATUS.test(message)) throw error
      console.warn(`[image-status] read failed for run ${run.id}, retrying: ${message}`)
    }

    if (finalRun.status === 'completed') break

    const remaining = IMAGE_MAX_WAIT_MS - (Date.now() - startTime)
    if (remaining <= 0) break

    const delay = Math.min(
      statusDelays[Math.min(statusAttempt, statusDelays.length - 1)],
      remaining,
    )
    statusAttempt += 1
    await new Promise<void>(resolve => setTimeout(resolve, delay))
  }

  if (finalRun.status !== 'completed') {
    throw new Error(
      `Image generation timed out after ${Math.round(IMAGE_MAX_WAIT_MS / 60000)}m. Run #${finalRun.run_number} last status: ${finalRun.status}.`,
    )
  }

  if (finalRun.conclusion !== 'success') {
    throw new Error(
      `Image generation run #${finalRun.run_number} concluded as "${finalRun.conclusion}". Run: ${finalRun.html_url}`,
    )
  }

  return finalRun
}

async function imageStage<T>(label: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn()
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    throw new Error(`[${label}] ${message}`)
  }
}

function imageMirrorUrl(owner: string, repo: string, invocationId: string): string {
  return `https://raw.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${IMAGE_MIRROR_BRANCH}/generated-images/${encodeURIComponent(invocationId)}.png`
}

/**
 * Read the deterministic raw-GitHub mirror without needing Actions run metadata.
 * The runner publishes the PNG under its invocation ID before artifact upload,
 * and raw.githubusercontent.com is readable from the Pages app when api.github.com
 * run discovery is temporarily blocked by browser CORS/network conditions.
 */
export async function downloadMirroredImagePng(
  ctx: ToolContext,
  owner: string,
  repo: string,
  invocationId: string,
): Promise<GeneratedImagePng | undefined> {
  const mirrorRes = await toolFetch({ ...ctx, timeoutMs: IMAGE_MIRROR_TIMEOUT_MS }, imageMirrorUrl(owner, repo, invocationId), {
    cache: 'no-store',
  })
  if (mirrorRes.status === 404) return undefined
  if (!mirrorRes.ok) throw new Error(`Image mirror fetch failed: HTTP ${mirrorRes.status} ${mirrorRes.statusText}`.trim())
  const pngBlob = await imageStage('image-mirror-bytes', () => mirrorRes.blob())
  const dimensions = await pngDimensions(pngBlob)
  return {
    dataUrl: await blobToDataUrl(pngBlob),
    width: dimensions.width,
    height: dimensions.height,
    bytes: pngBlob.size,
  }
}

/**
 * When Actions run discovery is unreadable after a successful dispatch, recover
 * via the invocation-specific mirror instead of turning a completed image into
 * a user-visible failure. The caller bounds this by the workflow's remaining
 * runtime and only uses it for network/CORS discovery errors, never auth errors.
 */
export async function waitForMirroredImagePng(
  ctx: ToolContext,
  owner: string,
  repo: string,
  invocationId: string,
  timeoutMs = IMAGE_MAX_WAIT_MS,
): Promise<GeneratedImagePng> {
  const deadline = Date.now() + timeoutMs
  let attempt = 0
  let lastReadError: string | undefined
  while (true) {
    if (ctx.signal?.aborted) throw new DOMException('Run aborted', 'AbortError')
    try {
      const image = await downloadMirroredImagePng(ctx, owner, repo, invocationId)
      if (image) return image
      lastReadError = undefined
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') throw error
      lastReadError = error instanceof Error ? error.message : String(error)
      console.warn(`[image-mirror] read failed for ${invocationId}, retrying: ${lastReadError}`)
    }

    const remaining = deadline - Date.now()
    if (remaining <= 0) break
    const delay = Math.min(statusDelays[Math.min(attempt, statusDelays.length - 1)], remaining)
    attempt += 1
    await new Promise<void>(resolve => setTimeout(resolve, delay))
  }

  if (lastReadError) {
    throw new Error(`Image output mirror could not be read within ${Math.ceil(timeoutMs / 60000)}m after Actions run discovery failed: ${lastReadError}`)
  }
  throw new Error(`Image was dispatched but its output mirror did not appear within ${Math.ceil(timeoutMs / 60000)}m.`)
}

async function blobToDataUrl(pngBlob: Blob): Promise<string> {
  const pngBuffer = await imageStage('image-bytes', () => pngBlob.arrayBuffer())
  const bytes = new Uint8Array(pngBuffer)
  let binary = ''
  const chunkSize = 0x8000
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize))
  }
  return imageStage('image-base64', async () => `data:image/png;base64,${btoa(binary)}`)
}

/**
 * The PNG's tEXt fields (keyword -> text), read from a data: URL. generate_image.py writes
 * `forgeclaw:model` (the model that actually drew the pixels), `forgeclaw:requested-model` and,
 * on a slow-runner fallback, `forgeclaw:fallback-reason` — so the chat labels the true generator
 * whether the image came from the mirror or the artifact. Malformed input yields {} (never throws).
 */
export function pngTextFields(dataUrl: string): Record<string, string> {
  const fields: Record<string, string> = {}
  try {
    const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1)
    const raw = atob(base64)
    const byte = (i: number) => raw.charCodeAt(i) & 0xff
    const u32 = (i: number) => ((byte(i) << 24) | (byte(i + 1) << 16) | (byte(i + 2) << 8) | byte(i + 3)) >>> 0
    let at = 8 // after the PNG signature
    while (at + 12 <= raw.length) {
      const length = u32(at)
      const type = raw.slice(at + 4, at + 8)
      if (type === 'IDAT' || type === 'IEND' || at + 12 + length > raw.length) break
      if (type === 'tEXt') {
        const data = raw.slice(at + 8, at + 8 + length)
        const nul = data.indexOf('\0')
        if (nul > 0) fields[data.slice(0, nul)] = data.slice(nul + 1)
      }
      at += 12 + length
    }
  } catch {
    return {}
  }
  return fields
}

async function pngDimensions(pngBlob: Blob): Promise<{ width: number; height: number }> {
  const header = new Uint8Array(await pngBlob.slice(16, 24).arrayBuffer())
  if (header.length !== 8) return { width: 0, height: 0 }
  const view = new DataView(header.buffer)
  return { width: view.getUint32(0), height: view.getUint32(4) }
}

export async function downloadImagePng(
  ctx: ToolContext,
  owner: string,
  repo: string,
  runId: number,
  invocationId: string,
): Promise<GeneratedImagePng> {
  // GitHub's artifact endpoint returns a 303 redirect to Azure Blob Storage.
  // The redirected response is not CORS-readable from GitHub Pages. New runs
  // publish the same PNG to raw.githubusercontent.com, which is browser-safe.
  try {
    const mirrored = await downloadMirroredImagePng(ctx, owner, repo, invocationId)
    if (mirrored) return mirrored
  } catch {
    // Older runs do not have a mirror; use the artifact bridge below.
  }

  const artifactsRes = await githubStage('image-artifact-list GET /actions/runs/{run_id}/artifacts', () => toolFetch(
    { ...ctx, timeoutMs: IMAGE_ARTIFACT_LIST_TIMEOUT_MS },
    `https://api.github.com/repos/${owner}/${repo}/actions/runs/${runId}/artifacts?per_page=100`,
    { headers: ghHeaders(ctx), cache: 'no-store' },
  ))

  if (!artifactsRes.ok) {
    throw new Error(describeGithubHttpFailure('image-artifact-list GET /actions/runs/{run_id}/artifacts', artifactsRes.status, artifactsRes.statusText))
  }

  const artifactsData = await artifactsRes.json() as { artifacts?: ArtifactInfo[] }

  const artifact = (artifactsData.artifacts || []).find(
    a => a.name === `${IMAGE_ARTIFACT_PREFIX}${invocationId}` && !a.expired,
  )

  if (!artifact) {
    throw new Error(
      `Artifact "${IMAGE_ARTIFACT_PREFIX}${invocationId}" was not found on run ${runId}.`,
    )
  }

  const zipRes = await githubStage('image-artifact-download', () => toolFetch(
    { ...ctx, timeoutMs: IMAGE_ARTIFACT_DOWNLOAD_TIMEOUT_MS },
    artifact.archive_download_url,
    { headers: ghHeaders(ctx), redirect: 'follow' },
  ))

  if (!zipRes.ok) {
    throw new Error(
      `Artifact download failed: ${zipRes.status}. If the browser blocked the cross-origin redirect to Azure blob storage, the ForgeClaw runtime proxy is required.`,
    )
  }

  const zipBytes = await imageStage("artifact-download-bytes", () => zipRes.arrayBuffer())
  const zip = await imageStage("artifact-unzip", () => JSZip.loadAsync(zipBytes))

  const pngEntry = Object.values(zip.files).find(
    entry =>
      !entry.dir &&
      /^generated_\d+x\d+\.png$/i.test(entry.name.split('/').pop() ?? ''),
  )

  if (!pngEntry) {
    throw new Error(
      `Artifact "${artifact.name}" did not contain a generated_*.png file.`,
    )
  }

  const pngBlob = await imageStage("artifact-png-extract", () => pngEntry.async('blob'))
  const sizeMatch = pngEntry.name.match(/generated_(\d+)x(\d+)\.png/i)
  const width = sizeMatch ? Number(sizeMatch[1]) : 0
  const height = sizeMatch ? Number(sizeMatch[2]) : 0

  const dataUrl = await blobToDataUrl(pngBlob)

  return {
    dataUrl,
    width,
    height,
    bytes: pngBlob.size,
  }
}

const generatedImages = new Map<string, string>()

export function registerGeneratedImage(
  invocationId: string,
  dataUrl: string,
): void {
  generatedImages.set(invocationId, dataUrl)
}

export function takeGeneratedImage(
  invocationId: string,
): string | undefined {
  const dataUrl = generatedImages.get(invocationId)

  if (dataUrl !== undefined) {
    generatedImages.delete(invocationId)
  }

  return dataUrl
}
