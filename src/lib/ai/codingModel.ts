// The coding model behind the relay (owner directive 2026-12-07). The relay's family coding route
// (POST /v1/family/chat/completions, relay/worker.js) runs the model on Cloudflare Workers AI and
// records every completed call as a signed kind:"code" learning record, so NEXUS learns from each
// coding run. Credentials: a family device sends its family code; the owner's device sends the
// relay owner key. When the route is unreachable or refuses, this returns undefined and the router
// falls back to the selected provider — never a fabricated answer.

import type { AIMessage } from './types'
import { getFamilyCode, PUBLIC_RELAY_URL } from '../publicRelay'

export interface CodingModelReply { text: string; model: string }

function codingCredential(): string {
  const family = getFamilyCode()
  if (family) return family
  try { return (localStorage.getItem('fc_relay_owner_key') || '').trim() } catch { return '' }
}

export async function callCodingModel(
  input: { systemPrompt: string; messages: AIMessage[]; signal?: AbortSignal },
  options: { relayUrl?: string; fetchImpl?: typeof fetch; credential?: string } = {},
): Promise<CodingModelReply | undefined> {
  const relay = (options.relayUrl ?? PUBLIC_RELAY_URL).trim().replace(/\/+$/, '')
  const credential = (options.credential ?? codingCredential()).trim()
  if (!relay || !credential) return undefined
  // Plain conversation only: tool-call plumbing stays in ForgeClaw's own loop.
  const messages = [
    ...(input.systemPrompt ? [{ role: 'system', content: input.systemPrompt }] : []),
    ...input.messages
      .filter(m => (m.role === 'user' || m.role === 'assistant') && !m.steeringNote && m.content.trim())
      .map(m => ({ role: m.role, content: m.content })),
  ]
  try {
    const res = await (options.fetchImpl ?? fetch)(`${relay}/v1/family/chat/completions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${credential}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages, stream: false }),
      signal: input.signal,
    })
    if (!res.ok) return undefined
    const body = await res.json() as { model?: string; choices?: Array<{ message?: { content?: string } }> }
    const text = body?.choices?.[0]?.message?.content?.trim() || ''
    return text ? { text, model: body.model || 'coding-model' } : undefined
  } catch {
    return undefined
  }
}
