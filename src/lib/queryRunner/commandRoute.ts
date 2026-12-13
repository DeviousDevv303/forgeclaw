// ForgeClaw — Copyright (c) 2026 DeviousDevv303 (Cristian). All Rights Reserved.
// Proprietary source-available license. Commercial use requires written permission. See LICENSE.
//
// Which typed commands the Query Runner executes with their own engine (commands.ts) instead of the chat loop.
// The page and the runner both decide with this one function, in the page's own precedence order (App.tsx sendPrompt),
// so a command never runs one way in the page and another way in the background.
//
// Not here, on purpose, because they answer in milliseconds on the device and have nothing to keep running:
// a usage message (/swarm with no task, …), /funds (the owner's local ledger and its Kalshi keys), /intuition (a panel
// toggle), and plain arithmetic.

import { isExplicitShellRequest, extractExplicitShellCommand, isExplicitToolRequest, extractExplicitToolCall } from '../codingAgentRuntime'
import { routeLiveDataQuestion } from '../liveDataRouting'
import { parseOsintCommand } from '../osint'
import { parseDirectQwenCommand } from '../qwenCommand'
import { parseSculptCommand } from '../sculptCommand'
import { isSimulationRequest } from '../simulationRequest'
import { parseSwarmCommand } from '../swarm'
import type { QueryRunCommand } from './protocol'

const LIVE_DATA_PROVIDERS = new Set(['qwen', 'corpus', 'nexus-intelligence'])

export function runnerCommandFor(prompt: string, options: { hasImage: boolean; provider: string }): QueryRunCommand | null {
  const { hasImage, provider } = options
  if (!hasImage && parseDirectQwenCommand(prompt)?.question) return 'qwen'
  if (!hasImage && parseSwarmCommand(prompt)?.kind === 'run') return 'swarm'
  if (parseOsintCommand(prompt, { hasImage })?.kind === 'run') return 'osint'
  if (!hasImage && isSimulationRequest(prompt)) return 'simulation'
  const sculpt = parseSculptCommand(prompt)
  if (sculpt && sculpt.kind !== 'usage') return 'sculpt'
  if (isExplicitShellRequest(prompt) && extractExplicitShellCommand(prompt)) return 'shell'
  if (isExplicitToolRequest(prompt)) return extractExplicitToolCall(prompt) ? 'tool' : null
  if (!hasImage && LIVE_DATA_PROVIDERS.has(provider) && routeLiveDataQuestion(prompt)) return 'tool'
  return null
}

/**
 * Commands whose result does not depend on the chat provider (no model of the provider's is asked), so they run in the
 * background whichever provider is selected. /swarm, /osint and a simulation ask the selected hosted model when it is keyed,
 * and hosted keys stay on this device, so with a hosted provider selected those run in the page.
 */
export function commandIgnoresProvider(command: QueryRunCommand): boolean {
  return command === 'qwen' || command === 'sculpt' || command === 'shell' || command === 'tool'
}
