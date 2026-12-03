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
 */
export function imageDownloadName(messageId: string): string {
  const safe = messageId
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^[-.]+/, '')
    .replace(/[-.]+$/, '')
    .slice(0, 80)
  return `forgeclaw-${safe || 'image'}.png`
}
