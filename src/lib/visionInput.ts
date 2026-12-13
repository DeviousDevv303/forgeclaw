// ForgeClaw — Copyright (c) 2026 DeviousDevv303 (Cristian). All Rights Reserved.
// Proprietary source-available license. Commercial use requires written permission. See LICENSE.
// ─── Picture analysis on GitHub Actions (Qwen provider) ──────────────────
// The Qwen provider has no vision of its own. An attached picture is sent downscaled and sealed in the
// dispatch (never committed: the repository is public), image-analyze.yml runs Qwen2-VL-2B on it, and the
// sealed answer is read back from the vision-results branch (owner) or the run artifact via the relay (family).

import type { GithubRequest } from './githubPublish'
import { parseImageDataUrl } from './imageInput'
import JSZip from 'jszip'
import { isSealed, openPayload, sealPayload } from './payloadSeal'
import { dispatchAndWait, newInvocationId } from './workflowRun'

export const IMAGE_ANALYZE_WORKFLOW = 'image-analyze.yml'
export const VISION_INPUT_BRANCH = 'vision-inputs'
export const VISION_RESULT_BRANCH = 'vision-results'
/** Torch install + model load + generation on the free CPU runner; a cold run measured about 2 minutes. */
export const VISION_MAX_WAIT_MS = 20 * 60 * 1000
export const VISION_MODEL_LABEL = 'Qwen2-VL-2B (GitHub Actions, CPU)'

const EXTENSIONS: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' }

async function githubJson<T>(request: GithubRequest, url: string, token: string, step: string, init: RequestInit = {}): Promise<T> {
  const res = await request(url, { ...init, headers: { Authorization: `token ${token}`, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json' } })
  if (!res.ok) {
    const body = await res.json().catch(() => ({})) as { message?: string }
    throw new Error(`${step} failed: GitHub ${res.status}${body.message ? ` ${body.message}` : ''}`)
  }
  return await res.json() as T
}

/** Commit the picture to vision-inputs/<invocationId>.<ext>; returns that path. Creates the branch (orphan) on first use. */
export async function uploadVisionInput(request: GithubRequest, input: { owner: string; repo: string; token: string; invocationId: string; dataUrl: string }): Promise<string> {
  const image = parseImageDataUrl(input.dataUrl)
  if (!image) throw new Error('the attached file is not a JPEG, PNG, WebP or GIF picture')
  const base = `https://api.github.com/repos/${input.owner}/${input.repo}`
  const path = `${VISION_INPUT_BRANCH}/${input.invocationId}.${EXTENSIONS[image.mediaType]}`
  const blob = await githubJson<{ sha: string }>(request, `${base}/git/blobs`, input.token, 'uploading the picture', { method: 'POST', body: JSON.stringify({ content: image.data, encoding: 'base64' }) })
  for (let attempt = 0; attempt < 3; attempt++) {
    const refRes = await request(`${base}/git/ref/heads/${VISION_INPUT_BRANCH}`, { headers: { Authorization: `token ${input.token}`, Accept: 'application/vnd.github+json' }, cache: 'no-store' })
    if (!refRes.ok && refRes.status !== 404) throw new Error(`reading the ${VISION_INPUT_BRANCH} branch failed: GitHub ${refRes.status}`)
    const parent = refRes.ok ? (await refRes.json() as { object: { sha: string } }).object.sha : undefined
    const baseTree = parent ? (await githubJson<{ tree: { sha: string } }>(request, `${base}/git/commits/${parent}`, input.token, 'reading the branch tip')).tree.sha : undefined
    const tree = await githubJson<{ sha: string }>(request, `${base}/git/trees`, input.token, 'building the commit', { method: 'POST', body: JSON.stringify({ ...(baseTree ? { base_tree: baseTree } : {}), tree: [{ path, mode: '100644', type: 'blob', sha: blob.sha }] }) })
    const commit = await githubJson<{ sha: string }>(request, `${base}/git/commits`, input.token, 'committing the picture', { method: 'POST', body: JSON.stringify({ message: `vision: picture for ${input.invocationId}`, tree: tree.sha, parents: parent ? [parent] : [] }) })
    const update = parent
      ? await request(`${base}/git/refs/heads/${VISION_INPUT_BRANCH}`, { method: 'PATCH', headers: { Authorization: `token ${input.token}`, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json' }, body: JSON.stringify({ sha: commit.sha, force: false }) })
      : await request(`${base}/git/refs`, { method: 'POST', headers: { Authorization: `token ${input.token}`, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json' }, body: JSON.stringify({ ref: `refs/heads/${VISION_INPUT_BRANCH}`, sha: commit.sha }) })
    if (update.ok) return path
    // 422: another upload moved the branch (or created it) first; rebuild on the new tip.
    if (update.status !== 422) throw new Error(`updating the ${VISION_INPUT_BRANCH} branch failed: GitHub ${update.status} (the token needs Contents: write)`)
  }
  throw new Error(`the ${VISION_INPUT_BRANCH} branch kept moving; try again`)
}

export interface ImageAnalysisInput {
  owner: string
  repo: string
  token: string
  prompt: string
  /** A picture attached in the app (data URL), or a public https URL. */
  image: string
  signal?: AbortSignal
  sleep?: (ms: number) => Promise<void>
  now?: () => number
  /** Shrinks an attached picture to inline base64 JPEG (defaults to the browser canvas). */
  shrink?: (dataUrl: string, maxChars: number) => Promise<string>
  /** Seal / open with the payload key (defaults to payloadSeal.ts). */
  seal?: (text: string) => Promise<string>
  open?: (text: string) => Promise<string>
}

/** Inline picture budget: workflow_dispatch inputs share a 65,535-character limit. */
export const VISION_INLINE_MAX_CHARS = 32_000  // sealed, it grows ~4/3: well under the workflow's 62,000 check

/**
 * Downscale a picture in the browser to a JPEG whose base64 fits maxChars (family devices send it inline,
 * because they cannot write to the repository). Steps the size and quality down until it fits.
 */
export async function shrinkImageForInline(dataUrl: string, maxChars: number): Promise<string> {
  // A JPEG that already fits is sent as it is: no canvas needed. The app shrinks a picture this way before it hands a turn
  // to the background Query Runner (Node has no canvas), so the runner always takes this path (owner report 2026-12-13:
  // every background picture question failed in a second with "The picture could not be analyzed").
  const parsed = parseImageDataUrl(dataUrl)
  if (parsed && parsed.mediaType === 'image/jpeg' && parsed.data.length <= maxChars) return parsed.data
  if (typeof createImageBitmap !== 'function' || typeof document === 'undefined') {
    throw new Error('the picture is too large to send and cannot be resized here (no canvas); attach it again from the app')
  }
  const blob = await (await fetch(dataUrl)).blob()
  const bitmap = await createImageBitmap(blob)
  try {
    for (const side of [512, 448, 384, 320, 256]) {
      const scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height))
      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.round(bitmap.width * scale))
      canvas.height = Math.max(1, Math.round(bitmap.height * scale))
      const g = canvas.getContext('2d')
      if (!g) throw new Error('this browser cannot resize the picture')
      g.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
      for (const quality of [0.8, 0.65, 0.5]) {
        const b64 = canvas.toDataURL('image/jpeg', quality).split(',')[1] || ''
        if (b64 && b64.length <= maxChars) return b64
      }
    }
  } finally { bitmap.close?.() }
  throw new Error('the picture could not be made small enough to send')
}

let defaultShrinker: (dataUrl: string, maxChars: number) => Promise<string> = shrinkImageForInline
/** Tests only: replace the browser-canvas shrinker. */
export function __setImageShrinkerForTests(fn: ((dataUrl: string, maxChars: number) => Promise<string>) | undefined): void {
  defaultShrinker = fn ?? shrinkImageForInline
}

/** Read result.txt / result_meta.txt from the run's image-analysis artifact (Actions routes the family relay proxies). */
async function readAnalysisArtifact(request: GithubRequest, input: { owner: string; repo: string; token: string }, runId: number, invocationId: string): Promise<{ answer: string; meta: string }> {
  const base = `https://api.github.com/repos/${input.owner}/${input.repo}/actions`
  const headers = { Authorization: `token ${input.token}`, Accept: 'application/vnd.github+json' }
  const list = await request(`${base}/runs/${runId}/artifacts?per_page=20`, { headers, cache: 'no-store' })
  if (!list.ok) throw new Error(`reading the analysis artifacts failed: GitHub ${list.status}`)
  const artifact = ((await list.json()) as { artifacts?: { id: number; name: string; expired?: boolean }[] }).artifacts?.find(a => a.name === `image-analysis-${invocationId}` && !a.expired)
  if (!artifact) return { answer: '', meta: '' }
  const zipRes = await request(`${base}/artifacts/${artifact.id}/zip`, { headers })
  if (!zipRes.ok) throw new Error(`downloading the analysis failed: GitHub ${zipRes.status}`)
  const zip = await JSZip.loadAsync(await zipRes.arrayBuffer())
  return {
    answer: ((await zip.file('result.txt')?.async('string')) ?? '').trim(),
    meta: (await zip.file('result_meta.txt')?.async('string')) ?? '',
  }
}

export async function runImageAnalysis(request: GithubRequest, input: ImageAnalysisInput): Promise<{ answer: string; model: string; runUrl: string; invocationId: string }> {
  const prompt = input.prompt.trim().slice(0, 2000) || 'Describe this image in detail.'
  const invocationId = newInvocationId('vision')
  const attached = parseImageDataUrl(input.image) !== null
  if (!attached && !/^https:\/\/\S+$/i.test(input.image)) throw new Error('analyze_image needs an attached picture or a public https image URL')
  // Privacy (2026-12-10): this repository is public. An attached picture is never committed (the old
  // vision-inputs upload left it in git history); it goes downscaled and SEALED in the dispatch, and the
  // answer comes back sealed. A picture that cannot be sealed is not sent at all.
  const seal = input.seal ?? sealPayload
  const open = input.open ?? openPayload
  let imageB64 = ''
  if (attached) {
    const sealed = await seal(await (input.shrink ?? defaultShrinker)(input.image, VISION_INLINE_MAX_CHARS))
    if (!isSealed(sealed)) throw new Error('the picture was not sent: this device could not get the encryption key from the relay, and pictures are never sent unencrypted to the public repository. Try again in a moment.')
    imageB64 = sealed
  }
  const run = await dispatchAndWait(request, {
    owner: input.owner, repo: input.repo, token: input.token, workflow: IMAGE_ANALYZE_WORKFLOW,
    inputs: { image_url: attached ? '' : input.image, image_ref: '', image_b64: imageB64, prompt, invocation_id: invocationId },
    invocationId, maxWaitMs: VISION_MAX_WAIT_MS, signal: input.signal, sleep: input.sleep, now: input.now,
  })
  // A family device has no token and the relay's family tier proxies Actions routes only: it reads the
  // artifact. The owner's browser cannot read artifact zips (no CORS): it reads the vision-results branch.
  if (!input.token.trim()) {
    const { answer: sealedAnswer, meta } = await readAnalysisArtifact(request, input, run.id, invocationId)
    const answer = sealedAnswer ? (await open(sealedAnswer)).trim() : ''
    if (run.conclusion !== 'success' || !answer || /^ANALYSIS FAILED/.test(answer)) throw new Error(`image analysis run #${run.run_number} failed (${run.conclusion}). Logs: ${run.html_url}`)
    const model = /^model=(.+)$/m.exec(meta)?.[1] || 'Qwen/Qwen2-VL-2B-Instruct'
    return { answer, model, runUrl: run.html_url, invocationId }
  }
  const read = async (file: string) => request(`https://api.github.com/repos/${input.owner}/${input.repo}/contents/${VISION_RESULT_BRANCH}/${file}?ref=${VISION_RESULT_BRANCH}`, {
    headers: { Authorization: `token ${input.token}`, Accept: 'application/vnd.github.raw+json' }, cache: 'no-store',
  })
  const res = await read(`${invocationId}.txt`)
  if (!res.ok) throw new Error(`image analysis run #${run.run_number} concluded "${run.conclusion}" and its answer could not be read (GitHub ${res.status}). Logs: ${run.html_url}`)
  const answer = (await open((await res.text()).trim())).trim()
  if (run.conclusion !== 'success' || !answer || /^ANALYSIS FAILED/.test(answer)) throw new Error(`image analysis run #${run.run_number} failed (${run.conclusion}). Logs: ${run.html_url}`)
  const meta = await read(`${invocationId}.meta.txt`).then(r => r.ok ? r.text() : '').catch(() => '')
  const model = /^model=(.+)$/m.exec(meta)?.[1] || 'Qwen/Qwen2-VL-2B-Instruct'
  return { answer, model, runUrl: run.html_url, invocationId }
}

/** Tool result for analyze_image. The answer comes from the vision model, not from the chat model. */
export function formatImageAnalysis(result: { answer: string; model: string; runUrl: string }): string {
  return `✓ Image analysis by ${result.model} · run ${result.runUrl}\n${result.answer}`
}
