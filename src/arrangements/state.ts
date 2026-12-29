import type { Range } from '../model'
export type Arrangement = {
  target: Range
  inserted: Range
  tracks?: string[]
  automation: boolean
  tempo: boolean
  markers: boolean
  picture: boolean
  linked: boolean
}

export const valid = (r: Range) =>
  r && [r.start, r.end].every((n) => Number.isSafeInteger(n) && n >= 0 && n <= 1e12) && r.end > r.start
export function validArrangement(value: Arrangement) {
  return (
    !!value &&
    valid(value.target) &&
    valid(value.inserted) &&
    value.inserted.start === value.target.start &&
    [value.automation, value.tempo, value.markers, value.picture, value.linked].every(
      (v) => typeof v === 'boolean',
    ) &&
    (value.tracks === undefined ||
      (Array.isArray(value.tracks) &&
        value.tracks.length > 0 &&
        value.tracks.every((v) => typeof v === 'string' && v.length > 0 && v.length <= 256) &&
        new Set(value.tracks).size === value.tracks.length))
  )
}
