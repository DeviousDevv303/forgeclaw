// ForgeClaw — Copyright (c) 2026 DeviousDevv303 (Cristian). All Rights Reserved.
// Proprietary source-available license. Commercial use requires written permission. See LICENSE.
//
// The tool context the background runner (node/main.ts) gives every tool. Kept apart from main.ts so it is tested.

import type { ToolContext } from '../forgeTools'
import type { QueryRunRequest } from './protocol'

export function runnerToolContext(loaded: ToolContext, request: Pick<QueryRunRequest, 'provider' | 'guardianPosture' | 'sculptUnlocked'>, runId: string, agentId: string): ToolContext {
  return {
    ...loaded,
    agentId,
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
}
