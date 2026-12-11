// Auto-update (owner rule 2026-12-07: no manual steps). A ForgeClaw tab or home-screen app left open keeps running the
// code it loaded, so a fix deployed hours later never reaches it until someone reloads by hand. On return to the app
// this compares the bundle the page is running with the one the live index.html names; when they differ, the app
// reloads itself — only while no run is in progress (the caller decides that).

const BUNDLE_RE = /\/assets\/index-[A-Za-z0-9_-]+\.js/

/** The built bundle this page is running, or '' in dev (no hashed bundle). */
export function runningBundle(doc: Document = document): string {
  for (const script of Array.from(doc.querySelectorAll('script[src]'))) {
    const match = (script.getAttribute('src') || '').match(BUNDLE_RE)
    if (match) return match[0]
  }
  return ''
}

/** The bundle the live index.html names right now, or '' when it cannot be read. */
export async function liveBundle(indexUrl: string, fetchImpl: typeof fetch = fetch): Promise<string> {
  try {
    const res = await fetchImpl(`${indexUrl}${indexUrl.includes('?') ? '&' : '?'}v=${Date.now()}`, { cache: 'no-store' })
    if (!res.ok) return ''
    return (await res.text()).match(BUNDLE_RE)?.[0] || ''
  } catch { return '' }
}

/** True when a newer deploy is live than the one this page runs. */
export async function newerDeployAvailable(indexUrl: string, doc: Document = document, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  const running = runningBundle(doc)
  if (!running) return false
  const live = await liveBundle(indexUrl, fetchImpl)
  return Boolean(live) && live !== running
}

/** The page reload the auto-update and the family-setup pull use (one place, so tests can observe it). */
export function reloadPage(): void {
  try { window.location.reload() } catch { /* not in a browser */ }
}
