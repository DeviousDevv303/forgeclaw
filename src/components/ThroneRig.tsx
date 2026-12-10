// ForgeClaw — Copyright (c) 2026 DeviousDevv303 (Cristian). All Rights Reserved.
// Proprietary source-available license. Commercial use requires written permission. See LICENSE.

/**
 * ThroneRig — brings the painted backdrop to life: the big cube in front of the throne is a real, turning
 * Rubik's cube, and light travels along cables between the thrones and it. It is drawn on a canvas that is
 * mapped onto the backdrop image with the same fit (backdropFit.ts), so it stays pinned to the painting on any screen.
 * Purely presentational: it observes the neural state and never executes anything.
 */
import React, { useEffect, useRef } from 'react'
import { drawRubik3D } from './cube3d'
import { newRubikRunner, rubikTurning, stepRubik } from './rubikTurns'
import { solveProgress, turnMode } from './cubeMotion'
import type { NeuralState } from '../hooks/useNeuralState'
import type { AgentEvent } from '../types/forgeOps'
import { useSpiderDemoEvents, useSpiderlings } from '../hooks/useSpiderlings'
import { drawAmbient, drawSpiders } from './spiderDraw'
import { AMBIENT_NODES, DEFAULT_AMBIENT_SEED, ambientScene, ambientSignature, type AmbientConfig } from './spiderAmbient'
import { chooseAnchors, type AnchorSet, type Pt } from './spiderRoutes'
import { fitBackdrop } from './backdropFit'

/**
 * Every anchor below is in the painting's own pixels (1535×1024; the owner and Layla on two lattice thrones, 2026-12-10), placed
 * on screen by fitBackdrop, the same function that places the picture.
 * The cube floats in the open lattice between the two thrones' crowns; cables run to it from the owner's chest, Layla's chest and
 * the lattice gap between the thrones; the owner's hands light when the agent waits on him; both heads light while it plans.
 */
const CUBE = { x: 790, y: 200, size: 170 }
const CABLES = [{ x: 795, y: 560 }, { x: 495, y: 470 }, { x: 1060, y: 545 }]
const HANDS = [{ x: 380, y: 690 }, { x: 575, y: 690 }]
const HEADS = [{ x: 495, y: 235 }, { x: 1060, y: 360 }]

type RGB = [number, number, number]
const BLUE: RGB = [90, 175, 255]
const AMBER: RGB = [255, 190, 70]
const RED: RGB = [255, 60, 70]
const GREEN: RGB = [60, 255, 150]

interface Props {
  state: NeuralState
  opacity?: number
  /** The ForgeOps event stream: the spiders are drawn from TOOL_START / TOOL_SUCCESS / TOOL_FAILURE and nothing else. */
  events?: readonly AgentEvent[]
  /** 'demo' feeds scripted events through the same ledger and labels everything DEMO; never live data. */
  spiders?: 'live' | 'demo'
  /** Ambient life (hops, silk, webs, the wall spider): seeded, no counters, never reads the ledger. Off for reduced motion. */
  ambient?: AmbientConfig
}

export const ThroneRig: React.FC<Props> = ({ state, opacity = 0.9, events = [], spiders = 'live', ambient = { enabled: true, seed: DEFAULT_AMBIENT_SEED } }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const stateRef = useRef(state)
  useEffect(() => { stateRef.current = state }, [state])
  const demoEvents = useSpiderDemoEvents(spiders === 'demo')
  const ledger = useSpiderlings(spiders === 'demo' ? demoEvents : events, spiders)
  const feedRef = useRef<readonly AgentEvent[]>([])
  useEffect(() => { feedRef.current = spiders === 'demo' ? demoEvents : events }, [spiders, demoEvents, events])
  const ledgerRef = useRef(ledger)
  useEffect(() => { ledgerRef.current = ledger }, [ledger])
  const ambientRef = useRef(ambient)
  useEffect(() => { ambientRef.current = ambient }, [ambient])
  const reducedMotion = typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  const reducedRef = useRef(reducedMotion)
  useEffect(() => { reducedRef.current = reducedMotion }, [reducedMotion])

  useEffect(() => {
    const canvas = canvasRef.current
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx) return
    const runner = newRubikRunner(11)
    const mountedAt = Date.now()
    // where the owner's pointer is: a resting spider turns toward it while it moves, then back to the cube
    let pointer: { x: number; y: number; at: number } | null = null
    const onPointer = (e: PointerEvent) => { pointer = { x: e.clientX, y: e.clientY, at: Date.now() } }
    window.addEventListener('pointermove', onPointer)
    let w = 0, h = 0, dpr = 1, raf = 0
    const resize = () => {
      dpr = Math.min(window.devicePixelRatio || 1, 2)
      w = canvas.clientWidth || window.innerWidth; h = canvas.clientHeight || window.innerHeight
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr)
    }
    resize()
    window.addEventListener('resize', resize)

    const frame = (t: number) => {
      raf = requestAnimationFrame(frame)
      const s = stateRef.current
      const { k, ox, oy } = fitBackdrop(w, h)
      const P = (p: { x: number; y: number }) => ({ x: ox + p.x * k, y: oy + p.y * k })
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.clearRect(0, 0, w, h)

      const solving = solveProgress(s.completedAt, Date.now()) !== null
      stepRubik(runner, turnMode(s.phase, s.errorLevel === 2 ? 'angry' : 'calm', solving), t)

      const c = P(CUBE), size = CUBE.size * k
      const working = s.phase === 'executing' || s.phase === 'streaming'
      const tone: RGB = s.errorLevel === 2 ? RED : s.phase === 'blocked' ? AMBER : solving ? GREEN : BLUE

      // A soft pool of shadow in the lattice behind the cube, so it reads against the bright network (no painted cube to hide now).
      const cover = ctx.createRadialGradient(c.x, c.y, size * 0.2, c.x, c.y, size * 0.95)
      cover.addColorStop(0, 'rgba(4,8,6,0.75)'); cover.addColorStop(0.6, 'rgba(4,8,6,0.45)'); cover.addColorStop(1, 'rgba(4,8,6,0)')
      ctx.fillStyle = cover
      ctx.beginPath(); ctx.arc(c.x, c.y, size * 0.95, 0, Math.PI * 2); ctx.fill()

      // Cables: from each throne socket to the cube's top edge. Light runs toward the cube while it works,
      // back from it while it checks, and the armrest cuffs light up when it is waiting on the owner.
      const sources = [...CABLES.map(p => ({ ...P(p), kind: 'cable' as const })), ...HANDS.map(p => ({ ...P(p), kind: 'hand' as const })), ...HEADS.map(p => ({ ...P(p), kind: 'head' as const }))]
      ctx.save(); ctx.globalCompositeOperation = 'lighter'; ctx.lineCap = 'round'
      sources.forEach((src, i) => {
        // into the cube's near face: from below to its bottom edge, from above to its top
        const to = { x: c.x + (src.x - c.x) * 0.18, y: src.y > c.y ? c.y + size * 0.42 : c.y - size * 0.42 }
        const cx1 = (src.x + to.x) / 2 + (src.x < c.x ? -1 : src.x > c.x ? 1 : 0) * size * 0.25
        const cy1 = (src.y + to.y) / 2 + size * 0.2
        const at = (u: number) => ({ x: (1 - u) * (1 - u) * src.x + 2 * (1 - u) * u * cx1 + u * u * to.x, y: (1 - u) * (1 - u) * src.y + 2 * (1 - u) * u * cy1 + u * u * to.y })
        const hot = src.kind === 'cable' ? working || s.phase === 'verifying' : src.kind === 'hand' ? s.phase === 'blocked' : s.phase === 'planning' || (s.phase === 'streaming')
        const base = (src.kind === 'cable' ? 0.2 : 0.1) + (hot ? 0.25 : 0.05 * Math.sin(t / 1400 + i))
        const col: RGB = src.kind === 'hand' && s.phase === 'blocked' ? AMBER : tone
        ctx.strokeStyle = `rgba(${col[0]},${col[1]},${col[2]},${Math.max(0.05, base).toFixed(3)})`
        ctx.lineWidth = Math.max(1, 1.8 * k)
        ctx.beginPath(); ctx.moveTo(src.x, src.y); ctx.quadraticCurveTo(cx1, cy1, to.x, to.y); ctx.stroke()
        const packets = hot ? 3 : 1
        const speed = (s.phase === 'executing' ? 0.00045 : s.phase === 'streaming' ? 0.0003 + Math.min(s.tokenVelocity, 40) * 0.00001 : 0.00022)
        for (let n = 0; n < packets; n++) {
          let u = ((t * speed + i * 0.21 + n / packets) % 1 + 1) % 1
          if (s.phase === 'verifying' && src.kind === 'cable') u = 1 - u
          const p = at(u)
          const r = (hot ? 7 : 4) * k + 1
          const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, r * 2.2)
          g.addColorStop(0, `rgba(255,255,255,${hot ? 0.9 : 0.5})`); g.addColorStop(0.35, `rgba(${col[0]},${col[1]},${col[2]},${hot ? 0.7 : 0.35})`); g.addColorStop(1, `rgba(${col[0]},${col[1]},${col[2]},0)`)
          ctx.fillStyle = g; ctx.beginPath(); ctx.arc(p.x, p.y, r * 2.2, 0, Math.PI * 2); ctx.fill()
        }
      })
      ctx.restore()

      const spin = 0.55 + Math.sin(t / 5200) * 0.12 + (working ? t / 9000 : 0)
      drawRubik3D(ctx, c.x, c.y, size * 0.8, {
        cubies: runner.cubies, turning: rubikTurning(runner, t), rotation: { x: -0.5, y: spin, z: 0 }, explode: 0,
      }, { glow: working || solving ? 0.9 : 0.35, glowColor: { r: tone[0], g: tone[1], b: tone[2] }, flash: null })
      // Sit the cube in the painting's light: a soft dark veil over it, so it is not brighter than everything around it.
      const veil = ctx.createRadialGradient(c.x, c.y, size * 0.1, c.x, c.y, size * 0.75)
      veil.addColorStop(0, 'rgba(8,8,16,0.28)'); veil.addColorStop(1, 'rgba(8,8,16,0.5)')
      ctx.fillStyle = veil; ctx.beginPath(); ctx.arc(c.x, c.y, size * 0.75, 0, Math.PI * 2); ctx.fill()

      // Spiderlings: one per unanswered tool start in the ledger, on anchors that are on screen (a phone's crop hides the outer cubes).
      const visible = (p: Pt) => { const q = P(p); return q.x > 24 && q.x < w - 24 && q.y > 24 && q.y < h - 24 }
      const anchors: AnchorSet = chooseAnchors(visible)
      // eyeshine matches the scene's light: the same tone the cube and cables are lit with
      const glint = `rgba(${Math.round(200 + tone[0] * 0.2)},${Math.round(200 + tone[1] * 0.2)},${Math.round(200 + tone[2] * 0.2)},0.95)`
      const drawn = drawSpiders(ctx, ledgerRef.current.runs, Date.now(), anchors, P, k, t, { w, h }, glint)
      // What was drawn this frame, readable from outside the canvas: the browser tests compare it with the ledger, and so can anyone.
      canvas.dataset.spidersDrawn = String(drawn.drawn); canvas.dataset.spiderPhases = JSON.stringify(drawn.byPhase)

      // Ambient life: a pure function of (seed, time); never reads the ledger, never counted. Its own attributes, so a test can tell the two apart.
      const amb = ambientRef.current
      if (amb.enabled && !reducedRef.current) {
        // big state changes startle them (escape reflex): only their times are passed, never what they were
        const startles = feedRef.current.filter(e => e.type === 'OBJECTIVE_RECEIVED' || e.type === 'MISSION_COMPLETE' || e.type === 'MISSION_BLOCKED' || e.type === 'RESET' || e.type === 'TOOL_FAILURE').map(e => e.timestamp - mountedAt)
        const scene = ambientScene(amb.seed, amb.freezeMs ?? Date.now() - mountedAt, AMBIENT_NODES.filter(visible), amb.freezeMs === undefined ? startles : [])
        const attend = pointer && Date.now() - pointer.at < 4000 ? { x: (pointer.x - ox) / k, y: (pointer.y - oy) / k } : CUBE
        canvas.dataset.ambientDrawn = String(drawAmbient(ctx, scene, P, k, t, glint, attend)); canvas.dataset.ambientSeed = String(amb.seed); canvas.dataset.ambientSig = ambientSignature(scene)
      } else { canvas.dataset.ambientDrawn = '0'; canvas.dataset.ambientSeed = String(amb.seed); canvas.dataset.ambientSig = '' }
    }
    raf = requestAnimationFrame(frame)
    return () => { cancelAnimationFrame(raf); window.removeEventListener('resize', resize); window.removeEventListener('pointermove', onPointer) }
  }, [])

  return (
    <>
      <canvas ref={canvasRef} data-testid="throne-rig" data-spiders={spiders} aria-hidden="true" style={{ position: 'fixed', inset: 0, width: '100%', height: '100%', zIndex: 0, pointerEvents: 'none', opacity }} />
      {/* No SpiderPanel here (owner correction 2026-12-05): the little "in flight / returned" tab sat over the chat entry and is removed. The spiders themselves stay — he never asked to remove them. */}
    </>
  )
}

export default ThroneRig
