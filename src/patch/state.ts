import type { Track } from '../model'

/** Knob order follows the existing track macros. No new external routing
 * identity or media address is needed on the saved track. */
export type PatchSettings = {
  name: string
  columns: number
  pressure?: { gainDb: number; brightness: number }
}
export const MAX_CHANNELS = 32
export const MAX_LAYERS = 32
export const MAX_EFFECTS = 128
export const MAX_MACROS = 64
export const MAX_TARGETS = 256
export const MAX_FILES = 512
export const MAX_BYTES = 192 * 1024 * 1024
export const MAX_META = 4 * 1024 * 1024

export function patchCheck(condition: unknown, text: string): asserts condition {
  if (!condition) throw Error(text)
}
export function validName(value: unknown, limit = 96): value is string {
  return (
    typeof value === 'string' &&
    value.length <= limit &&
    !!value.trim() &&
    Array.from(value).every((c) => c.charCodeAt(0) >= 32)
  )
}
export function validatePatchSettings(track: Track) {
  const settings = track.patch
  if (settings === undefined) return
  patchCheck(
    settings &&
      typeof settings === 'object' &&
      validName(settings.name) &&
      Number.isSafeInteger(settings.columns) &&
      settings.columns >= 1 &&
      settings.columns <= 4,
    'Invalid patch name or control layout.',
  )
  const pressure = settings.pressure
  if (pressure !== undefined)
    patchCheck(
      pressure &&
        typeof pressure === 'object' &&
        Number.isFinite(pressure.gainDb) &&
        pressure.gainDb >= -36 &&
        pressure.gainDb <= 12 &&
        Number.isFinite(pressure.brightness) &&
        pressure.brightness >= -1 &&
        pressure.brightness <= 1,
      'Invalid per-key pressure range.',
    )
}
