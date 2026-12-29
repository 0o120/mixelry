import type { Effect, Song } from '../model'
import type { EffectSpec, Parameter } from '../engine/effect-core'
import type { TempoMap } from '../engine/time'
import { qualities } from '../harmony/state'

export const VOCAL = 'vocalTune'
export const toneNames = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'] as const
export const voiceRanges = [
  { name: 'Wide', low: 65, high: 1050 },
  { name: 'Lower', low: 45, high: 480 },
  { name: 'Middle', low: 85, high: 850 },
  { name: 'Higher', low: 125, high: 1450 },
] as const

export function pitchMask(root: number, steps: readonly number[]) {
  let mask = 0
  for (const step of steps) mask |= 1 << ((root + step) % 12)
  return mask
}
export const toneScales = [
  { name: 'Chromatic', steps: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] },
  { name: 'Major', steps: [0, 2, 4, 5, 7, 9, 11] },
  { name: 'Minor', steps: [0, 2, 3, 5, 7, 8, 10] },
  { name: 'Dorian', steps: [0, 2, 3, 5, 7, 9, 10] },
  { name: 'Pentatonic', steps: [0, 2, 4, 7, 9] },
  { name: 'Blues', steps: [0, 3, 5, 6, 7, 10] },
  { name: 'Harmonic minor', steps: [0, 2, 3, 5, 7, 8, 11] },
  { name: 'Minor pentatonic', steps: [0, 3, 5, 7, 10] },
  { name: 'Mixolydian', steps: [0, 2, 4, 5, 7, 9, 10] },
] as const
export const vocalStyles = [
  { name: 'Natural', amount: 85, speed: 45, vibrato: 85, formant: 100, protect: 90 },
  { name: 'Gentle', amount: 55, speed: 90, vibrato: 100, formant: 100, protect: 95 },
  { name: 'Tight', amount: 100, speed: 18, vibrato: 35, formant: 100, protect: 80 },
  { name: 'Hard tune', amount: 100, speed: 0, vibrato: 0, formant: 100, protect: 75 },
] as const
export type VoiceParams = {
  root: number
  scale: number
  follow: number
  custom: number
  range: number
  amount: number
  speed: number
  vibrato: number
  formant: number
  protect: number
}
export type VoiceSettings = { params: VoiceParams; wet: number }
export type VoiceMonitor = VoiceSettings & { channel: number }
const percent = (name: string, initial: number): Parameter => ({
  name,
  min: 0,
  max: 100,
  step: 1,
  default: initial,
  unit: '%',
})
const indexed = (name: string, max: number): Parameter => ({
  name,
  min: 0,
  max,
  step: 1,
  default: 0,
  unit: '',
  static: true,
})
export const voiceParameters = {
  amount: percent('Correction', vocalStyles[0].amount),
  speed: { name: 'Retune time', min: 0, max: 200, step: 1, default: vocalStyles[0].speed, unit: 'ms' },
  vibrato: percent('Vibrato retained', vocalStyles[0].vibrato),
  formant: percent('Preserve formants', vocalStyles[0].formant),
  protect: percent('Breath protection', vocalStyles[0].protect),
  root: indexed('Tonic', 11),
  scale: indexed('Scale', toneScales.length - 1),
  custom: indexed('Note mask', 4095),
  range: indexed('Voice range', voiceRanges.length - 1),
  follow: indexed('Follow chords', 1),
} satisfies Record<keyof VoiceParams, Parameter>
export const voiceSpec: EffectSpec = {
  name: 'Vocal tune',
  category: 'Pitch',
  wet: 1,
  params: voiceParameters,
}
export function voiceSettings(fx?: Pick<Effect, 'params' | 'wet'>): VoiceSettings {
  const params = {} as VoiceParams
  for (const key of Object.keys(voiceParameters) as (keyof VoiceParams)[]) {
    const ref = voiceParameters[key],
      value = fx?.params[key]
    params[key] =
      value === undefined || !Number.isFinite(value)
        ? ref.default
        : Math.min(ref.max, Math.max(ref.min, Math.round(value)))
  }
  const wet = fx?.wet
  return { params, wet: wet !== undefined && Number.isFinite(wet) ? Math.min(1, Math.max(0, wet)) : 1 }
}
export function allowedNotes(p: VoiceParams) {
  return p.custom || pitchMask(p.root, toneScales[p.scale].steps)
}
export function monitorSettings(request: VoiceSettings | undefined) {
  if (!request?.params) return
  return voiceSettings(request)
}

/** An empty mask means a gap or a deliberate No chord marker. Always
 * return to the user's scale when there is no harmonic cue to follow. */
export class ChordMasks {
  private readonly positions: Float64Array
  private readonly masks: Uint16Array
  private current = -1
  constructor(changes: NonNullable<Song['chords']>, map: TempoMap) {
    this.positions = new Float64Array(changes.length)
    this.masks = new Uint16Array(changes.length)
    for (let i = 0; i < changes.length; i++) {
      const c = changes[i]
      this.positions[i] = map.tickToFrame(c.tick)
      this.masks[i] = pitchMask(c.root, qualities[c.quality])
    }
  }
  at(frame: number) {
    const a = this.positions,
      i = this.current
    if ((i < 0 || frame >= a[i]) && (i + 1 === a.length || frame < a[i + 1])) return this.masks[i] || 0
    let l = 0,
      h = a.length
    while (l < h) {
      const mid = (l + h) >>> 1
      if (a[mid] <= frame) l = mid + 1
      else h = mid
    }
    this.current = l - 1
    return this.masks[this.current] || 0
  }
  next(frame: number) {
    this.at(frame)
    return this.positions[this.current + 1] ?? Infinity
  }
}
export function pitchLabel(hz: number) {
  if (!(hz > 0 && Number.isFinite(hz))) return '—'
  const note = Math.round(69 + 12 * Math.log2(hz / 440))
  return toneNames[((note % 12) + 12) % 12] + (Math.floor(note / 12) - 1)
}

/** Existing editable takes use their own plan. A fresh passage inherits the
 * first compatible enabled tuning insert, then the project key at its start. */
export function projectTone(song: Song, tick: number) {
  const key = song.keys?.findLast((k) => k.tick <= tick)
  if (!key) return
  return { root: (((key.fifths * 7 + (key.minor ? 9 : 0)) % 12) + 12) % 12, scale: key.minor ? 2 : 1 }
}
export function sharedTone(song: Song, track: Song['master'] | undefined, tick: number) {
  const insert = track?.effects.find(
    (e) =>
      e.type === VOCAL && e.enabled && e.wet !== 0 && (e.stateVersion === undefined || e.stateVersion === 1),
  )
  if (insert) {
    const { root, scale, custom, follow } = voiceSettings(insert).params
    return {
      root,
      scale: toneScales[scale].name,
      custom: custom || undefined,
      useChords: !!follow,
      insert: true,
    }
  }
  const key = projectTone(song, tick)
  if (key)
    return {
      root: key.root,
      scale: toneScales[key.scale].name,
      custom: undefined,
      useChords: false,
      insert: false,
    }
}
