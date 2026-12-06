import { describe, expect, it, vi } from 'vitest'
import { takeSuccessfulGeneratedImage } from './generatedImageAttachment'

describe('generated image attachment lookup', () => {
  it('attaches the registered image for an ordinary model call ID', () => {
    const take = vi.fn((id: string) => id === 'sd-abc123' ? 'data:image/png;base64,example' : undefined)
    const imageUrl = takeSuccessfulGeneratedImage(
      [{ id: 'call_1', name: 'generate_image' }],
      [{ toolCallId: 'call_1', name: 'generate_image', output: 'Image generated.\nInvocation: sd-abc123' }],
      take,
    )
    expect(imageUrl).toBe('data:image/png;base64,example')
    expect(take).toHaveBeenCalledExactlyOnceWith('sd-abc123')
  })

  it('never consumes a failed image result or a result for a different call', () => {
    const take = vi.fn(() => 'data:image/png;base64,example')
    expect(takeSuccessfulGeneratedImage(
      [{ id: 'call_1', name: 'generate_image' }],
      [{ toolCallId: 'call_1', name: 'generate_image', output: 'Invocation: sd-failed', isError: true }],
      take,
    )).toBeUndefined()
    expect(takeSuccessfulGeneratedImage(
      [{ id: 'call_2', name: 'generate_image' }],
      [{ toolCallId: 'call_1', name: 'generate_image', output: 'Invocation: sd-other' }],
      take,
    )).toBeUndefined()
    expect(take).not.toHaveBeenCalled()
  })
})
