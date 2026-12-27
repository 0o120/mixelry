import type { Song } from '../model'

export type Key = NonNullable<Song['keys']>[number]
export type Clef = 'treble' | 'bass'
export type StaffMode = 'auto' | Clef | 'grand'
export type Spelling = { step: number; alter: number; name: string }
export const plainKey: Key = { tick: 0, fifths: 0, minor: false }
export const majorNames = ['C♭', 'G♭', 'D♭', 'A♭', 'E♭', 'B♭', 'F', 'C', 'G', 'D', 'A', 'E', 'B', 'F♯', 'C♯']
export const minorNames = ['A♭', 'E♭', 'B♭', 'F', 'C', 'G', 'D', 'A', 'E', 'B', 'F♯', 'C♯', 'G♯', 'D♯', 'A♯']

const natural = [0, 2, 4, 5, 7, 9, 11]
const alphabet = ['C', 'D', 'E', 'F', 'G', 'A', 'B']
const sharp = [3, 0, 4, 1, 5, 2, 6]
const flat = [6, 2, 5, 1, 4, 0, 3]

/** A staff position is one diatonic step. C0 = 0, C4 = 28. */
export const topLine = (clef: Clef) => (clef === 'treble' ? 38 : 26)
export const stepY = (clef: Clef, step: number) => (topLine(clef) - step) * 5
export const keyName = (key: Key) =>
  (key.minor ? minorNames : majorNames)[key.fifths + 7] + (key.minor ? ' minor' : ' major')

export function signatureAt<T extends { tick: number }>(map: readonly T[], tick: number): T | undefined {
  let lo = 0,
    hi = map.length
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2)
    if (map[mid].tick <= tick) lo = mid + 1
    else hi = mid
  }
  return map[lo - 1]
}

export function accidentals(fifths: number) {
  return (fifths < 0 ? flat : sharp).slice(0, Math.abs(fifths))
}

export function keyAlteration(step: number, fifths: number) {
  const degree = ((step % 7) + 7) % 7
  return (fifths < 0 ? flat : sharp).indexOf(degree) < Math.abs(fifths) ? Math.sign(fifths) : 0
}

export function pitchForStep(step: number, fifths: number, override?: number) {
  const index = ((step % 7) + 7) % 7
  const midi = 12 * (Math.floor(step / 7) + 1) + natural[index]
  return midi + (override ?? keyAlteration(step, fifths))
}

const spellings = new Map<number, Spelling>()
export function spell(pitch: number, fifths: number): Spelling {
  const key = 128 * (fifths + 7) + pitch
  const cached = spellings.get(key)
  if (cached) return cached
  const octave = Math.floor(pitch / 12) - 1
  let cost = Infinity,
    best = 0,
    alteration = 0
  for (let step = octave * 7 - 1; step <= octave * 7 + 7; step++) {
    const alter = pitch - pitchForStep(step, 0)
    if (Math.abs(alter) > 1) continue
    const mismatch = Math.abs(alter - keyAlteration(step, fifths))
    const wrongSide = fifths < 0 ? alter === 1 : alter === -1
    const penalty = mismatch * 4 + Math.abs(alter) + (wrongSide ? 0.5 : 0)
    if (penalty < cost) {
      cost = penalty
      best = step
      alteration = alter
    }
  }
  const name =
    alphabet[((best % 7) + 7) % 7] + (alteration > 0 ? '♯' : alteration < 0 ? '♭' : '') + Math.floor(best / 7)
  const result = { step: best, alter: alteration, name }
  spellings.set(key, result)
  return result
}

/** Positions relative to the top staff line, measured in half spaces. */
export function signatureSteps(clef: Clef, fifths: number) {
  const sequence = fifths < 0 ? [4, 1, 5, 2, 6, 3, 7] : [0, 3, -1, 2, 5, 1, 4]
  return sequence.slice(0, Math.abs(fifths)).map((step) => step + (clef === 'bass' ? 2 : 0))
}

export function cancellations(previous: number, fifths: number) {
  if (previous * fifths < 0) return 0
  return Math.max(0, Math.abs(previous) - Math.abs(fifths))
}

export function clefs(mode: StaffMode, low: number, high: number): Clef[] {
  if (mode === 'grand' || (mode === 'auto' && low < 55 && high >= 60)) return ['treble', 'bass']
  if (mode === 'bass' || (mode === 'auto' && high < 60)) return ['bass']
  return ['treble']
}
