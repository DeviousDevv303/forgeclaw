import type { AIMessage } from './ai/types'

// The words beside a picture the router dispatched itself (direct-image-*). The image tool's own report
// (generator, invocation, enhanced prompt, run URL) stays in the execution trace, not the chat bubble
// (owner, 2026-12-13: show only what is necessary and directly related to the query). The one line kept
// says whether the automatic look-up before the picture helped, so the bubble never claims findings
// that never came back. The page and the background runner both use this.
export function directImageCaption(messages: AIMessage[]): string {
  const searchedFor = messages
    .flatMap(m => m.tool_calls ?? [])
    .find(tc => tc.name === 'web_search' && tc.id.startsWith('deterministic-image-research-'))
  if (!searchedFor) return ''
  const searchOutput = messages.find(m => m.role === 'tool' && m.tool_call_id === searchedFor.id)?.content ?? ''
  const searchUnusable = /^\s*\[(?:TOOL ERROR|GUARDIAN)|^\s*No results for\b/i.test(String(searchOutput))
  const searchedQuery = String(searchedFor.input.query ?? '').slice(0, 120)
  return searchUnusable
    ? `Searched the web first ("${searchedQuery}") but found nothing usable, so this picture was drawn from your description alone.`
    : `Searched the web first ("${searchedQuery}") and used what it found as reference for this picture.`
}
