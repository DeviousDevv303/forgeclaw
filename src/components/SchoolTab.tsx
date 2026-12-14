// ForgeClaw — School tab (2026-12-10). Practice cards for the kids: Layla (1st grade), Giselle (4th grade) and Papas (4th grade, added 2026-12-13).
// "Who's playing?" is asked once per device (fc_school_profile). Big tap-to-answer cards, instant friendly
// feedback, per-kid per-subject adaptive level, and a Progress view for the owner. Everything stays on the device.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { applyAnswer, hasContent, maxLevelFor, nextQuestion } from '../lib/school/engine'
import { loadPacks } from '../lib/school/packs'
import { loadProfile, ROSTER, saveProfile } from '../lib/school/profile'
import { getStats, loadBook, percentCorrect, saveBook, withStats, type StatsBook } from '../lib/school/stats'
import { nowMs, speakable } from '../lib/school/util'
import { SUBJECT_ICONS, SUBJECT_LABELS, SUBJECTS, type Player, type Question, type RNG, type Subject } from '../lib/school/types'

const CORRECT_LINES = ['Great job!', 'You got it!', 'Awesome!', 'Nice thinking!', 'Super!', 'Yes! Way to go!']
const TRY_LINES = ['Good try!', 'Nice try!', 'So close!', 'Keep going!']

const RECENT_MEMORY = 8

function speak(q: Question) {
  try {
    const synth = window.speechSynthesis
    if (!synth) return
    synth.cancel()
    const words = `${speakable(q.prompt)}. ${q.options.map((o, i) => `${'ABCD'[i]}: ${speakable(o)}`).join('. ')}`
    synth.speak(new SpeechSynthesisUtterance(words))
  } catch { /* read-aloud is a nicety; the question is still on screen */ }
}

function canSpeak(): boolean {
  try { return typeof window !== 'undefined' && !!window.speechSynthesis && typeof SpeechSynthesisUtterance !== 'undefined' } catch { return false }
}

function formatPlayed(ms: number): string {
  if (!ms) return 'not yet'
  return new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}

const SCHOOL_CSS = `
  .sc-root > * { flex-shrink: 0; }
  /* Short phones (iPhone SE in Safari): tighter cards so the question and its answers fit one screen. */
  @media (max-height: 720px) {
    .sc-root { gap: 8px !important; }
    .sc-title { display: none !important; }
    .sc-card { min-height: 72px !important; padding: 4px !important; }
    .sc-card-icon { font-size: 24px !important; }
    .sc-qcard { padding: 8px 52px 8px 12px !important; }
    .sc-opt { min-height: 54px !important; padding: 6px 12px !important; font-size: 20px !important; }
    .sc-next { min-height: 52px !important; }
  }
`

const btn: React.CSSProperties = { fontFamily: 'monospace', cursor: 'pointer', touchAction: 'manipulation', WebkitTapHighlightColor: 'transparent' }

export default function SchoolTab({ rng = Math.random }: { rng?: RNG }) {
  const [player, setPlayer] = useState<Player | null>(() => loadProfile())
  const [switching, setSwitching] = useState(false)
  const [view, setView] = useState<'subjects' | 'practice' | 'progress'>('subjects')
  const [subject, setSubject] = useState<Subject>('math')
  const [question, setQuestion] = useState<Question | null>(null)
  const [picked, setPicked] = useState<number | null>(null)
  const [feedback, setFeedback] = useState<{ ok: boolean; line: string; levelUp: boolean } | null>(null)
  const [book, setBook] = useState<StatsBook>(() => loadBook())
  const [saveFailed, setSaveFailed] = useState(false)
  const recent = useRef<string[]>([])
  const rootRef = useRef<HTMLDivElement>(null)
  const nextRef = useRef<HTMLButtonElement>(null)
  const loaded = useMemo(() => loadPacks(), [])

  const commit = useCallback((next: StatsBook) => {
    setBook(next)
    setSaveFailed(!saveBook(next))
  }, [])

  const choosePlayer = (p: Player) => {
    if (!saveProfile(p.id)) setSaveFailed(true)
    setPlayer(p)
    setSwitching(false)
    setView('subjects')
    setQuestion(null)
  }

  const ask = useCallback((p: Player, s: Subject, level: number) => {
    const q = nextQuestion(p.grade, s, level, rng, recent.current, loaded)
    setQuestion(q)
    setPicked(null)
    setFeedback(null)
    rootRef.current?.scrollTo?.({ top: 0 })
    if (q) recent.current = [...recent.current, q.id].slice(-RECENT_MEMORY)
  }, [rng, loaded])

  const start = (p: Player, s: Subject) => {
    const stats = getStats(book, p.id, s)
    commit(withStats(book, p.id, s, { ...stats, sessions: stats.sessions + 1, lastPlayed: nowMs() }))
    setSubject(s)
    recent.current = []
    setView('practice')
    ask(p, s, stats.level)
  }

  const answer = (p: Player, i: number) => {
    if (!question || picked !== null) return
    const ok = i === question.answer
    const { stats, change } = applyAnswer(getStats(book, p.id, subject), ok, maxLevelFor(p.grade, subject, loaded), nowMs())
    commit(withStats(book, p.id, subject, stats))
    setPicked(i)
    const pool = ok ? CORRECT_LINES : TRY_LINES
    setFeedback({ ok, line: pool[Math.floor(rng() * pool.length)], levelUp: change === 'up' })
  }

  useEffect(() => { if (picked !== null) nextRef.current?.scrollIntoView?.({ block: 'nearest' }) }, [picked])

  const root: React.CSSProperties = { flex: 1, minHeight: 0, overflowY: 'auto', overscrollBehavior: 'contain', padding: '8px 2px 16px', display: 'flex', flexDirection: 'column', gap: '12px' }

  // ── Who's playing? (first open, or after "switch player") ──
  if (!player || switching) {
    return (
      <div data-testid="school-tab" className="sc-root" ref={rootRef} style={root}>
        <style>{SCHOOL_CSS}</style>
        <h2 style={{ margin: '8px 0 0', color: '#34d399', fontFamily: 'monospace', fontSize: '24px', textAlign: 'center' }}>Who’s playing?</h2>
        {ROSTER.map(p => (
          <button key={p.id} type="button" onClick={() => choosePlayer(p)} aria-label={`${p.name}, ${p.gradeLabel}`}
            style={{ ...btn, minHeight: '96px', borderRadius: '16px', border: `3px solid ${player?.id === p.id ? '#facc15' : '#34d399'}`, background: 'rgba(52,211,153,0.10)', color: '#ecfdf5', fontSize: '30px', fontWeight: 'bold', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '4px' }}>
            <span>{p.name}</span>
            <span style={{ fontSize: '16px', color: '#a7f3d0', fontWeight: 'normal' }}>{p.gradeLabel}</span>
          </button>
        ))}
        {switching && player && (
          <button type="button" onClick={() => setSwitching(false)} style={{ ...btn, minHeight: '44px', background: 'none', border: '1px solid #333', color: '#9ca3af', borderRadius: '10px', fontSize: '14px' }}>Cancel</button>
        )}
        {saveFailed && <p role="alert" style={{ color: '#fbbf24', fontFamily: 'monospace', fontSize: '12px', margin: 0 }}>This device would not save the choice, so it will ask again next time.</p>}
      </div>
    )
  }

  const big = player.grade === 1
  const header = (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px' }}>
      {view === 'subjects'
        ? <span style={{ width: '1px' }} />
        : <button type="button" onClick={() => setView('subjects')} aria-label="Back to subjects" style={{ ...btn, minHeight: '44px', padding: '0 12px', background: 'rgba(255,255,255,0.06)', border: '1px solid #444', borderRadius: '10px', color: '#e5e5e5', fontSize: '16px' }}>‹ Back</button>}
      <button type="button" onClick={() => setView('progress')} aria-label={`${player.name}: see progress`}
        style={{ ...btn, minHeight: '44px', padding: '0 12px', background: 'rgba(250,204,21,0.12)', border: '2px solid #facc15', borderRadius: '22px', color: '#fde68a', fontSize: '18px', fontWeight: 'bold' }}>
        📊 {player.name}
      </button>
      <button type="button" onClick={() => setSwitching(true)} style={{ ...btn, minHeight: '32px', padding: '0 4px', whiteSpace: 'nowrap', background: 'none', border: 'none', color: '#6b7280', fontSize: '11px', textDecoration: 'underline' }}>switch player</button>
    </div>
  )

  // ── Progress ──
  if (view === 'progress') {
    const rows = SUBJECTS.map(s => ({ s, st: getStats(book, player.id, s), max: maxLevelFor(player.grade, s, loaded) }))
    const total = rows.reduce((a, r) => ({ answered: a.answered + r.st.answered, correct: a.correct + r.st.correct }), { answered: 0, correct: 0 })
    return (
      <div data-testid="school-tab" className="sc-root" ref={rootRef} style={root}>
        <style>{SCHOOL_CSS}</style>
        {header}
        <h2 style={{ margin: 0, color: '#fde68a', fontFamily: 'monospace', fontSize: '20px' }}>{player.name} · {player.gradeLabel}</h2>
        <p style={{ margin: 0, color: '#9ca3af', fontFamily: 'monospace', fontSize: '12px' }}>
          {total.answered === 0 ? 'No questions answered yet.' : `${total.correct} of ${total.answered} right overall (${Math.round((total.correct / total.answered) * 100)}%).`}
        </p>
        {rows.map(({ s, st, max }) => (
          <section key={s} aria-label={`${SUBJECT_LABELS[s]} progress`} style={{ border: '1px solid #2a2a2a', borderRadius: '12px', padding: '10px 12px', background: 'rgba(0,0,0,0.35)', fontFamily: 'monospace' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: '8px' }}>
              <strong style={{ color: '#ecfdf5', fontSize: '15px' }}>{SUBJECT_ICONS[s]} {SUBJECT_LABELS[s]}</strong>
              <span style={{ color: '#34d399', fontSize: '14px' }}>{st.answered === 0 ? '—' : `${percentCorrect(st)}%`}</span>
            </div>
            <div style={{ color: '#d1d5db', fontSize: '13px', margin: '4px 0' }}>Level {st.level} of {max}</div>
            <div role="presentation" style={{ height: '8px', background: '#1f2937', borderRadius: '4px', overflow: 'hidden' }}>
              <div style={{ width: `${Math.round((st.level / max) * 100)}%`, height: '100%', background: '#34d399' }} />
            </div>
            <div style={{ color: '#9ca3af', fontSize: '11px', marginTop: '6px', lineHeight: 1.6 }}>
              {st.correct}/{st.answered} right · best streak {st.bestStreak} · {st.sessions} {st.sessions === 1 ? 'session' : 'sessions'} · last played {formatPlayed(st.lastPlayed)}
            </div>
          </section>
        ))}
        {loaded.rejected.length > 0 && (
          <p style={{ margin: 0, color: '#fbbf24', fontFamily: 'monospace', fontSize: '11px' }} title={loaded.rejected.join('\n')}>
            {loaded.rejected.length} content item{loaded.rejected.length === 1 ? '' : 's'} skipped (invalid): {loaded.rejected.slice(0, 2).join('; ')}{loaded.rejected.length > 2 ? '…' : ''}
          </p>
        )}
        {saveFailed && <p role="alert" style={{ color: '#fbbf24', fontFamily: 'monospace', fontSize: '12px', margin: 0 }}>This device is not saving progress right now.</p>}
      </div>
    )
  }

  // ── Practice ──
  if (view === 'practice') {
    const st = getStats(book, player.id, subject)
    return (
      <div data-testid="school-tab" className="sc-root" ref={rootRef} style={root}>
        <style>{SCHOOL_CSS}</style>
        {header}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontFamily: 'monospace', color: '#a7f3d0', fontSize: '14px' }}>
          <span>{SUBJECT_ICONS[subject]} {SUBJECT_LABELS[subject]}</span>
          <span aria-label={`Level ${st.level}, streak ${st.streak}`}>Level {st.level} · 🔥 {st.streak}</span>
        </div>
        {question ? (
          <>
            <div className="sc-qcard" style={{ position: 'relative', border: '2px solid #1f6f54', borderRadius: '16px', padding: canSpeak() ? '14px 54px 14px 14px' : '14px', background: 'rgba(0,0,0,0.45)', textAlign: 'center' }}>
              {question.visual && <div aria-hidden="true" style={{ fontSize: big ? '34px' : '28px', lineHeight: 1.4, wordBreak: 'break-word', marginBottom: '6px' }}>{question.visual}</div>}
              <p data-testid="school-prompt" style={{ margin: 0, color: '#f9fafb', fontFamily: 'monospace', fontSize: big ? '24px' : '20px', lineHeight: 1.35, overflowWrap: 'anywhere' }}>{question.prompt}</p>
              {canSpeak() && (
                <button type="button" onClick={() => speak(question)} aria-label="Read the question out loud" style={{ ...btn, position: 'absolute', top: '6px', right: '6px', minHeight: '44px', minWidth: '44px', background: 'rgba(0,0,0,0.4)', border: '1px solid #444', borderRadius: '22px', color: '#e5e5e5', fontSize: '20px' }}>🔊</button>
              )}
            </div>
            <div role="group" aria-label="Answers" style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
              {question.options.map((opt, i) => {
                const isPicked = picked === i
                const isRight = picked !== null && i === question.answer
                const wrongPick = isPicked && !isRight
                return (
                  <button key={`${question.id}-${i}`} className="sc-opt" type="button" disabled={picked !== null} onClick={() => answer(player, i)}
                    style={{ ...btn, minHeight: big ? '68px' : '60px', padding: '10px 14px', borderRadius: '14px', fontSize: big ? '24px' : '19px', fontWeight: 'bold', overflowWrap: 'anywhere', textAlign: 'center',
                      border: `3px solid ${isRight ? '#22c55e' : wrongPick ? '#f59e0b' : '#34d399'}`,
                      background: isRight ? 'rgba(34,197,94,0.25)' : wrongPick ? 'rgba(245,158,11,0.18)' : 'rgba(52,211,153,0.08)',
                      color: '#f9fafb', opacity: picked !== null && !isRight && !wrongPick ? 0.45 : 1 }}>
                    {isRight ? '✓ ' : wrongPick ? '✗ ' : ''}{opt}
                  </button>
                )
              })}
            </div>
            <div aria-live="polite" style={{ minHeight: '24px', fontFamily: 'monospace', textAlign: 'center' }}>
              {feedback && (
                <>
                  <div style={{ fontSize: big ? '24px' : '20px', fontWeight: 'bold', color: feedback.ok ? '#4ade80' : '#fbbf24' }}>
                    {feedback.ok ? '🎉' : '💪'} {feedback.line}
                  </div>
                  {!feedback.ok && <div style={{ color: '#e5e5e5', fontSize: big ? '20px' : '16px', marginTop: '4px' }}>The answer is <strong>{question.options[question.answer]}</strong>.</div>}
                  {question.explain && <div style={{ color: '#9ca3af', fontSize: '14px', marginTop: '4px' }}>{question.explain}</div>}
                  {feedback.levelUp && <div style={{ color: '#facc15', fontSize: big ? '22px' : '18px', fontWeight: 'bold', marginTop: '6px' }}>⭐ Level up! You’re on level {st.level}!</div>}
                </>
              )}
            </div>
            {picked !== null && (
              <button type="button" ref={nextRef} className="sc-next" onClick={() => ask(player, subject, st.level)} style={{ ...btn, minHeight: '60px', borderRadius: '14px', border: '3px solid #facc15', background: 'rgba(250,204,21,0.15)', color: '#fef3c7', fontSize: big ? '24px' : '20px', fontWeight: 'bold' }}>Next ›</button>
            )}
          </>
        ) : (
          <p style={{ color: '#9ca3af', fontFamily: 'monospace', textAlign: 'center' }}>No questions for this subject yet — check back soon!</p>
        )}
        {saveFailed && <p role="alert" style={{ color: '#fbbf24', fontFamily: 'monospace', fontSize: '12px', margin: 0 }}>This device is not saving progress right now.</p>}
      </div>
    )
  }

  // ── Subjects ──
  return (
    <div data-testid="school-tab" className="sc-root" ref={rootRef} style={root}>
        <style>{SCHOOL_CSS}</style>
      {header}
      <h2 className="sc-title" style={{ margin: 0, color: '#ecfdf5', fontFamily: 'monospace', fontSize: big ? '24px' : '20px', textAlign: 'center' }}>Hi {player.name}! Pick one</h2>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '10px' }}>
        {SUBJECTS.map(s => {
          const st = getStats(book, player.id, s)
          const ready = hasContent(player.grade, s, loaded)
          return (
            <button key={s} className="sc-card" type="button" disabled={!ready} onClick={() => start(player, s)} aria-label={`${SUBJECT_LABELS[s]}${ready ? `, level ${st.level}` : ', coming soon'}`}
              style={{ ...btn, minHeight: big ? '96px' : '84px', borderRadius: '16px', border: '3px solid #34d399', background: 'rgba(52,211,153,0.10)', color: '#ecfdf5', opacity: ready ? 1 : 0.4,
                display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '2px', padding: '8px' }}>
              <span aria-hidden="true" className="sc-card-icon" style={{ fontSize: big ? '34px' : '28px' }}>{SUBJECT_ICONS[s]}</span>
              <span style={{ fontSize: big ? '20px' : '17px', fontWeight: 'bold' }}>{SUBJECT_LABELS[s]}</span>
              <span style={{ fontSize: '12px', color: '#a7f3d0' }}>{ready ? `Level ${st.level}` : 'coming soon'}</span>
            </button>
          )
        })}
      </div>
      {saveFailed && <p role="alert" style={{ color: '#fbbf24', fontFamily: 'monospace', fontSize: '12px', margin: 0 }}>This device is not saving progress right now.</p>}
    </div>
  )
}
