// ForgeClaw — Copyright (c) 2026 DeviousDevv303 (Cristian). All Rights Reserved.
// NEXUS learning-growth chart: cumulative lines come ONLY from real stored corpus timestamps.
import { useMemo } from 'react'
import type { LearningCandidate } from '../lib/corpus'
import { growthSeries, type AdmittedEntry, type GrowthPoint } from '../lib/nexusGrowth'

const CHART_W = 960
const CHART_H = 320
const PAD = { left: 50, right: 22, top: 18, bottom: 40 }

function stepPath(points: GrowthPoint[], pick: (p: GrowthPoint) => number, x: (t: number) => number, y: (v: number) => number): string {
  if (points.length === 0) return ''
  let d = `M ${x(points[0].t).toFixed(1)} ${y(pick(points[0])).toFixed(1)}`
  for (let i = 1; i < points.length; i++) {
    d += ` L ${x(points[i].t).toFixed(1)} ${y(pick(points[i - 1])).toFixed(1)} L ${x(points[i].t).toFixed(1)} ${y(pick(points[i])).toFixed(1)}`
  }
  return d
}

function dayLabel(t: number): string {
  return new Date(t).toISOString().slice(0, 10)
}

export function NexusGrowthGraph({ candidates, knowledge }: { candidates: LearningCandidate[]; knowledge: readonly AdmittedEntry[] }) {
  const points = useMemo(() => growthSeries(candidates, knowledge), [candidates, knowledge])
  const total = candidates.length
  const admitted = knowledge.length
  const statusLine = total === 0 && admitted === 0
    ? 'Nexus has admitted 0 entries — no learning records yet; the graph grows as it learns.'
    : `Nexus holds ${admitted} admitted knowledge entr${admitted === 1 ? 'y' : 'ies'} and ${total} recorded candidate${total === 1 ? '' : 's'} in this browser — the graph grows as it learns.`

  const first = points[0]
  const last = points.at(-1)
  const span = first && last ? Math.max(last.t - first.t, 1) : 1
  const minT = first ? first.t - span * 0.02 : 0
  const maxT = last ? last.t + span * 0.02 : 1
  const maxV = Math.max(last?.total ?? 0, last?.admitted ?? 0, 1)
  const x = (t: number) => PAD.left + ((t - minT) / (maxT - minT)) * (CHART_W - PAD.left - PAD.right)
  const y = (value: number) => CHART_H - PAD.bottom - (value / maxV) * (CHART_H - PAD.top - PAD.bottom)
  const totalPath = stepPath(points, point => point.total, x, y)
  const admittedPath = stepPath(points, point => point.admitted, x, y)

  return (
    <div data-testid="nexus-growth-graph">
      <div role="status" style={{ color: '#888', fontSize: '11px', fontFamily: 'monospace', marginBottom: '8px' }}>{statusLine}</div>
      <svg
        viewBox={`0 0 ${CHART_W} ${CHART_H}`}
        preserveAspectRatio="none"
        style={{ width: '100%', height: '220px', display: 'block', background: '#090c09', border: '1px solid #1b241b', borderRadius: '7px' }}
        role="img"
        aria-label={`Cumulative learning records: ${total} recorded, ${admitted} admitted`}
        data-testid="nexus-growth-chart"
      >
        <line x1={PAD.left} y1={CHART_H - PAD.bottom} x2={CHART_W - PAD.right} y2={CHART_H - PAD.bottom} stroke="#344034" strokeWidth="2" />
        <line x1={PAD.left} y1={PAD.top} x2={PAD.left} y2={CHART_H - PAD.bottom} stroke="#344034" strokeWidth="2" />
        <line x1={PAD.left} y1={y(maxV / 2)} x2={CHART_W - PAD.right} y2={y(maxV / 2)} stroke="#1a241b" strokeWidth="1" />
        {points.length > 0 ? (
          <>
            <path d={totalPath} fill="none" stroke="#9ca3af" strokeWidth="4" strokeLinejoin="round" data-testid="nexus-growth-total-line" />
            <path d={admittedPath} fill="none" stroke="#39ff14" strokeWidth="4" strokeLinejoin="round" data-testid="nexus-growth-admitted-line" />
            <circle cx={x(last!.t)} cy={y(last!.total)} r="7" fill="#9ca3af" />
            <circle cx={x(last!.t)} cy={y(last!.admitted)} r="7" fill="#39ff14" />
            <text x={PAD.left} y={CHART_H - 12} fill="#657065" fontSize="18" fontFamily="monospace">{dayLabel(first!.t)}</text>
            <text x={CHART_W - PAD.right} y={CHART_H - 12} fill="#657065" fontSize="18" fontFamily="monospace" textAnchor="end">{dayLabel(last!.t)}</text>
          </>
        ) : (
          <text x={CHART_W / 2} y={CHART_H / 2} textAnchor="middle" fill="#657065" fontSize="20" fontFamily="monospace">Awaiting the first real corpus record</text>
        )}
      </svg>
      <div style={{ display: 'flex', gap: '16px', flexWrap: 'wrap', color: '#777', fontSize: '11px', fontFamily: 'monospace', marginTop: '8px' }}>
        <span><span style={{ color: '#9ca3af' }}>━</span> recorded ({total})</span>
        <span><span style={{ color: '#39ff14' }}>━</span> admitted ({admitted})</span>
      </div>
    </div>
  )
}
