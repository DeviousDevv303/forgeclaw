// ForgeClaw — Copyright (c) 2026 DeviousDevv303 (Cristian). All Rights Reserved.
// Nexus record field: every visible mark corresponds to one stored candidate or admitted knowledge record.
import { useMemo } from 'react'
import type { CorpusRecord, LearningCandidate } from '../lib/corpus'

const WIDTH = 960
const HEIGHT = 320
const PAD = { left: 34, right: 34 }
const MAX_MARKS = 500

type RecordMark = {
  id: string
  timestamp: string
  epoch: number
  kind: 'candidate' | 'knowledge'
  status: string
}

function laneY(mark: RecordMark): number {
  if (mark.kind === 'knowledge') return 236
  if (mark.status === 'approved') return 102
  if (mark.status === 'rejected') return 160
  if (mark.status === 'raw') return 190
  return 132
}

function color(mark: RecordMark): string {
  if (mark.kind === 'knowledge') return '#39ff14'
  if (mark.status === 'approved') return '#22c55e'
  if (mark.status === 'rejected') return '#ef4444'
  if (mark.status === 'candidate') return '#eab308'
  return '#888'
}

export function NexusRecordsIllustration({ candidates, knowledge }: { candidates: LearningCandidate[]; knowledge: readonly CorpusRecord[] }) {
  const marks = useMemo(() => {
    const raw: RecordMark[] = [
      ...candidates.map(record => ({
        id: record.id,
        timestamp: record.timestamp,
        epoch: Date.parse(record.timestamp),
        kind: 'candidate' as const,
        status: record.admissionStatus,
      })),
      ...knowledge.map(record => {
        const admittedAt = Date.parse(String(record.metadata?.admittedAt ?? ''))
        const ownTimestamp = Date.parse(record.timestamp)
        const epoch = Number.isFinite(admittedAt) ? admittedAt : ownTimestamp
        return {
          id: record.id,
          timestamp: Number.isFinite(epoch) ? new Date(epoch).toISOString() : record.timestamp,
          epoch,
          kind: 'knowledge' as const,
          status: record.admissionStatus,
        }
      }),
    ]
    return raw.filter(mark => Number.isFinite(mark.epoch)).sort((a, b) => a.epoch - b.epoch || a.id.localeCompare(b.id))
  }, [candidates, knowledge])

  const visible = marks.slice(-MAX_MARKS)
  const firstTime = visible[0]?.epoch ?? 0
  const lastTime = visible.at(-1)?.epoch ?? 0
  const span = Math.max(lastTime - firstTime, 1)
  const xAt = (mark: RecordMark, index: number) => visible.length === 1
    ? WIDTH / 2
    : PAD.left + ((mark.epoch - firstTime) / span) * (WIDTH - PAD.left - PAD.right) + ((index % 5) - 2) * 2
  const status = marks.length === 0
    ? 'No stored records yet — this field stays empty until NEXUS has real records to show.'
    : `${candidates.length.toLocaleString()} recorded candidates · ${knowledge.length.toLocaleString()} admitted knowledge records`

  return (
    <section
      aria-label="Nexus record illustration"
      data-testid="nexus-record-illustration"
      data-record-count={marks.length}
      style={{ ...cardStyle, borderColor: '#18351d', background: 'radial-gradient(ellipse at 50% 35%, #0e1a10 0%, #0a0d0a 68%, #080808 100%)' }}
    >
      <div style={{ fontSize: '10px', color: '#39ff14', letterSpacing: '2px', fontFamily: mono, fontWeight: 'bold' }}>NEXUS · RECORD FIELD</div>
      <div style={{ color: '#bbb', fontFamily: mono, fontSize: '18px', lineHeight: 1.35, margin: '7px 0 4px' }}>Every mark has a record.</div>
      <div style={{ color: '#777', fontSize: '11px', lineHeight: 1.6, marginBottom: '8px' }}>{status}{marks.length > MAX_MARKS ? ` · showing the latest ${MAX_MARKS.toLocaleString()}` : ''}</div>
      <svg
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        preserveAspectRatio="none"
        style={{ display: 'block', width: '100%', height: '220px', border: '1px solid #1a291b', borderRadius: '7px', background: 'rgba(5, 10, 6, 0.7)' }}
        role="img"
        aria-label={`Record field with ${candidates.length} candidates and ${knowledge.length} admitted knowledge records; each dot is a stored record`}
        data-testid="nexus-record-field"
      >
        <line x1="24" y1="72" x2="936" y2="72" stroke="#1c2b1d" strokeWidth="1" />
        <line x1="24" y1="132" x2="936" y2="132" stroke="#1c2b1d" strokeWidth="1" />
        <line x1="24" y1="192" x2="936" y2="192" stroke="#1c2b1d" strokeWidth="1" />
        <line x1="24" y1="264" x2="936" y2="264" stroke="#1c2b1d" strokeWidth="1" />
        <text x="30" y="30" fill="#59665a" fontSize="14" fontFamily="monospace">RECORDED</text>
        <text x="30" y="286" fill="#59665a" fontSize="14" fontFamily="monospace">ADMITTED</text>
        {visible.map((mark, index) => (
          <circle
            key={`${mark.kind}:${mark.id}`}
            cx={xAt(mark, index)}
            cy={laneY(mark)}
            r={mark.kind === 'knowledge' ? 8 : 6}
            fill={color(mark)}
            fillOpacity={mark.kind === 'knowledge' ? 0.92 : 0.78}
            stroke="#d9f99d"
            strokeOpacity="0.28"
            strokeWidth="2"
            data-testid="nexus-record-node"
            data-record-id={mark.id}
            data-record-kind={mark.kind}
          >
            <title>{`${mark.kind} · ${mark.id} · ${mark.timestamp} · ${mark.status}`}</title>
          </circle>
        ))}
        {marks.length === 0 && <text x={WIDTH / 2} y={170} textAnchor="middle" fill="#5e6b5f" fontSize="18" fontFamily="monospace">Awaiting real records</text>}
      </svg>
      <div style={{ display: 'flex', gap: '14px', flexWrap: 'wrap', color: '#666', fontSize: '10px', fontFamily: mono, marginTop: '8px' }}>
        <span><span style={{ color: '#eab308' }}>●</span> candidate records</span>
        <span><span style={{ color: '#39ff14' }}>●</span> admitted knowledge records</span>
      </div>
    </section>
  )
}

const mono = "'Courier New', monospace"
const cardStyle: React.CSSProperties = { background: '#0d0d0d', border: '1px solid #1e1e1e', borderRadius: '8px', padding: '12px 14px' }
