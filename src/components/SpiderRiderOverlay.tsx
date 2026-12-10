// ForgeClaw — Copyright (c) 2026 DeviousDevv303 (Cristian). All Rights Reserved.
// Proprietary source-available license. Commercial use requires written permission. See LICENSE.

/**
 * SpiderRiderOverlay — the first spider that lives on the app itself instead of the painting (owner, 2026-12-10). A transparent
 * canvas in FRONT of the UI (pointer-events: none, so it never takes a click) where the tab rider (spiderUI.ts) walks the tab bar,
 * perches on a tab's underline and rides its dragline down. Perches are any element marked `data-spider-perch="<id>"`: the tab
 * buttons today; anything else can opt in the same way.
 *
 * It observes only: the active tab, whether the agent is busy, and the TIMES of big events (startles). It never emits anything,
 * is never counted, carries no halo, and is off with `?ambient=0` or prefers-reduced-motion, like the other ambient spiders.
 */
import React, { useEffect, useRef } from 'react'
import type { NeuralState } from '../hooks/useNeuralState'
import type { AgentEvent } from '../types/forgeOps'
import { solveProgress } from './cubeMotion'
import { drawSilk, drawSpider, drawSpiderFront } from './spiderDraw'
import type { AmbientConfig } from './spiderAmbient'
import { RIDER_SIZE, rideScene, rideSignature, type Perch, type RideHistory } from './spiderUI'

const STARTLE_TYPES = new Set(['OBJECTIVE_RECEIVED', 'MISSION_COMPLETE', 'MISSION_BLOCKED', 'RESET', 'TOOL_FAILURE'])

/** The eyeshine colour, the same tone the throne's cube and cables are lit with (ThroneRig). */
export function sceneGlint(state: NeuralState, now: number): string {
  const tone = state.errorLevel === 2 ? [255, 60, 70] : state.phase === 'blocked' ? [255, 190, 70] : solveProgress(state.completedAt, now) !== null ? [60, 255, 150] : [90, 175, 255]
  return `rgba(${Math.round(200 + tone[0] * 0.2)},${Math.round(200 + tone[1] * 0.2)},${Math.round(200 + tone[2] * 0.2)},0.95)`
}

/** Read the perches from the DOM: visible elements marked data-spider-perch, in document order. */
export function readPerches(root: ParentNode = document): Perch[] {
  const out: Perch[] = []
  root.querySelectorAll<HTMLElement>('[data-spider-perch]').forEach(el => {
    const r = el.getBoundingClientRect()
    if (r.width > 8 && r.height > 8 && r.bottom > 0 && r.top < window.innerHeight) out.push({ id: el.dataset.spiderPerch || '', x: r.left, y: r.top, w: r.width, h: r.height })
  })
  return out
}

interface Props {
  state: NeuralState
  activeTab: string
  events?: readonly AgentEvent[]
  ambient: AmbientConfig
}

export const SpiderRiderOverlay: React.FC<Props> = ({ state, activeTab, events = [], ambient }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const mountedAt = useRef(Date.now())
  const stateRef = useRef(state)
  useEffect(() => { stateRef.current = state }, [state])
  const history = useRef<{ active: Array<{ at: number; id: string }>; busy: Array<{ at: number; on: boolean }> }>({ active: [], busy: [] })
  const tabStartles = useRef<number[]>([])
  // change points on the rider's clock; a tab switch also startles it (a hanging rider reels up and freezes)
  useEffect(() => {
    const at = Date.now() - mountedAt.current, h = history.current
    if (h.active.length > 0) tabStartles.current = [...tabStartles.current.slice(-20), at]
    h.active = [...h.active.slice(-50), { at, id: activeTab }]
  }, [activeTab])
  const busyNow = state.phase === 'executing' || state.phase === 'streaming'
  useEffect(() => {
    const h = history.current, at = Date.now() - mountedAt.current
    if (h.busy.length === 0 || h.busy[h.busy.length - 1].on !== busyNow) h.busy = [...h.busy.slice(-50), { at, on: busyNow }]
  }, [busyNow])
  const eventsRef = useRef(events)
  useEffect(() => { eventsRef.current = events }, [events])
  const ambientRef = useRef(ambient)
  useEffect(() => { ambientRef.current = ambient }, [ambient])
  const reduced = typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches

  useEffect(() => {
    const canvas = canvasRef.current
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx) return
    let w = 0, h = 0, dpr = 1, raf = 0, perches: Perch[] = [], measuredAt = -1e9, hushed = false
    const resize = () => {
      dpr = Math.min(window.devicePixelRatio || 1, 2)
      w = window.innerWidth; h = window.innerHeight
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr)
      measuredAt = -1e9
    }
    resize()
    window.addEventListener('resize', resize)
    const id = (p: { x: number; y: number }) => p
    const frame = (t: number) => {
      raf = requestAnimationFrame(frame)
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.clearRect(0, 0, w, h)
      const amb = ambientRef.current
      // the tabs move with layout: re-read four times a second. A full-screen view (the picture lightbox) marks itself
      // data-spider-hush: nothing crawls over it.
      if (t - measuredAt > 250) { perches = readPerches(); hushed = !!document.querySelector('[data-spider-hush]'); measuredAt = t }
      if (!amb.enabled || reduced || hushed) { canvas.dataset.riderDrawn = '0'; canvas.dataset.riderSig = ''; return }
      const now = Date.now(), clock = amb.freezeMs ?? now - mountedAt.current
      // startles are times only: the rider never learns what happened
      const startles = amb.freezeMs !== undefined ? [] : [...eventsRef.current.filter(e => STARTLE_TYPES.has(e.type)).map(e => e.timestamp - mountedAt.current), ...tabStartles.current]
      const hist: RideHistory = amb.freezeMs !== undefined ? { active: history.current.active.slice(0, 1).map(a => ({ ...a, at: 0 })), busy: [] } : history.current
      const scene = rideScene(amb.seed, clock, perches, hist, startles)
      const glint = sceneGlint(stateRef.current, now)
      for (const s of scene.silk) drawSilk(ctx, s.pts, id, 1, s.alpha)
      for (const r of scene.riders) {
        const look = { gait: t / 70, alpha: 0.98, moving: r.moving, lift: r.lift, morph: 'carneus' as const, squash: r.squash, glint, headTurn: r.headTurn, lean: r.lean, crouch: r.crouch, surface: 'floor' as const }
        if (r.view === 'front') drawSpiderFront(ctx, r.x, r.y, RIDER_SIZE * 1.1, { ...look, tilt: 0 })
        else drawSpider(ctx, r.x, r.y, r.heading, RIDER_SIZE, look)
      }
      canvas.dataset.riderDrawn = String(scene.riders.length); canvas.dataset.riderSig = rideSignature(scene)
      canvas.dataset.riderAction = scene.riders[0]?.action ?? ''; canvas.dataset.riderPerch = scene.riders[0]?.perch ?? ''
    }
    raf = requestAnimationFrame(frame)
    return () => { cancelAnimationFrame(raf); window.removeEventListener('resize', resize) }
  }, [reduced])

  return <canvas ref={canvasRef} data-testid="spider-rider" aria-hidden="true" style={{ position: 'fixed', inset: 0, width: '100%', height: '100%', zIndex: 25, pointerEvents: 'none' }} />
}

export default SpiderRiderOverlay
