// ForgeClaw — Nexus Intelligence provider contract (provider id 'nexus-intelligence').
// The model is the owner's seated Nexus checkpoint (.github/nexus-runtime/seat.json), served ALONE by the
// repository-owned nexus-intelligence.yml workflow — no Qwen, no walk. Like the Qwen
// provider, send() never runs here: chat dispatches through the provider router and the
// nexus_reason tool (forgeTools), which is where the workflow is actually invoked.
import type { AIProvider } from '../types'
import { NEXUS_MODEL_ID, NEXUS_MODEL_LABEL, NEXUS_SEAT } from '../nexusSeat'

export const nexusProvider: AIProvider = {
  id: 'nexus-intelligence',
  label: 'Nexus Intelligence',
  requiresKey: false,
  models: [{
    id: NEXUS_MODEL_ID,
    label: NEXUS_MODEL_LABEL,
    contextK: NEXUS_SEAT.context_tokens / 1000,
    note: `Your trained Nexus model alone (${NEXUS_SEAT.parameters} params, ${NEXUS_SEAT.context_tokens}-token window); no Qwen, no walk`,
  }],
  isConfigured(): boolean { return true },
  supportsTools(): boolean { return false },
  async send(): Promise<never> {
    throw new Error('Nexus Intelligence must run through the GitHub Actions workflow dispatcher.')
  },
  async test(): Promise<void> {
    return
  },
}
