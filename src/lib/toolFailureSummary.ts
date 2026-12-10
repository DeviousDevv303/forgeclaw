// ForgeClaw — Copyright (c) 2026 DeviousDevv303 (Cristian). All Rights Reserved.
// Proprietary source-available license. Commercial use requires written permission. See LICENSE.

/**
 * When a turn ends blocked on a failed tool and the model said nothing, the reply used to read "(empty response)" (owner's report
 * from Layla's iPhone, 2026-12-10). This names what actually failed instead: the last failed tool and the first line of its error.
 * Pure; it reads only the tool results already shown to the user.
 */
import type { ToolResult } from './forgeTools'

export function failedToolSummary(results: readonly Pick<ToolResult, 'name' | 'output' | 'isError'>[]): string {
  const failed = [...results].reverse().find(r => r.isError)
  if (!failed) return ''
  const reason = failed.output.split('\n').map(l => l.trim()).find(l => l.length > 0) ?? ''
  const short = reason.length > 220 ? `${reason.slice(0, 217)}...` : reason
  return `The ${failed.name} step failed${short ? `: ${short}` : '.'}`
}
