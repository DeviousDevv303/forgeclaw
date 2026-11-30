import { describe, expect, it } from 'vitest'
import { describeImageGenerator } from './forgeTools'
import { pngTextFields } from './imageArtifact'

// Owner-approved 2026-11-30: on a slow runner the image workflow may fall back from FLUX.2 klein to SDXL-Turbo.
// Hard condition: a fallback picture always says it came from the fallback model, never from the bakeoff winner.

/** A minimal PNG: signature, IHDR, the given tEXt fields, IEND (the reader does not check CRCs). */
function pngWithText(fields: Record<string, string>): string {
  const chunk = (type: string, data: string) => {
    const len = data.length
    return String.fromCharCode((len >>> 24) & 255, (len >>> 16) & 255, (len >>> 8) & 255, len & 255) + type + data + '\0\0\0\0'
  }
  const ihdr = String.fromCharCode(0, 0, 2, 0, 0, 0, 2, 0, 8, 2, 0, 0, 0)
  const raw = '\x89PNG\r\n\x1a\n' + chunk('IHDR', ihdr)
    + Object.entries(fields).map(([k, v]) => chunk('tEXt', `${k}\0${v}`)).join('') + chunk('IEND', '')
  return `data:image/png;base64,${btoa(raw)}`
}

describe('pngTextFields', () => {
  it('reads the tEXt fields generate_image.py writes', () => {
    const fields = pngTextFields(pngWithText({ 'forgeclaw:model': 'sdxl-turbo', 'forgeclaw:requested-model': 'flux2-klein-4b' }))
    expect(fields).toEqual({ 'forgeclaw:model': 'sdxl-turbo', 'forgeclaw:requested-model': 'flux2-klein-4b' })
  })
  it('returns {} for a PNG without fields and for garbage', () => {
    expect(pngTextFields(pngWithText({}))).toEqual({})
    expect(pngTextFields('data:image/png;base64,!!!not-base64')).toEqual({})
  })
})

describe('describeImageGenerator', () => {
  it('a fallback image is labelled with the model that drew it, plus the reason', () => {
    const fields = pngTextFields(pngWithText({ 'forgeclaw:model': 'sdxl-turbo', 'forgeclaw:fallback-reason': "this runner's CPU (AMD EPYC 7763) has no native bfloat16 support" }))
    const d = describeImageGenerator('flux2-klein-4b', fields)
    expect(d.drawnBy).toBe('sdxl-turbo')
    expect(d.pipelineLabel).toBe('SDXL Turbo (Stable Diffusion)')
    expect(d.fallbackNote).toBe("Fallback: FLUX.2 klein 4B was requested, but this runner's CPU (AMD EPYC 7763) has no native bfloat16 support; this picture was drawn by SDXL Turbo (Stable Diffusion).")
  })
  it('a normal image keeps the requested label and carries no note', () => {
    expect(describeImageGenerator('flux2-klein-4b', { 'forgeclaw:model': 'flux2-klein-4b' })).toEqual({ drawnBy: 'flux2-klein-4b', pipelineLabel: 'FLUX.2 klein 4B', fallbackNote: '' })
  })
  it('older images without fields, or an unknown model name, keep the requested model', () => {
    expect(describeImageGenerator('flux2-klein-4b', {}).drawnBy).toBe('flux2-klein-4b')
    expect(describeImageGenerator('flux2-klein-4b', { 'forgeclaw:model': 'evil-model' }).drawnBy).toBe('flux2-klein-4b')
  })
})
