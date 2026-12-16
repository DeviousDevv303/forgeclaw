// ForgeClaw — Copyright (c) 2026 DeviousDevv303 (Cristian). All Rights Reserved.
// Proprietary source-available license. Commercial use requires written permission. See LICENSE.
//
// The live card for a query running on the Query Runner (owner, 2026-12-16: "make this part look better, sharper,
// cleaner"). It replaces the raw step log the bubble used to print: a header with a live timer, a short timeline of what
// the runner did (plain words, one detail line each), and one "now" line. The timer ticks on its own, so the rest of the
// chat does not re-render each second.

import { useEffect, useState } from 'react'
import { formatElapsed } from '../lib/elapsed'
import { progressView, type ProgressRow } from '../lib/queryRunner/progressView'
import type { QueryRunStep } from '../lib/queryRunner/protocol'

const SANS = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif"
const MONO = "ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace"
const ACCENT = '#34d399'
const MUTED = '#8b8a85'
const FAINT = '#5f5e5a'

const KEYFRAMES = `
@keyframes fc-run-spin { to { transform: rotate(360deg); } }
@keyframes fc-run-breathe { 0%, 100% { opacity: 1; box-shadow: 0 0 0 0 rgba(52, 211, 153, 0.45); } 50% { opacity: 0.75; box-shadow: 0 0 0 4px rgba(52, 211, 153, 0); } }
@media (prefers-reduced-motion: reduce) { .fc-run-anim { animation: none !important; } }
`

function Mark({ state }: { state: ProgressRow['state'] | 'live' }) {
  const base: React.CSSProperties = { width: '16px', height: '16px', borderRadius: '50%', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0, boxSizing: 'border-box', fontSize: '10px', lineHeight: 1, fontWeight: 700 }
  if (state === 'live') {
    return <span aria-hidden className="fc-run-anim" style={{ ...base, border: `2px solid rgba(52, 211, 153, 0.25)`, borderTopColor: ACCENT, animation: 'fc-run-spin 0.9s linear infinite' }} />
  }
  if (state === 'failed') return <span aria-hidden style={{ ...base, background: 'rgba(248, 113, 113, 0.14)', color: '#f87171', border: '1px solid rgba(248, 113, 113, 0.45)' }}>✕</span>
  if (state === 'note') return <span aria-hidden style={{ ...base, color: FAINT }}>•</span>
  return <span aria-hidden style={{ ...base, background: 'rgba(52, 211, 153, 0.12)', color: ACCENT, border: '1px solid rgba(52, 211, 153, 0.4)' }}>✓</span>
}

function Row({ mark, title, detail, titleColor, last }: { mark: ProgressRow['state'] | 'live'; title: string; detail?: string; titleColor: string; last: boolean }) {
  return (
    <li {...mark === 'live' ? { role: 'status', 'aria-live': 'polite' as const } : {}} style={{ display: 'flex', gap: '10px', alignItems: 'flex-start', position: 'relative', paddingBottom: last ? 0 : '10px', minWidth: 0 }}>
      {!last && <span aria-hidden style={{ position: 'absolute', left: '7.5px', top: '19px', bottom: '2px', width: '1px', background: '#2a2a28' }} />}
      <Mark state={mark} />
      <span style={{ display: 'flex', flexDirection: 'column', minWidth: 0, flex: 1 }}>
        <span style={{ fontSize: '13px', lineHeight: '16px', color: titleColor, fontWeight: mark === 'live' ? 600 : 500 }}>{title}</span>
        {detail && (
          <span title={detail} style={{ marginTop: '3px', fontFamily: MONO, fontSize: '11.5px', lineHeight: '15px', color: MUTED, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0 }}>
            {detail}
          </span>
        )}
      </span>
    </li>
  )
}

export function BackgroundRunCard({ steps, startedAt }: { steps: QueryRunStep[]; startedAt: number }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const view = progressView(steps)
  return (
    <div data-testid="background-run-card" style={{ boxSizing: 'border-box', width: '100%', background: '#111113', border: '1px solid #24242a', borderRadius: '12px', padding: '14px 16px', boxShadow: '0 2px 12px rgba(0,0,0,0.35)', WebkitFontSmoothing: 'antialiased', fontFamily: SANS, fontStyle: 'normal', color: '#d6d3cb', letterSpacing: 0, textWrap: 'wrap', textAlign: 'left' }}>
      <style>{KEYFRAMES}</style>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px' }}>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', minWidth: 0 }}>
          <span aria-hidden className="fc-run-anim" style={{ width: '8px', height: '8px', borderRadius: '50%', background: ACCENT, flexShrink: 0, animation: 'fc-run-breathe 2s ease-in-out infinite' }} />
          <span style={{ fontSize: '14px', fontWeight: 600, color: '#ecebe6' }}>Working in the background</span>
        </span>
        <span aria-label="elapsed" style={{ fontFamily: MONO, fontSize: '12px', color: MUTED, fontVariantNumeric: 'tabular-nums', flexShrink: 0 }}>{formatElapsed(now - startedAt)}</span>
      </div>
      <div style={{ marginTop: '4px', fontSize: '12px', lineHeight: '17px', color: FAINT }}>You can leave the app. The answer will appear here.</div>

      <ol style={{ listStyle: 'none', margin: '14px 0 0', padding: '14px 0 0', borderTop: '1px solid #232321' }}>
        {view.hidden > 0 && (
          <li style={{ fontSize: '11.5px', color: FAINT, margin: '0 0 10px 26px' }}>{view.hidden} earlier step{view.hidden === 1 ? '' : 's'}</li>
        )}
        {view.rows.map((row, i) => (
          <Row key={`${i}-${row.title}`} mark={row.state} title={row.title} detail={row.detail} titleColor={row.state === 'failed' ? '#fca5a5' : row.state === 'note' ? MUTED : '#cfcbc2'} last={false} />
        ))}
        <Row mark="live" title={`${view.current.title}…`} detail={view.current.detail} titleColor="#ecebe6" last />
      </ol>

      <div style={{ marginTop: '14px', fontSize: '11px', color: FAINT, fontFamily: MONO, fontVariantNumeric: 'tabular-nums' }}>
        {view.steps} step{view.steps === 1 ? '' : 's'}
      </div>
    </div>
  )
}
