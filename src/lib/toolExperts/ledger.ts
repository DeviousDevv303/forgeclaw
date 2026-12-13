// ForgeClaw — Copyright (c) 2026 DeviousDevv303 (Cristian). All Rights Reserved.
// Proprietary source-available license. Commercial use requires written permission. See LICENSE.
//
// The experts' ledger: how often each correction was needed, with the last example. It feeds the prompt lessons (a model
// is told, before it calls, the mistakes it keeps making) and the NEXUS page. Counts only, bounded; no tool output is kept.

import type { Correction } from './types'

export const TOOL_EXPERT_LEDGER_KEY = 'fc_tool_experts_v1'
const MAX_RULES = 200

export interface LedgerEntry { rule: string; tool: string; note: string; count: number; lastSeen: string }

export function loadExpertLedger(): LedgerEntry[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(TOOL_EXPERT_LEDGER_KEY) || '[]') as unknown
    return Array.isArray(parsed) ? parsed.filter((e): e is LedgerEntry => !!e && typeof (e as LedgerEntry).rule === 'string') : []
  } catch { return [] }
}

export function recordCorrections(tool: string, corrections: readonly Correction[], now = new Date()): void {
  if (!corrections.length) return
  try {
    const entries = loadExpertLedger()
    for (const c of corrections) {
      const existing = entries.find(e => e.rule === c.rule)
      if (existing) { existing.count += 1; existing.lastSeen = now.toISOString(); existing.note = c.note }
      else entries.push({ rule: c.rule, tool, note: c.note, count: 1, lastSeen: now.toISOString() })
    }
    entries.sort((a, b) => b.count - a.count || b.lastSeen.localeCompare(a.lastSeen))
    localStorage.setItem(TOOL_EXPERT_LEDGER_KEY, JSON.stringify(entries.slice(0, MAX_RULES)))
  } catch { /* storage unavailable: the correction still applied to this call */ }
}

/** Lessons for the system prompt: the corrections needed most often for the tools offered now (2+ times each). */
export function toolExpertLessons(offered: readonly string[], max = 5, entries = loadExpertLedger()): string {
  const offeredSet = new Set(offered)
  const lessons = entries.filter(e => e.count >= 2 && offeredSet.has(e.tool)).slice(0, max)
  if (!lessons.length) return ''
  return ['TOOL-CALL LESSONS (calls ForgeClaw had to correct before they could run; get these right the first time):',
    ...lessons.map(e => `- ${e.note} (corrected ${e.count}×)`)].join('\n')
}
