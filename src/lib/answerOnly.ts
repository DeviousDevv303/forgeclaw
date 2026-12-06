// ForgeClaw — Copyright (c) 2026 DeviousDevv303 (Cristian). All Rights Reserved.
// Proprietary source-available license. Commercial use requires written permission. See LICENSE.

import { nexusHistoryText } from './ai/nexusIntelligenceContext'

/** A count line such as "2 calls blocked" or "1 call blocked · 3 completed". */
const CALL_COUNT_LINE_RE = /^[^\S\n]*\d+\s+(?:tool\s+)?calls?\s+(?:blocked|failed|completed)\b[^\n]*$/gim
const SIGNATURE_RE = /\s*[—–-]+\s*ForgeClaw\s*$/i

/**
 * What the chat bubble shows (owner, 2026-12-06: "Anything that's not answer, I don't need it"): the answer alone. The
 * app's routing notes, trim notes, STATUS/PRIMARY REASONING notices, call counts and the "— ForgeClaw" sign-off are
 * dropped from the view only. The stored message keeps them, so the corpus, the trace and the request status still
 * carry the evidence. A reply that is nothing but an app line (image generator note, call-cap line) stays as written,
 * because there it is the whole reply.
 */
export function answerOnly(content: string): string {
  const stripped = nexusHistoryText(content).replace(CALL_COUNT_LINE_RE, '').replace(/\n{3,}/g, '\n\n').trim()
  return stripped || content.replace(SIGNATURE_RE, '').trim()
}
