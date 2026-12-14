// Owner, 2026-12-14: "until Nexus can stand on its own, every Nexus provider run is Qwen rendering and Nexus learning".
// When a Nexus Intelligence step fails (the workflow errors, the segment is cut off), the router hands the turn to Qwen,
// and Qwen's answer is the turn's answer. That failed Nexus step is then carried, not unresolved: the turn is
// completed-with-fallback, never BLOCKED. Every other failed tool (a search, a repository read, a picture) keeps the
// completion rule as it was: it needs a later success of the same tool.

export interface CarriedAttempt {
  name: string
  ok: boolean
}

/** True when the failed attempt at `failedIndex` is a Nexus step that a later successful Qwen answer carried. */
export function carriedByQwen(attempts: readonly CarriedAttempt[], failedIndex: number, qwenAnswered: boolean): boolean {
  if (!qwenAnswered) return false
  const failed = attempts[failedIndex]
  if (!failed || failed.ok || failed.name !== 'nexus_reason') return false
  return attempts.some((later, j) => j > failedIndex && later.ok && later.name === 'qwen_reason')
}
