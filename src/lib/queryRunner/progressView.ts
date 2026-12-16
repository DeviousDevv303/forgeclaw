// ForgeClaw — Copyright (c) 2026 DeviousDevv303 (Cristian). All Rights Reserved.
// Proprietary source-available license. Commercial use requires written permission. See LICENSE.
//
// What the background-run card shows (owner, 2026-12-16: "make this part look better, sharper, cleaner"). The bubble used
// to print the runner's step log raw: `✓ shell_exec {"command":"tail -c 600 …"}` and `→ @cf/qwen/qwen3.8-27b
// (coding-tool-call)` after every step. Here each step becomes a plain-language row (what it did, one short detail), model
// steps fold into the live "thinking" line, and internal stop reasons are not shown. Failures stay visible: a failed tool
// or model step is always a row of its own.

import type { QueryRunStep } from './protocol'

export type ProgressRowState = 'done' | 'failed' | 'note'

export interface ProgressRow {
  state: ProgressRowState
  title: string
  /** One short line (a command, a path, a query); shown in monospace, ellipsized. */
  detail?: string
}

export interface ProgressView {
  rows: ProgressRow[]
  /** Rows older than those shown. */
  hidden: number
  /** What the runner is doing now. */
  current: { title: string; detail?: string }
  steps: number
}

const TOOL_TITLES: Record<string, string> = {
  shell_exec: 'Ran a command',
  shell_patch: 'Proposed a patch',
  github_read_file: 'Read a file',
  github_list_files: 'Listed files',
  github_search_code: 'Searched the code',
  github_repo_state: 'Checked the repository',
  github_create_issue: 'Opened an issue',
  web_search: 'Searched the web',
  ddg_search: 'Searched the web',
  fetch_url: 'Read a page',
  deep_research: 'Researched sources',
  nexus_reason: 'Nexus decided the next step',
  qwen_reason: 'Qwen wrote',
  ask_qwen: 'Asked Qwen',
  generate_image: 'Drew an image',
  analyze_image: 'Looked at the image',
  sculpt_self: 'Proposed a change',
  spawn_agent: 'Asked a helper agent',
}

/** The argument that says what a call did, in the order people read them. */
const DETAIL_KEYS = ['command', 'path', 'file_path', 'query', 'url', 'q', 'prompt', 'task', 'question', 'name']

export function toolTitle(tool: string | undefined): string {
  if (!tool) return 'Ran a tool'
  if (TOOL_TITLES[tool]) return TOOL_TITLES[tool]
  const words = tool.replace(/[_-]+/g, ' ').trim()
  return words ? words[0].toUpperCase() + words.slice(1) : 'Ran a tool'
}

/** "@cf/qwen/qwen3.8-27b" → "qwen3.8-27b": the vendor path is plumbing, not information. */
export function shortModelName(model: string | undefined): string | undefined {
  if (!model) return undefined
  const last = model.split('/').filter(Boolean).pop()
  return last || model
}

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim()

/** The step log's input is a display excerpt of the call's JSON (headlessLoop displayInput); it may be cut short. */
export function toolDetail(input: string | undefined): string | undefined {
  if (!input || input === '{}') return undefined
  try {
    const parsed = JSON.parse(input) as unknown
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const record = parsed as Record<string, unknown>
      for (const key of DETAIL_KEYS) {
        const value = record[key]
        if (typeof value === 'string' && value.trim()) return oneLine(value)
      }
      const firstString = Object.values(record).find((v): v is string => typeof v === 'string' && v.trim() !== '')
      return firstString ? oneLine(firstString) : undefined
    }
  } catch {
    // An excerpt cut mid-JSON: take the first quoted value of a known key, else nothing (never raw JSON).
    for (const key of DETAIL_KEYS) {
      const match = new RegExp(`"${key}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)`).exec(input)
      if (match?.[1]) return oneLine(match[1].replace(/\\"/g, '"').replace(/\\\\/g, '\\'))
    }
  }
  return undefined
}

export function progressRow(step: QueryRunStep): ProgressRow | null {
  if (step.kind === 'note') return step.text?.trim() ? { state: 'note', title: oneLine(step.text) } : null
  if (step.kind === 'tool') {
    const detail = toolDetail(step.input)
    return { state: step.ok === false ? 'failed' : 'done', title: toolTitle(step.tool), ...(detail ? { detail } : {}) }
  }
  // Model steps fold into the live line; only a failed one earns a row.
  if (step.ok === false) {
    const detail = step.output ? oneLine(step.output).slice(0, 160) : undefined
    return { state: 'failed', title: 'A model step failed', ...(detail ? { detail } : {}) }
  }
  return null
}

export function progressView(steps: QueryRunStep[], maxRows = 5): ProgressView {
  const rows = steps.map(progressRow).filter((row): row is ProgressRow => row !== null)
  const shown = rows.slice(-maxRows)
  const last = steps[steps.length - 1]
  const lastModel = [...steps].reverse().find(s => s.kind === 'model' && s.ok !== false)
  const model = shortModelName(lastModel?.model || lastModel?.provider)
  const current = !last
    ? { title: 'Starting the runner' }
    : last.kind === 'model' && last.ok !== false
      ? { title: 'Working', ...(model ? { detail: model } : {}) }
      : { title: 'Thinking', ...(model ? { detail: model } : {}) }
  return { rows: shown, hidden: rows.length - shown.length, current, steps: steps.length }
}
