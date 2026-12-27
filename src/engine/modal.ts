import { bound } from './math'

export type ModalType = 'piano' | 'acoustic' | 'mallet'
export function isModal(type: string): type is ModalType {
  return type === 'piano' || type === 'acoustic' || type === 'mallet'
}

const MODES = 24
const TAU = 2 * Math.PI
const DECAY = Math.log(1000)
const capacity = 128 * MODES
export const MODAL_BANK_BYTES = 7 * capacity * Float64Array.BYTES_PER_ELEMENT + 128
export const MODAL_SCRATCH_BYTES = 6 * MODES * Float64Array.BYTES_PER_ELEMENT
const cache = new Map<string, Modes>()

/** Parameters describe a family of original digital resonators. The
 * modes are generated mathematically, without recorded material. */
export const modalDefaults = {
  piano: {
    ring: 6.7,
    hardness: 0.52,
    damping: 0.52,
    spread: 1.6,
    strike: 0.133,
    body: 0.53,
    stiffness: 0.00028,
  },
  acoustic: {
    ring: 3.6,
    hardness: 0.55,
    damping: 0.65,
    spread: 0.8,
    strike: 0.194,
    body: 0.64,
    stiffness: 0.000045,
  },
  mallet: {
    ring: 1.45,
    hardness: 0.42,
    damping: 0.6,
    spread: 1.8,
    strike: 0.38,
    body: 0.55,
    harmonicity: 0.15,
  },
}
export const modalHost = {
  piano: { attack: 0.0005, release: 0.16, voices: 24, gainDb: -10 },
  acoustic: { attack: 0.0014, release: 0.16, voices: 16, gainDb: -10 },
  mallet: { attack: 0.0005, release: 0.65, voices: 16, gainDb: -10 },
}

function response(hz: number, peak: number, width: number) {
  const x = (hz - peak) / width
  return 1 / (1 + x * x)
}

/** Prepare a bounded bank for all MIDI keys. Voice starts, bends and
 * seeks only read it. The bank is shared by identical layer settings. */
class Modes {
  readonly hz = new Float64Array(capacity)
  readonly gain = new Float64Array(capacity)
  readonly slope = new Float64Array(capacity)
  readonly decay = new Float64Array(capacity)
  readonly pole = new Float64Array(capacity)
  readonly side = new Float64Array(capacity)
  readonly angle = new Float64Array(capacity)
  readonly counts = new Uint8Array(128)
  constructor(type: ModalType, rate: number, tune: number, params: Record<string, number>) {
    const defaults = modalDefaults[type]
    const piano = type === 'piano',
      string = type === 'acoustic'
    const ring = bound(params.ring ?? defaults.ring, 0.1, 18)
    const hard = bound(params.hardness ?? defaults.hardness, 0, 1)
    const damping = bound(params.damping ?? defaults.damping, 0, 1)
    const position = bound(params.strike ?? defaults.strike, 0.04, 0.48)
    const body = bound(params.body ?? defaults.body, 0, 1)
    const cents = bound(params.spread ?? defaults.spread, 0, 12)
    const stiffness = bound(params.stiffness ?? ('stiffness' in defaults ? defaults.stiffness : 0), 0, 0.004)
    const harmonicity = bound(params.harmonicity ?? modalDefaults.mallet.harmonicity, 0, 1)
    const root = Math.sin(Math.PI * position)
    for (let key = 0; key < 128; key++) {
      const fundamental = 440 * 2 ** ((key - 69 + tune / 100) / 12)
      const stretch = stiffness * bound((fundamental / 440) ** 0.45, 0.45, 3)
      const reference = ring * bound((440 / fundamental) ** 0.28, 0.32, 1.9)
      const detune = 2 ** (cents / 1200)
      const add = (hz: number, gain: number, seconds: number, slope: number, pan: number, phase = 0) => {
        const i = key * MODES + this.counts[key]++
        const gamma = DECAY / Math.max(0.008, seconds)
        this.hz[i] = hz
        this.gain[i] = gain
        this.slope[i] = slope
        this.decay[i] = gamma
        this.pole[i] = Math.exp(-gamma / rate)
        this.side[i] = pan
        this.angle[i] = phase
      }
      if (piano || string) {
        const harmonics = piano ? 13 : 16
        for (let n = 1; n <= harmonics; n++) {
          const ratio = n * Math.sqrt((1 + stretch * n * n) / (1 + stretch))
          const hz = fundamental * ratio
          const positionGain = Math.sin(n * Math.PI * position) / (root * n)
          const sensitivity = 1 - Math.exp(-0.44 * (n - 1))
          // String acceleration at the bridge, with a broad soundboard
          // response. A pluck rolls off faster than a hammer impulse.
          const radiated =
            1 +
            body *
              (piano
                ? 0.37 * response(hz, 210, 81) + 0.25 * response(hz, 2800, 845)
                : 0.49 * response(hz, 106, 16) + 0.34 * response(hz, 214, 38))
          const gain =
            (piano ? 0.42 : 0.51) *
            positionGain *
            radiated *
            n ** (piano ? -0.55 : -0.78) *
            (1 + (hard - 0.5) * sensitivity * 1.35)
          const seconds = reference / (1 + damping * (n - 1) * (piano ? 0.48 : 0.65))
          const angle = string ? Math.PI * 0.5 : 0
          if (cents && n <= (piano ? 3 : 1)) {
            const pair = piano ? 0.215 : 0.11
            add(hz, gain * (1 - 2 * pair), seconds, sensitivity, 0, angle)
            add(hz * detune, gain * pair, seconds * 0.82, sensitivity, 0.67, angle)
            add(hz / detune, gain * pair, seconds * 1.07, sensitivity, -0.67, angle)
          } else add(hz, gain, seconds, sensitivity, 0, angle)
        }
        if (string) {
          add(103, body * 0.058, 0.185, 0.18, -0.22)
          add(207, body * 0.045, 0.11, 0.29, 0.26)
          add(457, body * 0.028, 0.075, 0.58, 0.13)
        }
        const impact = hard * (piano ? 0.065 : 0.048)
        add(1241 + fundamental * 0.68, impact, 0.043, 0.94, -0.19)
        add(3310 + fundamental * 1.45, -impact * 0.76, 0.023, 1, 0.21)
      } else {
        // A bending bar has a more widely spaced spectrum than a string.
        // Harmonicity pulls its modes toward integer multiples.
        for (let n = 1; n <= 12; n++) {
          const beam = (2 * n + 1) ** 2 / 9
          const ratio = beam + (n - beam) * harmonicity
          const hz = fundamental * ratio
          const slope = 1 - Math.exp(-0.83 * (n - 1))
          const amount =
            ((0.63 * Math.sin(n * Math.PI * position)) / (root * n ** 1.4)) * (1 + (hard - 0.5) * slope * 1.7)
          const seconds = reference / (1 + damping * (n - 1) ** 1.35)
          if (cents && n <= 2) {
            add(hz, amount * 0.67, seconds, slope, 0)
            add(hz * detune, amount * 0.165, seconds * 0.91, slope, 0.68)
            add(hz / detune, amount * 0.165, seconds * 1.05, slope, -0.68)
          } else add(hz, amount, seconds, slope, 0)
        }
        add(fundamental * 1.017, 0.12 * body, reference * 0.18, 0.1, 0)
        add(2600 + fundamental * 1.73, hard * 0.06, 0.023, 1, 0.12)
      }
    }
  }
}

export function modalKey(type: ModalType, rate: number, tune: number, params: Record<string, number>) {
  const defaults: Record<string, number> = modalDefaults[type]
  return [type, rate, tune, ...Object.keys(defaults).map((k) => params[k] ?? defaults[k])].join('/')
}
/** One scratch set per instrument, independent of project duration.
 * Reconstruct each damped sinusoid at the exact block start, then use
 * the two-pole recurrence until a pitch change or the next block. */
export class ModalSynth {
  private readonly modes: Modes
  private readonly rate: number
  private readonly a = new Float64Array(MODES)
  private readonly b = new Float64Array(MODES)
  private readonly c = new Float64Array(MODES)
  private readonly d = new Float64Array(MODES)
  private readonly tint = new Float64Array(MODES)
  private readonly pan = new Float64Array(MODES)
  private count = 0
  left = 0
  right = 0
  constructor(type: ModalType, rate: number, tune: number, params: Record<string, number>) {
    this.rate = rate
    const key = modalKey(type, rate, tune, params)
    let plan = cache.get(key)
    if (!plan) {
      plan = new Modes(type, rate, tune, params)
      if (cache.size >= 8) cache.delete(cache.keys().next().value!)
      cache.set(key, plan)
    }
    this.modes = plan
  }
  begin(key: number, velocity: number, pitch: number, time: number, age: number) {
    const m = this.modes
    const first = key * MODES,
      last = first + m.counts[key]
    let count = 0
    for (let i = first; i < last; i++) {
      const width = (m.hz[i] * pitch) / this.rate
      if (width >= 0.49 || m.decay[i] * age > 43 || !m.gain[i]) continue
      const cutoff = bound((0.49 - width) / 0.07, 0, 1)
      const tilt = 1 - (1 - velocity) * m.slope[i]
      const amplitude =
        m.gain[i] * Math.exp(-m.decay[i] * age) * tilt * tilt * cutoff * cutoff * (3 - 2 * cutoff)
      const phase = TAU * m.hz[i] * time + m.angle[i]
      const omega = TAU * width,
        pole = m.pole[i]
      this.a[count] = amplitude * Math.sin(phase)
      this.b[count] = (amplitude * Math.sin(phase - omega)) / pole
      this.c[count] = 2 * pole * Math.cos(omega)
      this.d[count] = -pole * pole
      this.tint[count] = 1.6 * m.slope[i]
      this.pan[count] = m.side[i]
      count++
    }
    this.count = count
  }
  step(brightness: number) {
    let mid = 0,
      high = 0,
      side = 0
    const a = this.a,
      b = this.b,
      c = this.c,
      d = this.d
    for (let i = 0; i < this.count; i++) {
      const x = a[i]
      mid += x
      high += x * this.tint[i]
      side += x * this.pan[i]
      a[i] = c[i] * x + d[i] * b[i]
      b[i] = x
    }
    mid += (bound(brightness, 0, 1) - 0.56) * high
    this.left = mid + side
    this.right = mid - side
  }
}
