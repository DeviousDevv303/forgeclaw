// ForgeClaw — Copyright (c) 2026 DeviousDevv303 (Cristian). All Rights Reserved.
// Proprietary source-available license. Commercial use requires written permission. See LICENSE.

/**
 * NEXUS/CORPUS learning events (agent: Claude Sonnet 5.5, at operator request).
 *
 * Every voice prompt, chat turn, tool execution and shell command becomes a CORPUS
 * interaction plus an UNAPPROVED learning candidate, through the existing pipeline in corpus.ts.
 * This module only observes. It never executes anything, never approves a candidate, and never
 * grants authority: admission still needs the separate authorization in corpusAdmissionAuth.ts.
 *
 * Outcomes follow the Codex Anima integrity model. 'verified' is never assigned here, because
 * nothing at these call sites independently checks a result; a tool that returned normally is
 * only 'completed', and a tool error is 'failed' (or 'blocked' when Guardian refused it).
 *
 * Secrets are redacted and text is bounded before anything is stored. Recording is best-effort:
 * a storage failure is reported to the caller as `false` and never breaks the user's request.
 */

import { corpusRepository, type CorpusInteractionInput, type ShellCorpusExperienceInput } from './corpus'
import { sanitizeShellOutput } from './shellLearning'
import { isToolFailureOutput } from './toolOutcome'

export type LearningChannel = 'chat' | 'voice' | 'tool' | 'shell'
export type LearningOutcome = 'attempted' | 'completed' | 'verified' | 'blocked' | 'failed'
export type LearningActor = 'user' | 'operator' | 'agent'

/** 'qwen' when an answer may carry Qwen's own text (nexusConvergence.answerLineage); 'none' when it cannot. */
export type LearningLineage = 'qwen' | 'none'

interface LearningEventBase {
  input: string
  result: string
  outcome: LearningOutcome
  runtime: string
  model: string
  toolName?: string
  actor?: LearningActor
  /** How the prompt reached ForgeClaw: spoken or typed. */
  origin?: 'voice' | 'typed'
  /** The run that produced this event (a retry of a run shares its parent's id). */
  runId?: string
  /**
   * Chat/voice answers: how many tool calls ran in this run before the answer. The training exporter admits the answer
   * only with that many tool events attached (or, with 0, as a confirmed direct answer): a bare question-to-answer row
   * for an answer written from a search would teach Nexus to skip the search (owner, 2026-12-14).
   */
  toolSteps?: number
  /** Chat/voice answers Qwen carried for a Nexus Intelligence turn: why (metadata.fallback, countable). */
  fallback?: string
}

// Lineage lives in metadata only, never in `context`: the context is hashed into a record's identity, so the marker must
// not turn an existing fact into a new record.

/**
 * A learning event. Chat and voice events are the ones that can converge into knowledge on their own (nexusConvergence),
 * so they MUST state their lineage when written: forgetting it is a type error, not a silent self-admission (Route C,
 * owner directive 2026-11-01). Tool and shell events never converge and may omit it. Stored records read lineage as
 * optional metadata, because records written before this existed carry none.
 */
export type LearningEventInput =
  | (LearningEventBase & { channel: 'chat' | 'voice'; lineage: LearningLineage })
  | (LearningEventBase & { channel: 'tool' | 'shell'; lineage?: LearningLineage })

/** A sculpt/patch proposal after its build workflow succeeded and its PR was found. */
export interface VerifiedProposalInput {
  toolName: 'sculpt_self' | 'shell_patch'
  request: string
  files: string[]
  change: string
  changeKind: string
  selectedProvider: string
  actingProvider: string
  workflow: string
  workflowRunId: number
  workflowRunUrl: string
  pullRequestNumber: number
  pullRequestUrl: string
}

export interface VerifiedProposalRecordResult {
  stored: boolean
  candidateId?: string
}

/** Omit that keeps the chat/voice vs tool/shell distinction (the built-in Omit collapses a union). */
export type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never

/** The id for a run's learning events: a retry inherits its parent's id, so it never counts as an independent run. */
export function learningRunId(parent?: string): string {
  return parent || `run-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
}

export interface LearningRecorder {
  appendInteraction(input: CorpusInteractionInput): Promise<unknown>
}

export interface VerifiedProposalRecorder {
  appendShellExperience(input: ShellCorpusExperienceInput): Promise<{ candidate: { id: string } }>
}

/** Bound on stored text per field; keeps localStorage use predictable. */
export const MAX_LEARNING_FIELD_CHARS = 4_000
/**
 * A tool or shell record only needs to show what ran and how it ended (the failure lessons read its first lines). The whole
 * output of a file read was being kept twice at 4,000 characters, which filled the browser's storage; chat answers, the
 * actual training data, keep the full bound.
 */
export const MAX_TOOL_RECORD_CHARS = 1_200

/** Classify a tool's own output. Never returns 'verified'. */
export function outcomeFromToolOutput(output: string): Extract<LearningOutcome, 'completed' | 'blocked' | 'failed'> {
  if (/^\s*\[GUARDIAN (?:BLOCK|REJECTED)\]/i.test(output)) return 'blocked'
  return isToolFailureOutput(output) ? 'failed' : 'completed'
}

function clean(text: string, limit = MAX_LEARNING_FIELD_CHARS): { text: string; redacted: boolean } {
  const { output, redactionOccurred } = sanitizeShellOutput(text)
  const bounded = output.length > limit ? output.slice(0, limit) : output
  return { text: bounded, redacted: redactionOccurred || bounded.length !== output.length }
}

/** Pure: turn an event into the CORPUS input. Channel and outcome are part of the hashed context, so the same text with a different outcome is a different record. */
export function buildLearningEvent(event: LearningEventInput): CorpusInteractionInput {
  const limit = event.channel === 'tool' || event.channel === 'shell' ? MAX_TOOL_RECORD_CHARS : MAX_LEARNING_FIELD_CHARS
  const input = clean(event.input, limit)
  const result = clean(event.result, limit)
  const fields: Record<string, string> = {
    channel: event.channel,
    outcome: event.outcome,
    origin: event.origin ?? (event.channel === 'voice' ? 'voice' : 'typed'),
    actor: event.actor ?? 'user',
    ...(event.toolName ? { tool: event.toolName } : {}),
  }
  return {
    input: input.text,
    context: Object.entries(fields).map(([key, value]) => `${key}=${value}`).join('; '),
    result: result.text,
    runtime: event.runtime,
    model: event.model,
    source: `learning:${event.channel}`,
    // The run id stays out of `context`: that is hashed, and the same fact from two runs must stay one record (whose runs list grows).
    metadata: { ...fields, ...(event.runId ? { run: event.runId } : {}), ...(event.toolSteps !== undefined ? { tool_steps: String(event.toolSteps) } : {}), ...(event.fallback ? { fallback: event.fallback, run_status: 'completed-with-fallback' } : {}), ...(event.lineage === 'qwen' ? { lineage: 'qwen' } : {}), redacted_or_truncated: String(input.redacted || result.redacted), admission: 'unapproved' },
  }
}

// Capture-all sink (owner directive 2026-12-07): every recorded event is also sent to the relay, so the
// owner's and the family's events reach one place for the training harvest instead of staying on the
// device that made them. The sink receives the already-redacted interaction. Set once by the app.
type LearningSink = (interaction: CorpusInteractionInput) => void
let learningSink: LearningSink | undefined
export function setLearningSink(sink: LearningSink | undefined): void { learningSink = sink }

/** Record one event. Resolves true when stored, false when skipped or when storage failed. Never throws. */
export async function recordLearningEvent(event: LearningEventInput, recorder: LearningRecorder = corpusRepository): Promise<boolean> {
  if (!event.input.trim()) return false
  const interaction = buildLearningEvent(event)
  try { learningSink?.(interaction) } catch { /* capture is best-effort; local recording continues */ }
  try {
    await recorder.appendInteraction(interaction)
    return true
  } catch {
    return false
  }
}

/**
 * Record only an independently verified build + opened-PR result as an unapproved CORPUS candidate.
 * Callers must gate this on the correlated workflow run and PR; this helper never admits knowledge.
 */
export async function recordVerifiedProposal(
  event: VerifiedProposalInput,
  recorder: VerifiedProposalRecorder = corpusRepository,
): Promise<VerifiedProposalRecordResult> {
  if (!event.request.trim() || !event.workflowRunId || !event.workflowRunUrl || !event.pullRequestUrl || !event.pullRequestNumber) {
    return { stored: false }
  }
  const input = clean(event.request).text
  const files = clean(event.files.filter(Boolean).join(', ') || 'file path unavailable', 1_000).text
  const change = clean(event.change || 'Change summary unavailable', MAX_LEARNING_FIELD_CHARS).text
  const context = clean(`Files: ${files}\nChange kind: ${event.changeKind}\nChange:\n${change}`).text
  const result = clean(`Verified: ${event.workflow} run #${event.workflowRunId} succeeded and pull request #${event.pullRequestNumber} was opened.`, 1_000).text
  const provenance = {
    outcome: 'verified',
    admission: 'unapproved',
    tool: event.toolName,
    selected_provider: clean(event.selectedProvider || 'unknown', 160).text,
    acting_provider: clean(event.actingProvider || 'unknown', 160).text,
    workflow: clean(event.workflow, 200).text,
    workflow_run_id: String(event.workflowRunId),
    workflow_run_url: clean(event.workflowRunUrl, 1_000).text,
    pull_request_number: String(event.pullRequestNumber),
    pull_request_url: clean(event.pullRequestUrl, 1_000).text,
    change_kind: clean(event.changeKind, 100).text,
  }
  try {
    const { candidate } = await recorder.appendShellExperience({
      input,
      context,
      result,
      runtime: 'github-actions',
      model: provenance.acting_provider,
      source: 'forgeclaw:verified-proposal',
      provenance,
    })
    return { stored: true, candidateId: candidate.id }
  } catch {
    return { stored: false }
  }
}
