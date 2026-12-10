// ForgeClaw — Copyright (c) 2026 DeviousDevv303 (Cristian). All Rights Reserved.
// Proprietary source-available license. Commercial use requires written permission. See LICENSE.
// NEXUS page: a record-only illustration, a separate growth graph, then one unified corpus input list.
import { useCallback, useEffect, useMemo, useState } from 'react'
import { corpusRepository, type CorpusRecord, type LearningCandidate } from '../lib/corpus'
import { corpusStorageReady, getCorpusStorageStatus, safeGetItem, type CorpusStorageStatus } from '../lib/storage'
import { getFamilyCode, PUBLIC_RELAY_URL } from '../lib/publicRelay'
import { syncNexusIntake } from '../lib/nexusIntake'
import { corpusCoverage, MAX_PROMPT_LESSONS, NEXUS_MOTTO, NEXUS_PRINCIPLES, OUTCOMES, outcomeOfCandidate as outcomeOf, PROMPT_CANDIDATE_WINDOW, promptEligibleLessons, summarizeLearning, type Outcome } from '../lib/nexusLearning'
import { NEXUS_MODEL_STATE, pct } from '../lib/nexusModelState'
import { useI18n } from '../lib/i18n'
import { activeHeuristics, decide, loadDecisions, MAX_PROMPT_HEURISTICS, mineHeuristics, promptHeuristics } from '../lib/nexusHeuristics'
import { CONVERGED_BY, knowledgeOrigin, NEXUS_PHASES } from '../lib/nexusConvergence'
import { describeTaste, loadTaste, MIN_TASTE_EVENTS, resetTaste } from '../lib/nexusTaste'
import { HoldToConfirmButton } from './HoldToConfirmButton'
import { NexusGrowthGraph } from './NexusGrowthGraph'
import { NexusRecordsIllustration } from './NexusRecordsIllustration'

const OUTCOME_COLOR: Record<Outcome, string> = { verified: '#22c55e', completed: '#39ff14', attempted: '#eab308', failed: '#ef4444', blocked: '#f97316', unmeasured: '#888' }
const mono = "'Courier New', monospace"
const card: React.CSSProperties = { background: '#0d0d0d', border: '1px solid #1e1e1e', borderRadius: '8px', padding: '12px 14px' }
const heading: React.CSSProperties = { fontSize: '10px', color: '#f97316', letterSpacing: '2px', fontFamily: mono, fontWeight: 'bold', marginBottom: '8px', textTransform: 'uppercase' }
const purgeButton: React.CSSProperties = { background: 'none', border: '1px solid #3a1a1a', color: '#a55', borderRadius: '4px', padding: '4px 10px', cursor: 'pointer', fontSize: '10px', fontFamily: mono, marginBottom: '8px' }

/** The training machine's published pipeline state (GET /v1/corpus/status on the relay). */
type PipelineStatus = {
  published_at: string
  inbox_total_rows: number
  newest_admission_at: string | null
  capture_waiting: number
  current_run: { n: number; mix_rows: number | null } | null
  sources: Array<{ name: string; rows: number; updated_at: string }>
}

type CorpusInputItem =
  | { kind: 'candidate'; id: string; timestamp: string; candidate: LearningCandidate }
  | { kind: 'knowledge'; id: string; timestamp: string; knowledge: CorpusRecord }
  | { kind: 'pipeline'; id: string; timestamp: string; source: PipelineStatus['sources'][number] }

function readCandidates(): { candidates: LearningCandidate[]; promptWindow: LearningCandidate[]; stored: number } {
  const stored = corpusRepository.getCandidateCount()
  // The prompt window matches what prompt builders read; the full list comes from the full stored count.
  return { candidates: corpusRepository.listCandidates(Math.max(stored, 1)), promptWindow: corpusRepository.listCandidates(PROMPT_CANDIDATE_WINDOW), stored }
}

export function NexusLearningPanel() {
  const { t } = useI18n()
  const [{ candidates, promptWindow, stored }, setRead] = useState(readCandidates)
  const [filter, setFilter] = useState<Outcome | 'all'>('all')
  const [inputLimit, setInputLimit] = useState(60)
  const [notice, setNotice] = useState('')
  const [storageStatus, setStorageStatus] = useState<CorpusStorageStatus>(() => getCorpusStorageStatus())
  const refresh = useCallback(() => setRead(readCandidates()), [])
  useEffect(() => {
    let live = true
    void corpusStorageReady.then(() => {
      if (!live) return
      setStorageStatus(getCorpusStorageStatus())
      refresh()
    })
    return () => { live = false }
  }, [refresh])
  useEffect(() => {
    const timer = globalThis.setInterval(refresh, 5_000)
    return () => globalThis.clearInterval(timer)
  }, [refresh])
  useEffect(() => {
    let live = true
    void syncNexusIntake().then(result => { if (live && result.added + result.admitted > 0) refresh() })
    return () => { live = false }
  }, [refresh])

  const captureCredential = Boolean(getFamilyCode() || (safeGetItem('fc_relay_owner_key') || '').trim())
  const [pipeline, setPipeline] = useState<PipelineStatus | null>(null)
  const [pipelineState, setPipelineState] = useState<'loading' | 'live' | 'unavailable'>('loading')
  useEffect(() => {
    let live = true
    const load = async () => {
      try {
        const relay = (PUBLIC_RELAY_URL || '').trim().replace(/\/+$/, '')
        const credential = getFamilyCode() || (safeGetItem('fc_relay_owner_key') || '').trim()
        if (!relay || !credential) throw new Error('no relay credential on this device')
        const res = await fetch(`${relay}/v1/corpus/status`, { headers: { Authorization: `Bearer ${credential}` } })
        if (!res.ok) throw new Error(`corpus status ${res.status}`)
        const body = (await res.json()) as PipelineStatus
        if (!live) return
        if (body && typeof body.inbox_total_rows === 'number') { setPipeline(body); setPipelineState('live') } else setPipelineState('unavailable')
      } catch { if (live) setPipelineState('unavailable') }
    }
    void load()
    const timer = globalThis.setInterval(() => { void load() }, 60_000)
    return () => { live = false; globalThis.clearInterval(timer) }
  }, [])

  const summary = useMemo(() => summarizeLearning(candidates), [candidates])
  const matchedCandidates = useMemo(() => candidates.filter(c => filter === 'all' || outcomeOf(c) === filter), [candidates, filter])
  const approved = corpusRepository.getApprovedCount()
  const training = corpusRepository.getTrainingCount()
  const coverage = useMemo(() => corpusCoverage(candidates), [candidates])
  const [decisions, setDecisions] = useState(() => loadDecisions())
  const mined = useMemo(() => mineHeuristics(promptWindow), [promptWindow])
  const active = useMemo(() => promptHeuristics(decisions, promptWindow), [decisions, promptWindow])
  const allActive = useMemo(() => activeHeuristics(mineHeuristics(candidates), decisions), [candidates, decisions])
  const notInPrompt = allActive.filter(rule => !active.includes(rule)).length
  const minedByRule = useMemo(() => new Map(mined.map(h => [h.rule, h])), [mined])
  const fedBack = useMemo(() => promptEligibleLessons(summarizeLearning(promptWindow)), [promptWindow])
  const fedBackKeys = new Set(fedBack.map(l => `${l.tool}\u0000${l.pattern}`))
  const otherRecurring = summary.lessons.filter(l => !fedBackKeys.has(`${l.tool}\u0000${l.pattern}`)).length
  const converged = useMemo(() => corpusRepository.getConvergedCounts(), [candidates]) // eslint-disable-line react-hooks/exhaustive-deps
  const [knowledgeTick, setKnowledgeTick] = useState(0)
  const knowledge = useMemo(() => corpusRepository.listKnowledge(), [candidates, knowledgeTick]) // eslint-disable-line react-hooks/exhaustive-deps
  const [purgeArmed, setPurgeArmed] = useState(false)
  const [knowledgeNotice, setKnowledgeNotice] = useState('')
  const phaseCounts: Record<string, number> = {
    assumptions: fedBack.length,
    heuristics: active.length,
    first_principles: converged.first_principles ?? 0,
    extension: converged.extension ?? 0,
    convergence: Object.values(converged).reduce((a, b) => a + b, 0),
  }
  const [taste, setTaste] = useState(() => loadTaste())
  const tasteWords = useMemo(() => describeTaste(taste), [taste])

  const inputItems = useMemo<CorpusInputItem[]>(() => {
    const items: CorpusInputItem[] = []
    if (pipelineState === 'live' && pipeline) {
      for (const source of pipeline.sources) items.push({ kind: 'pipeline', id: `pipeline:${source.name}`, timestamp: source.updated_at, source })
    }
    for (const candidate of matchedCandidates) items.push({ kind: 'candidate', id: candidate.id, timestamp: candidate.timestamp, candidate })
    for (const entry of knowledge) items.push({ kind: 'knowledge', id: entry.id, timestamp: entry.timestamp, knowledge: entry })
    return items.sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp))
  }, [pipeline, pipelineState, matchedCandidates, knowledge])
  const visibleInputItems = inputItems.slice(0, inputLimit)
  const legacy = knowledge.filter(entry => knowledgeOrigin(entry).startsWith('LEGACY'))

  const reject = async (candidate: LearningCandidate) => {
    const result = await corpusRepository.rejectCandidate(candidate.id, 'rejected by the operator on the NEXUS page')
    setNotice(result ? t('nexus.rejectedNotice', { id: candidate.id.slice(0, 22) }) : t('nexus.notRejectedNotice'))
    refresh()
  }

  return (
    <div style={{ flex: 1, overflowY: 'auto', background: '#080808', padding: '12px', display: 'flex', flexDirection: 'column', gap: '12px' }} data-testid="nexus-page">
      <NexusRecordsIllustration candidates={candidates} knowledge={knowledge} />

      <section style={{ ...card, borderColor: '#263526' }} aria-label="Nexus growth graph" data-testid="nexus-growth">
        <div style={heading}>NEXUS GROWTH · RECORDED VS ADMITTED</div>
        <NexusGrowthGraph candidates={candidates} knowledge={knowledge} />
      </section>

      <section style={{ ...card, borderColor: '#2a1a05' }} aria-label="Corpus inputs" data-testid="nexus-corpus-runs">
        <div style={heading}>CORPUS · {t('nexus.candidatesTitle')} · admitted knowledge and live pipeline sources</div>
        <div style={{ color: '#777', fontSize: '11px', lineHeight: 1.6, marginBottom: '8px' }}>
          One chronological list contains the real inputs NEXUS captured or admitted. Each stored candidate appears once; no sample, placeholder, or synthesized activity is inserted. {t('nexus.admissionNote')}
        </div>
        <div data-testid="nexus-knowledge">
          <div style={{ color: '#eee', fontFamily: mono, fontSize: '12px', marginBottom: '4px' }}>
            KNOWLEDGE · what NEXUS treats as known ({knowledge.length}) · CORPUS · every run ({candidates.length.toLocaleString()} record{candidates.length === 1 ? '' : 's'} on this device)
          </div>
          <div style={{ color: '#666', fontSize: '11px', marginBottom: '8px', lineHeight: 1.6 }}>
            {candidates.length.toLocaleString()} recorded run(s) · {knowledge.length.toLocaleString()} admitted knowledge record(s) · {pipelineState === 'live' && pipeline ? `${pipeline.inbox_total_rows.toLocaleString()} live training rows` : pipelineState === 'loading' ? 'Reading the live training pipeline…' : 'Live pipeline status is not reachable from this device.'}. Only evidence-backed auto-added entries are counted as training data above.{captureCredential ? '' : ' This device has no family code or owner key, so its runs stay local.'}
          </div>
          {legacy.length > 0 && !purgeArmed && <button onClick={() => setPurgeArmed(true)} style={purgeButton}>REMOVE ALL LEGACY ({legacy.length})</button>}
          {legacy.length > 0 && purgeArmed && (
            <div role="alertdialog" aria-label="Confirm removing all legacy entries" style={{ border: '1px solid #3a1a1a', borderRadius: '6px', padding: '8px', marginBottom: '8px' }}>
              <div style={{ color: '#ddd', fontSize: '11px', marginBottom: '6px', overflowWrap: 'anywhere' }}>Remove all {legacy.length} legacy entries (admitted without review, Sep 24 – Oct 13)? This cannot be undone.</div>
              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                <button onClick={() => {
                  let removed = 0
                  for (const entry of legacy) if (corpusRepository.removeKnowledge(entry.id)) removed += 1
                  setPurgeArmed(false); setKnowledgeTick(n => n + 1); refresh()
                  setKnowledgeNotice(`Removed ${removed} of ${legacy.length} legacy entries.`)
                }} style={{ ...purgeButton, marginBottom: 0, color: '#fff', background: '#7f1d1d' }}>YES, REMOVE {legacy.length}</button>
                <button onClick={() => setPurgeArmed(false)} style={{ ...purgeButton, marginBottom: 0, color: '#aaa', borderColor: '#333' }}>CANCEL</button>
              </div>
            </div>
          )}
          {knowledgeNotice && <div role="status" style={{ color: '#22c55e', fontSize: '11px', marginBottom: '8px' }}>{knowledgeNotice}</div>}
          {notice && <div role="status" style={{ color: '#eab308', fontSize: '11px', marginBottom: '8px' }}>{notice}</div>}

          <button onClick={refresh} style={{ ...filterButtonStyle(false), marginBottom: '8px' }}>{t('nexus.refresh')}</button>

          <ul data-testid="nexus-input-list" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
            <li data-testid="nexus-corpus-live" style={{ borderTop: '1px solid #242424', padding: '8px 0', color: '#888', fontSize: '11px', lineHeight: 1.6 }}>
              <span style={{ color: '#f97316', fontFamily: mono, fontWeight: 'bold' }}>LIVE PIPELINE</span>{' · '}
              {pipelineState === 'live' && pipeline
                ? <>{pipeline.inbox_total_rows.toLocaleString()} admitted training row(s) · newest {pipeline.newest_admission_at ? new Date(pipeline.newest_admission_at).toLocaleString() : '—'}{pipeline.current_run ? ` · run ${pipeline.current_run.n} training on ${pipeline.current_run.mix_rows ?? '—'} rows` : ''} · {pipeline.capture_waiting.toLocaleString()} waiting</>
                : pipelineState === 'loading' ? 'Reading the training pipeline…' : 'Status unavailable; this does not affect local records.'}
            </li>
            {visibleInputItems.map(item => item.kind === 'pipeline' ? (
              <li key={item.id} style={inputRowStyle}>
                <div style={inputMetaStyle}>PIPELINE SOURCE · updated {new Date(item.timestamp).toLocaleString()}</div>
                <div style={{ color: '#ccc', fontSize: '12px', overflowWrap: 'anywhere' }}>{item.source.name} · {item.source.rows.toLocaleString()} rows</div>
              </li>
            ) : item.kind === 'candidate' ? (() => {
              const candidate = item.candidate
              const outcome = outcomeOf(candidate)
              const auto = candidate.metadata?.admittedBy === CONVERGED_BY
              const phaseLabel = NEXUS_PHASES.find(phase => phase.phase === candidate.metadata?.phase)?.label
              return (
                <li key={item.id} data-testid="nexus-corpus-record" style={inputRowStyle}>
                  <div style={inputMetaStyle}><span style={{ color: OUTCOME_COLOR[outcome] }}>● {outcome}</span> · {candidate.timestamp.slice(0, 16).replace('T', ' ')} · {candidate.metadata?.channel || candidate.source}{candidate.metadata?.tool ? ` · ${candidate.metadata.tool}` : ''} · {candidate.model}{auto && candidate.admissionStatus === 'approved' ? <span style={{ color: '#22c55e' }}> · AUTO-ADDED{phaseLabel ? ` · ${phaseLabel}` : ''}{candidate.metadata?.admittedAt ? ` · ${String(candidate.metadata.admittedAt).slice(0, 16).replace('T', ' ')}` : ''}</span> : null}{candidate.metadata?.run ? <span style={{ color: '#555' }}> · {candidate.metadata.run.replace(/^run-/, 'run ')}{(candidate.metadata.runs?.split(',').length ?? 0) > 1 ? ` · seen in ${candidate.metadata.runs.split(',').length} runs` : ''}</span> : null}{candidate.admissionStatus === 'rejected' ? <span style={{ color: '#777' }}> · removed</span> : null}{candidate.metadata?.flags ? <span style={{ color: '#ef4444' }}> · ⚠ {candidate.metadata.flags}</span> : null}</div>
                  <div style={{ color: '#ddd', fontSize: '12px', overflowWrap: 'anywhere' }}>{candidate.input}</div>
                  {candidate.generatedResult && <div style={{ color: '#777', fontSize: '11px', marginTop: '3px', overflowWrap: 'anywhere' }}>{candidate.generatedResult}</div>}
                  {candidate.metadata?.origin === 'external-intake' && <div style={{ color: '#555', fontSize: '10px', fontFamily: mono, overflowWrap: 'anywhere' }}>EXTERNAL INTAKE · {candidate.metadata.intakeSource} · {candidate.metadata.kind} · run {candidate.metadata.run}{candidate.metadata.link ? <> · <a href={candidate.metadata.link} target="_blank" rel="noreferrer" style={{ color: '#777' }}>provenance</a></> : candidate.metadata.provenance ? ` · ${candidate.metadata.provenance}` : ''}</div>}
                  {candidate.admissionStatus !== 'rejected' && <HoldToConfirmButton onConfirm={() => void reject(candidate)} title={auto ? 'Hold to remove this from what NEXUS knows; it will not be added again' : 'Hold to reject this candidate'} style={rowActionStyle}>{auto ? 'REMOVE' : t('nexus.reject')}</HoldToConfirmButton>}
                </li>
              )
            })() : (
              <li key={item.id} data-testid="nexus-knowledge-record" style={inputRowStyle}>
                <div style={{ ...inputMetaStyle, color: item.knowledge.metadata.admittedBy === CONVERGED_BY ? '#22c55e' : '#eab308' }}>{item.timestamp.slice(0, 16).replace('T', ' ')} · {knowledgeOrigin(item.knowledge)} · {item.knowledge.source}{item.knowledge.metadata.model ? ` · ${item.knowledge.metadata.model}` : ''}</div>
                <div style={{ color: '#ddd', fontSize: '12px', overflowWrap: 'anywhere' }}>{item.knowledge.metadata.input || 'No source input stored'}</div>
                <div style={{ color: '#888', fontSize: '11px', marginTop: '3px', overflowWrap: 'anywhere' }}>{item.knowledge.content}</div>
                <HoldToConfirmButton onConfirm={() => { if (corpusRepository.removeKnowledge(item.knowledge.id)) { setKnowledgeTick(n => n + 1); refresh() } }} title="Hold to remove this from what NEXUS knows" style={rowActionStyle}>REMOVE</HoldToConfirmButton>
              </li>
            ))}
            {visibleInputItems.length === 0 && filter !== 'all' && <li style={{ borderTop: '1px solid #242424', padding: '12px 0', color: '#666', fontSize: '12px' }}>{t('nexus.nothingRecordedWithOutcome', { outcome: filter })}</li>}
            {visibleInputItems.length === 0 && filter === 'all' && <li style={{ borderTop: '1px solid #242424', padding: '12px 0', color: '#666', fontSize: '12px' }}>{t('nexus.nothingRecorded')} No corpus input is stored on this device; the list remains empty until real records arrive.</li>}
          </ul>
          {inputItems.length > visibleInputItems.length && <button onClick={() => setInputLimit(limit => Math.min(inputItems.length, limit + 60))} style={{ ...filterButtonStyle(false), marginTop: '8px' }}>LOAD MORE · {visibleInputItems.length} OF {inputItems.length}</button>}
        </div>
      </section>

      <header style={{ ...card, borderColor: '#2a1a05' }}>
        <div style={{ fontSize: '11px', color: '#f97316', letterSpacing: '3px', fontFamily: mono, fontWeight: 'bold' }}>{t('nexus.title')}</div>
        <h2 style={{ margin: '6px 0 10px', color: '#eee', fontFamily: mono, fontSize: '20px', letterSpacing: '1px' }}>{NEXUS_MOTTO}</h2>
        <ol style={{ margin: 0, paddingLeft: '18px', color: '#999', fontSize: '12px', lineHeight: 1.7 }}>{NEXUS_PRINCIPLES.map(principle => <li key={principle}>{principle}</li>)}</ol>
      </header>

      <section style={{ ...card, borderColor: '#2a1a05' }} aria-label="The Nexus model" data-testid="nexus-model">
        <div style={heading}>THE MODEL · what ForgeClaw runs as Nexus Intelligence</div>
        <div style={{ color: '#eee', fontFamily: mono, fontSize: '13px', marginBottom: '6px', overflowWrap: 'anywhere' }}>{NEXUS_MODEL_STATE.label}</div>
        <div style={{ color: '#999', fontSize: '11px', fontFamily: mono, lineHeight: 1.7, overflowWrap: 'anywhere' }}>
          <div>{NEXUS_MODEL_STATE.parameters} parameters · {NEXUS_MODEL_STATE.contextTokens}-token window · up to {NEXUS_MODEL_STATE.maxCalls} tool calls per answer · trained from scratch</div>
          <div>checkpoint sha256 {NEXUS_MODEL_STATE.sha256.slice(0, 16)}…</div>
          <div data-testid="nexus-model-graded">graded {NEXUS_MODEL_STATE.graded.on}: {NEXUS_MODEL_STATE.graded.verdict} · gate {NEXUS_MODEL_STATE.graded.gate}</div>
          <div>v1 {NEXUS_MODEL_STATE.graded.v1.hits}/{NEXUS_MODEL_STATE.graded.v1.n} ({pct(NEXUS_MODEL_STATE.graded.v1)}) · domains {NEXUS_MODEL_STATE.graded.domains.hits}/{NEXUS_MODEL_STATE.graded.domains.n} ({pct(NEXUS_MODEL_STATE.graded.domains)}) · closed loop {NEXUS_MODEL_STATE.graded.closedLoop.hits}/{NEXUS_MODEL_STATE.graded.closedLoop.n} · fabrication {NEXUS_MODEL_STATE.graded.fabrication}</div>
        </div>
        <div style={{ color: '#555', fontSize: '10px', marginTop: '8px', lineHeight: 1.6 }}>From {NEXUS_MODEL_STATE.graded.source}. This is the checkpoint the app serves; later training runs are not shown until one replaces it. The live pipeline status above reports the corpus the runs train on; all other counts here come from records in this browser.</div>
      </section>

      <section aria-label="Evidence totals" style={{ ...card, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: '10px' }}>
        <div data-testid="nexus-recorded"><div style={heading}>{t('nexus.recorded')}</div><div style={{ color: '#eee', fontSize: '22px', fontFamily: mono }}>{summary.total}</div></div>
        {OUTCOMES.map(outcome => <button key={outcome} onClick={() => { setFilter(filter === outcome ? 'all' : outcome); setInputLimit(60) }} style={{ ...card, textAlign: 'left', cursor: 'pointer', borderColor: filter === outcome ? OUTCOME_COLOR[outcome] : '#1e1e1e' }} aria-pressed={filter === outcome}><div style={{ ...heading, color: OUTCOME_COLOR[outcome] }}>{outcome}</div><div style={{ color: '#eee', fontSize: '22px', fontFamily: mono }}>{summary.byOutcome[outcome]}</div></button>)}
        <div style={card}><div style={heading}>{t('nexus.failureRate')}</div><div style={{ color: summary.failureRate > 0.3 ? '#ef4444' : '#39ff14', fontSize: '22px', fontFamily: mono }}>{Math.round(summary.failureRate * 100)}%</div></div>
        <div style={card}><div style={heading}>{t('nexus.admitted')}</div><div style={{ color: '#eee', fontSize: '22px', fontFamily: mono }}>{approved}</div></div>
      </section>

      <div data-testid="nexus-stored-note" style={{ color: '#555', fontSize: '10px', fontFamily: mono, lineHeight: 1.6 }}>Counted from the {summary.total.toLocaleString()} record(s) stored in this browser now{stored !== summary.total ? ` (${stored.toLocaleString()} indexed; ${(stored - summary.total).toLocaleString()} could not be read)` : ''}. Backend: {storageStatus.backend === 'indexeddb' ? 'IndexedDB' : 'localStorage fallback'} · migration: {storageStatus.migration}. When storage fills, the oldest records without evidence are removed, so these are not all-time totals.</div>
      {storageStatus.migration === 'failed' && <div role="alert" data-testid="nexus-storage-migration-error" style={{ ...card, borderColor: '#7f1d1d', color: '#fca5a5', fontFamily: mono, fontSize: '11px' }}>Corpus storage migration was not verified; legacy records were kept intact. No partial move is being presented as complete. {storageStatus.error ? `Reason: ${storageStatus.error}` : ''}</div>}

      <section style={card} data-testid="nexus-llm-road">
        <div style={heading}>EVIDENCE-BACKED KNOWLEDGE · IN THIS BROWSER</div>
        <div style={{ color: '#eee', fontFamily: mono, fontSize: '13px', marginBottom: '6px' }}>{training.toLocaleString()} evidence-backed knowledge record{training === 1 ? '' : 's'}</div>
        <div style={{ color: '#888', fontSize: '11px', lineHeight: 1.6 }}>{coverage.awaitingEvidence.toLocaleString()} record(s) with no evidence yet · stored candidate data covers {coverage.toolCoverage} recorded tool(s) · {approved.toLocaleString()} admitted in all, counting entries admitted other ways</div>
      </section>

      <section style={card} aria-label="Five-phase learning loop" data-testid="nexus-phases">
        <div style={heading}>THE LOOP · what NEXUS has learned, by phase · no approval needed</div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(110px, 1fr))', gap: '8px', marginTop: '6px' }}>{NEXUS_PHASES.map(phase => <div key={phase.phase} style={{ border: '1px solid #1e1e1e', borderRadius: '6px', padding: '6px 8px', minWidth: 0 }}><div style={{ color: '#f97316', fontSize: '10px', fontFamily: mono, overflowWrap: 'anywhere' }}>{phase.icon} {phase.label.toUpperCase()}</div><div style={{ color: '#eee', fontSize: '18px', fontFamily: mono }}>{phaseCounts[phase.phase]}</div></div>)}</div>
        <div style={{ color: '#666', fontSize: '10px', marginTop: '6px', lineHeight: 1.6 }}>Assumptions counts prompt-eligible recurring failures · Heuristics counts active owner rules · First Principles and Extension count auto-added knowledge by phase · Convergence counts all auto-added knowledge. Visitors&apos; input never converges.</div>
      </section>

      <section style={card} aria-label="Your taste" data-testid="nexus-taste">
        <div style={heading}>YOUR TASTE · learned from your 🔥 👍 👎</div>
        <div style={{ color: '#666', fontSize: '11px', marginBottom: '8px' }}>React to any picture in the chat and NEXUS learns how you like things to look: brightness, contrast, color, warmth. It then steers the images it generates for you. Measured in this browser; nothing to set up or run.</div>
        <div style={{ color: '#eee', fontFamily: mono, fontSize: '13px', marginBottom: '6px' }}>{taste.liked.n} liked · {taste.disliked.n} disliked{taste.liked.n < MIN_TASTE_EVENTS ? ` · ${MIN_TASTE_EVENTS - taste.liked.n} more liked to start steering` : ''}</div>
        <div style={{ height: '6px', background: '#1a1a1a', borderRadius: '3px', overflow: 'hidden', marginBottom: '8px' }} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(tasteWords.confidence * 100)}><div style={{ width: `${Math.round(tasteWords.confidence * 100)}%`, height: '100%', background: '#f97316' }} /></div>
        {tasteWords.traits.length > 0 && <div style={{ color: '#22c55e', fontSize: '12px', marginBottom: '4px' }}>You like: {tasteWords.traits.join(', ')}</div>}
        {tasteWords.avoid.length > 0 && <div style={{ color: '#ef4444', fontSize: '12px', marginBottom: '4px' }}>You avoid: {tasteWords.avoid.join(', ')}</div>}
        {Object.keys(taste.palette).length > 0 && <div style={{ display: 'flex', gap: '4px', flexWrap: 'wrap', margin: '6px 0' }} aria-label="Colors you like">{Object.entries(taste.palette).slice(0, 8).map(([hex]) => <span key={hex} title={hex} style={{ width: '22px', height: '22px', borderRadius: '4px', background: hex, border: '1px solid #222' }} />)}</div>}
        {(taste.liked.n > 0 || taste.disliked.n > 0) && <HoldToConfirmButton onConfirm={() => setTaste(resetTaste())} title="Hold to reset your taste profile" style={purgeButton}>RESET TASTE</HoldToConfirmButton>}
      </section>

      <section style={card} aria-label="Your heuristics" data-testid="nexus-heuristics">
        <div style={heading}>YOUR HEURISTICS · mined from what you type</div>
        <div style={{ color: '#666', fontSize: '11px', marginBottom: '8px' }}>Rules you state (&quot;always…&quot;, &quot;never…&quot;, &quot;make sure…&quot;, &quot;I want…&quot;, &quot;if… then…&quot;, or &quot;rule: …&quot;) that you repeat, or mark explicitly. They are given to every model as soon as NEXUS finds them; remove any you don&apos;t mean. Visitors&apos; input is never mined.</div>
        {active.length === 0 ? <div style={{ color: '#555', fontSize: '12px' }}>No heuristics yet. State a rule twice, or start a line with &quot;rule:&quot;.</div> : <div aria-label="Active heuristics"><div style={{ color: '#22c55e', fontSize: '10px', fontFamily: mono, letterSpacing: '0.5px' }}>✓ ACTIVE · given to every model ({active.length}) · saved in this browser</div><ul style={{ margin: '4px 0 0', paddingLeft: '18px', color: '#22c55e', fontSize: '12px', lineHeight: 1.7 }}>{active.map(rule => { const minedRule = minedByRule.get(rule); return <li key={rule} style={{ overflowWrap: 'anywhere' }}>{rule}{minedRule ? <span style={{ color: '#555', fontSize: '10px', fontFamily: mono }}> · {minedRule.explicit ? 'explicit · ' : ''}said {minedRule.count}×</span> : null}{' '}<button onClick={() => setDecisions(decide(rule, 'reject'))} title="Stop giving this rule to the models" style={{ background: 'none', border: 'none', color: '#555', cursor: 'pointer', fontSize: '10px', fontFamily: mono }}>remove</button></li> })}</ul></div>}
        {notInPrompt > 0 && <div data-testid="nexus-heuristics-outside" style={{ color: '#888', fontSize: '11px', marginTop: '6px' }}>{notInPrompt} more rule(s) are in older records and are NOT given to the models: a prompt reads the newest {PROMPT_CANDIDATE_WINDOW} records and carries at most {MAX_PROMPT_HEURISTICS} rules. Start a line with &quot;rule:&quot; to state one again.</div>}
      </section>

      <section style={card} aria-label="Lessons">
        <div style={heading}>{t('nexus.lessonsTitle')}</div>
        {fedBack.length === 0 ? <div style={{ color: '#555', fontSize: '12px' }}>{t('nexus.noLessons')}</div> : <ul style={{ margin: 0, paddingLeft: '18px', color: '#ccc', fontSize: '12px', lineHeight: 1.7 }}>{fedBack.map(lesson => <li key={`${lesson.tool}${lesson.pattern}`}><b style={{ color: '#f97316' }}>{lesson.tool}</b> ×{lesson.ownerCount}: <span style={{ fontFamily: mono }}>{lesson.pattern}</span> <span style={{ color: '#555' }}>(last {lesson.lastSeen.slice(0, 10)})</span></li>)}</ul>}
        <div data-testid="nexus-lessons-note" style={{ color: '#666', fontSize: '10px', marginTop: '6px', lineHeight: 1.6 }}>Counted from your own runs in the newest {PROMPT_CANDIDATE_WINDOW} records, which is what a prompt reads. A model sees a lesson only when that tool is offered, at most {MAX_PROMPT_LESSONS} per turn.{otherRecurring > 0 ? ` ${otherRecurring} other recurring failure(s) are recorded but not fed back (visitors' runs, or older than that window).` : ''}</div>
      </section>

      <section style={card} aria-label="Tool reliability">
        <div style={heading}>{t('nexus.toolsTitle')}</div>
        {summary.tools.length === 0 ? <div style={{ color: '#555', fontSize: '12px' }}>{t('nexus.noTools')}</div> : <div style={{ overflowX: 'auto' }} data-testid="nexus-tools-scroll"><table style={{ width: '100%', minWidth: '400px', borderCollapse: 'collapse', fontSize: '12px', fontFamily: mono, color: '#bbb' }}><thead><tr style={{ color: '#666', textAlign: 'left' }}><th>{t('nexus.colTool')}</th><th>{t('nexus.colRuns')}</th><th>{t('nexus.colOk')}</th><th>{t('nexus.colAttempted')}</th><th>{t('nexus.colFailed')}</th><th>{t('nexus.colBlocked')}</th><th>UNMEASURED</th><th>{t('nexus.colReliability')}</th></tr></thead><tbody>{summary.tools.slice(0, 20).map(tool => <tr key={tool.tool} style={{ borderTop: '1px solid #161616' }}><td style={{ padding: '4px 0' }}>{tool.tool}</td><td>{tool.total}</td><td>{tool.completed}</td><td>{tool.attempted}</td><td>{tool.failed}</td><td>{tool.blocked}</td><td>{tool.unmeasured}</td><td style={{ color: tool.reliability >= 0.8 ? '#39ff14' : tool.reliability >= 0.5 ? '#eab308' : '#ef4444' }}>{Math.round(tool.reliability * 100)}%</td></tr>)}</tbody></table></div>}
      </section>
    </div>
  )
}

function filterButtonStyle(active: boolean, color = '#555'): React.CSSProperties {
  return { background: active ? '#1b241b' : 'transparent', border: `1px solid ${active ? color : '#292929'}`, color: active ? color : '#777', borderRadius: '4px', padding: '4px 7px', cursor: 'pointer', fontSize: '9px', fontFamily: mono, fontWeight: 'bold' }
}

const inputRowStyle: React.CSSProperties = { borderTop: '1px solid #242424', padding: '8px 0', minWidth: 0, overflowWrap: 'anywhere' }
const inputMetaStyle: React.CSSProperties = { color: '#777', fontSize: '10px', fontFamily: mono, lineHeight: 1.6, overflowWrap: 'anywhere' }
const rowActionStyle: React.CSSProperties = { background: 'none', border: '1px solid #3a1a1a', color: '#a55', borderRadius: '4px', padding: '3px 8px', cursor: 'pointer', fontSize: '10px', fontFamily: mono, marginTop: '4px' }
