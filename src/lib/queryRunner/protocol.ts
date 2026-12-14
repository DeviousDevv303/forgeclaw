// ForgeClaw — Copyright (c) 2026 DeviousDevv303 (Cristian). All Rights Reserved.
// Proprietary source-available license. Commercial use requires written permission. See LICENSE.
//
// Query Runner (owner order 2026-12-13: "when I start a query I can leave the app and it keeps working").
//
// A query that runs in the background is executed by .github/workflows/query-runner.yml instead of this page:
//   1. the app writes the turn (system prompt, conversation, offered tools, provider) SEALED to the query-runs
//      branch as runs/<id>/request.txt, then dispatches the workflow with the run id only;
//   2. the workflow runs the same agent loop (headlessLoop.ts: providerRouter + executeTool + the send loop's
//      guards) and appends one sealed file per step, runs/<id>/step-NNNN.txt, then runs/<id>/final.txt;
//   3. the app — this page, or the same page opened again later — reads those files and renders them.
// Files are append-only so no cache can serve a stale copy, and every file is sealed (payloadSeal.ts): the
// repository and its branches are public.

import type { AIMessage, AIToolDef } from '../ai/types'

export const QUERY_RUNNER_WORKFLOW = 'query-runner.yml'
export const QUERY_RUNS_BRANCH = 'query-runs'
export const QUERY_RUNNER_PROTOCOL = 1

/** Providers whose whole loop runs without a key held only in the browser (Qwen and Nexus run on Actions; the coder on the relay). */
export const BACKGROUND_PROVIDERS: ReadonlySet<string> = new Set(['qwen', 'corpus', 'nexus-intelligence'])

/** Kinds of typed command the runner executes with the app's own engines (commands.ts), instead of the chat loop. */
export type QueryRunCommand = 'qwen' | 'swarm' | 'osint' | 'simulation' | 'sculpt' | 'tool' | 'shell'

export interface QueryRunRequest {
  v: typeof QUERY_RUNNER_PROTOCOL
  runId: string
  createdAt: string
  provider: string
  model: string
  systemPrompt: string
  messages: AIMessage[]
  tools: AIToolDef[]
  responseLanguage?: string
  owner: string
  repo: string
  /** The question as typed, for the step log and the final record. */
  question: string
  /** Relay credential for the coding model (family code or owner relay key), when this device has one. Sealed with the rest. */
  relayCredential?: string
  maxIterations?: number
  /** The page's Guardian posture when the run started. Nobody is there to co-sign, so a co-sign tool is refused, never assumed. */
  guardianPosture?: 'autonomous' | 'operator-shell' | 'full-cosign'
  /** Whether the owner's self-sculpt key was unlocked on the page that started the run. */
  sculptUnlocked?: boolean
  /** Repository work (the app's codingTask): completes only with a real repository read behind it. */
  repositoryTask?: boolean
  /** Hosted reasoners (Claude, Kimi): older bulky tool results are compacted each step, as the page does. */
  compactHistory?: boolean
  /** Anthropic workspace id, when the owner set one. */
  workspaceId?: string
  /** The picture attached to this turn (a data URL), so analyze_image "attached" and the hosted vision models see it. */
  imageUrl?: string
  /** A typed command (/swarm, /osint, /sculpt, /patch, /qwen, a shell or tool line, a live-data question): run by its engine. */
  command?: QueryRunCommand
}

export type QueryRunStepKind = 'model' | 'tool' | 'note'

export interface QueryRunStep {
  n: number
  at: string
  kind: QueryRunStepKind
  /** model steps: which engine answered and why it stopped. */
  provider?: string
  model?: string
  stopReason?: string
  /** tool steps */
  tool?: string
  input?: string
  ok?: boolean
  output?: string
  /** model text shown alongside tool calls, or a runner note */
  text?: string
  durationMs?: number
}

/**
 * completed-with-fallback: complete, and the answer is Qwen's for a Nexus Intelligence turn (owner, 2026-12-14: the turn
 * record says Qwen carried it, so the fallback rate is countable from statuses). `fallback` on the final says why.
 */
export type QueryRunStatus = 'complete' | 'completed-with-fallback' | 'blocked' | 'error' | 'stopped'
/** A finished run that delivered its answer. */
export function isCompletedRunStatus(status: QueryRunStatus): boolean { return status === 'complete' || status === 'completed-with-fallback' }

/** input: the call's arguments as JSON (bounded), so the app can record the call for the training trace. */
export interface QueryRunToolResult { name: string; ok: boolean; output: string; input?: string }

export interface QueryRunFinal {
  status: QueryRunStatus
  text: string
  provider: string
  model: string
  /** Who carried the answer when it is not the selected engine's own (status completed-with-fallback), and why. */
  fallback?: { carrier: 'qwen'; reason: string }
  /** Why the run is not COMPLETE, in one line; empty when it is. */
  notice: string
  steps: number
  /** A picture the run made (generate_image), as a data URL, so the bubble shows it like a picture made in the page. */
  imageUrl?: string
  toolResults: QueryRunToolResult[]
  startedAt: string
  endedAt: string
}

export const requestPath = (runId: string) => `runs/${runId}/request.txt`
export const stepPath = (runId: string, n: number) => `runs/${runId}/step-${String(n).padStart(4, '0')}.txt`
export const finalPath = (runId: string) => `runs/${runId}/final.txt`

const RUN_ID = /^qr-[a-z0-9]{6,20}-[a-z0-9]{4,12}$/
export function isQueryRunId(id: string): boolean { return RUN_ID.test(id) }
export function newQueryRunId(now = Date.now(), random = Math.random): string {
  return `qr-${now.toString(36)}-${random().toString(36).slice(2, 8).padEnd(6, '0')}`
}

/** Shortens a value for the step log: the log is for following along, the tools' full results stay in the loop. */
export function excerpt(text: string, max = 600): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}
