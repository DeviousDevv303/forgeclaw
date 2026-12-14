// ForgeClaw — School tab. Pre-registered roster + the one-time "Who's playing?" choice.
import type { Player, PlayerId } from './types'

export const PROFILE_KEY = 'fc_school_profile'

export const ROSTER: readonly Player[] = [
  { id: 'layla', name: 'Layla', grade: 1, gradeLabel: '1st grade' },
  { id: 'giselle', name: 'Giselle', grade: 4, gradeLabel: '4th grade' },
  { id: 'papas', name: 'Papas', grade: 4, gradeLabel: '4th grade' },
]

export function playerById(id: unknown): Player | null {
  return ROSTER.find(p => p.id === id) ?? null
}

/** The saved player, or null if none was ever chosen (or the saved value is not on the roster). */
export function loadProfile(): Player | null {
  try { return playerById(localStorage.getItem(PROFILE_KEY)) } catch { return null }
}

/** Persist the choice on this device. Returns false if storage refused (the choice then lasts only this visit). */
export function saveProfile(id: PlayerId): boolean {
  try { localStorage.setItem(PROFILE_KEY, id); return true } catch { return false }
}
