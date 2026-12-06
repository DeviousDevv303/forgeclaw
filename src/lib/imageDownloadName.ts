// ForgeClaw — Copyright (c) 2026 DeviousDevv303 (Cristian). All Rights Reserved.
// Proprietary source-available license. Commercial use requires written permission. See LICENSE.

/**
 * Download filename for an image attached to a chat message.
 *
 * Generated images travel as data URLs, which carry no filename — so a
 * browser saving one falls back to a generic name ("download.png") for
 * EVERY image, and the phone then asks "Download file again?" on each new
 * image. Deriving the name from the (unique) message id gives each image
 * its own stable filename: different images never collide, while
 * re-downloading the same image keeps the same name.
 *
 * When the caller supplies a label (the prompt that produced the image),
 * the name carries a slug of it — forgeclaw-<prompt-slug>-<id tail>.png —
 * so the file in Downloads says what the picture IS instead of presenting
 * a bare epoch number the owner cannot identify (owner order 2026-12-05:
 * "label those PNGs correctly"). The id tail keeps two images from the
 * same prompt distinct, and the same image keeps the same name.
 */
export function imageDownloadName(messageId: string, label?: string): string {
  const safe = messageId
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^[-.]+/, '')
    .replace(/[-.]+$/, '')
    .slice(0, 80)
  const slug = (label ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .slice(0, 6)
    .join('-')
    .slice(0, 48)
    .replace(/-+$/, '')
  if (slug) {
    const tail = safe.replace(/[^A-Za-z0-9]+/g, '').slice(-6) || 'image'
    return `forgeclaw-${slug}-${tail}.png`
  }
  return `forgeclaw-${safe || 'image'}.png`
}
