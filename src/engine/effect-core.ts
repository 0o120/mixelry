import type { Effect, Lane, Macro, Track } from '../model'
import { bound, envelope, type Envelope } from './math'
import type { TempoMap } from './time'
import { tremolo } from './plugins'
import { VOCAL, voiceSpec } from '../vocal/settings'
import type { Source } from './pages'
import { filterCoefficients } from './biquad'

export type Parameter = {
  name: string
  unit: string
  min: number
  max: number
  default: number
  step: number
  log?: boolean
  static?: boolean
}
export type EffectSpec = { name: string; category: string; wet: number; params: Record<string, Parameter> }
function param(
  name: string,
  unit: string,
  min: number,
  max: number,
  initial: number,
  step: number,
  log = false,
): Parameter {
  return { name, unit, min, max, default: initial, step, log }
}
const freq = param('Frequency', 'Hz', 20, 20000, 1000, 1, true)
const q = param('Q', '', 0.1, 20, 0.707, 0.001, true)
const attack = param('Attack', 's', 0.0001, 1, 0.01, 0.0001, true)
const release = param('Release', 's', 0.005, 4, 0.12, 0.001, true)
const threshold = param('Threshold', 'dB', -80, 0, -18, 0.1)
const ratio = param('Ratio', '×', 1, 40, 4, 0.1)
const makeup = param('Makeup', 'dB', -12, 24, 0, 0.1)
const drive = param('Drive', 'dB', 0, 36, 6, 0.1)
const time = param('Time', 's', 0.001, 2, 0.25, 0.001)
const feedback = param('Feedback', '', 0, 0.95, 0.32, 0.01)
const range = param('Range', 'dB', 0, 96, 60, 0.1)
const noise = { ...threshold, default: -42 }
const deEss = { ...threshold, default: -24 }
const hz = param('Rate', 'Hz', 0.05, 12, 0.45, 0.01, true)
const depth = param('Depth', '', 0, 1, 0.6, 0.01)
const regen = param('Feedback', '', -0.92, 0.92, 0.18, 0.01)
const width = param('Width', '', 0, 2, 1, 0.01)
const db = param('Gain', 'dB', -24, 24, 0, 0.1)
const oversample = { ...param('Oversampling', '×', 1, 4, 1, 1), static: true }
const driveControls = {
  drive: { ...drive, default: 15 },
  bias: param('Bias', '', -0.8, 0.8, 0, 0.01),
  output: param('Output', 'dB', -30, 6, -9, 0.1),
  oversample: { ...oversample, default: 2 },
}

export const effectSpecs: Record<string, EffectSpec> = {
  [tremolo.id]: tremolo,
  [VOCAL]: voiceSpec,
  eq: {
    name: 'Parametric EQ',
    category: 'Tone',
    wet: 1,
    params: { freq, gain: param('Gain', 'dB', -24, 24, 3, 0.1), q },
  },
  lowpass: { name: 'Low-pass filter', category: 'Tone', wet: 1, params: { freq, q } },
  highpass: { name: 'High-pass filter', category: 'Tone', wet: 1, params: { freq, q } },
  lowShelf: {
    name: 'Low shelf',
    category: 'Tone',
    wet: 1,
    params: { freq: { ...freq, default: 160 }, q, gain: { ...db, default: 3 } },
  },
  highShelf: {
    name: 'High shelf',
    category: 'Tone',
    wet: 1,
    params: { freq: { ...freq, default: 7000 }, q, gain: { ...db, default: 3 } },
  },
  notch: { name: 'Notch filter', category: 'Tone', wet: 1, params: { freq, q: { ...q, default: 3 } } },
  delay: { name: 'Stereo delay', category: 'Space', wet: 0.35, params: { time, feedback } },
  compressor: {
    name: 'Compressor',
    category: 'Dynamics',
    wet: 1,
    params: { threshold, ratio, attack, release, makeup },
  },
  limiter: {
    name: 'Peak limiter',
    category: 'Dynamics',
    wet: 1,
    params: {
      threshold: param('Ceiling', 'dB', -36, 0, -1, 0.1),
      release,
      lookahead: { ...param('Lookahead', 'ms', 0, 20, 0, 0.1), static: true },
    },
  },
  saturation: { name: 'Saturation', category: 'Color', wet: 1, params: { drive, oversample } },
  distortion: { name: 'Hard clip', category: 'Color', wet: 1, params: driveControls },
  amp: {
    name: 'Combo amp',
    category: 'Color',
    wet: 1,
    params: {
      ...driveControls,
      tone: param('Cabinet rolloff', 'Hz', 600, 12000, 4100, 1, true),
    },
  },
  gate: {
    name: 'Noise gate',
    category: 'Dynamics',
    wet: 1,
    params: {
      threshold: noise,
      range,
      attack: { ...attack, default: 0.002 },
      hold: param('Hold', 's', 0, 1, 0.035, 0.001),
      release,
    },
  },
  expander: {
    name: 'Downward expander',
    category: 'Dynamics',
    wet: 1,
    params: { threshold: noise, ratio, range, attack, release },
  },
  deesser: {
    name: 'De-esser',
    category: 'Dynamics',
    wet: 1,
    params: {
      freq: { ...freq, default: 5300 },
      threshold: deEss,
      ratio,
      attack: { ...attack, default: 0.001 },
      release,
    },
  },
  dynamicEq: {
    name: 'Dynamic EQ',
    category: 'Tone',
    wet: 1,
    params: {
      freq,
      q,
      gain: { ...db, default: -6 },
      threshold: deEss,
      ratio,
      attack,
      release,
    },
  },
  multiband: {
    name: 'Three-band compressor',
    category: 'Dynamics',
    wet: 1,
    params: {
      lowHz: param('Low split', 'Hz', 40, 850, 180, 1, true),
      highHz: param('High split', 'Hz', 900, 16000, 3200, 1, true),
      threshold,
      ratio,
      attack,
      release,
      lowGain: { ...db, name: 'Low gain' },
      midGain: { ...db, name: 'Mid gain' },
      highGain: { ...db, name: 'High gain' },
    },
  },
  transient: {
    name: 'Transient shaper',
    category: 'Dynamics',
    wet: 1,
    params: {
      attackDb: { ...db, name: 'Attack gain', default: 3 },
      sustainDb: { ...db, name: 'Sustain gain' },
      release,
    },
  },
  reverb: {
    name: 'Room reverb',
    category: 'Space',
    wet: 0.25,
    params: {
      decay: param('Decay', 's', 0.1, 12, 1.75, 0.01, true),
      size: { ...param('Room size', '×', 0.25, 2, 1, 0.01), static: true },
      preDelay: { ...param('Pre-delay', 'ms', 0, 250, 14, 1), static: true },
      damping: param('Damping', '', 0, 0.97, 0.38, 0.01),
      width,
    },
  },
  convolution: {
    name: 'Convolution',
    category: 'Space',
    wet: 1,
    params: {
      maxSeconds: { ...param('IR length limit', 's', 0.01, 2, 1, 0.01), static: true },
      gain: db,
    },
  },
  chorus: {
    name: 'Stereo chorus',
    category: 'Movement',
    wet: 0.42,
    params: { rate: hz, depth, feedback: regen },
  },
  flanger: {
    name: 'Flanger',
    category: 'Movement',
    wet: 0.5,
    params: { rate: { ...hz, default: 0.22 }, depth, feedback: { ...regen, default: 0.45 } },
  },
  phaser: {
    name: 'Six-stage phaser',
    category: 'Movement',
    wet: 0.5,
    params: { rate: hz, depth, feedback: regen },
  },
  imaging: {
    name: 'Mid/side image',
    category: 'Tone',
    wet: 1,
    params: {
      width: { ...width, default: 1.2 },
      mid: { ...db, name: 'Mid gain' },
      side: { ...db, name: 'Side gain' },
    },
  },
  pitch: {
    name: 'Pitch echo',
    category: 'Movement',
    wet: 0.4,
    params: {
      semitones: param('Shift', 'st', -12, 12, 7, 0.01),
      window: { ...param('Grain length', 'ms', 15, 120, 50, 1), static: true },
      feedback: { ...regen, default: 0.12, min: -0.75, max: 0.75 },
      spread: param('Stereo spread', '', 0, 1, 0.1, 0.01),
    },
  },
  vocoder: {
    name: 'Vocoder',
    category: 'Color',
    wet: 1,
    params: {
      carrierHz: param('Internal carrier', 'Hz', 45, 800, 110, 1, true),
      attack: { ...attack, default: 0.003 },
      release: { ...release, default: 0.075, max: 0.5 },
      shift: { ...param('Formant shift', 'st', -12, 12, 0, 0.1), static: true },
      bands: { ...param('Bands', '', 8, 24, 16, 1), static: true },
      output: param('Output', 'dB', -24, 24, 5, 0.1),
    },
  },
}

export function oversamplingLatency(rate: number) {
  return rate < 48000 ? 96 : 56
}

export function oversampleFactor(effect: Effect) {
  if (!['saturation', 'distortion', 'amp'].includes(effect.type)) return 1
  const spec = effectSpecs[effect.type].params.oversample
  return Math.round(bound(effect.params.oversample ?? spec.default, spec.min, spec.max))
}

export function controlled(track: Track, param: string) {
  const lane = track.automation.find((l) => l.param === param)
  if (lane?.disabled) return false
  return !!(
    lane?.points.length ||
    lane?.lfo ||
    lane?.mod?.depth ||
    track.macros?.some((m) => m.targets.some((target) => target.param === param))
  )
}

export function effectActive(track: Track, effect: Effect) {
  return effect.enabled && (effect.wet !== 0 || controlled(track, 'fx:' + effect.id + ':wet'))
}

export function effectTail(effect: Effect, rate: number, source?: Source): number {
  if (!effect.enabled || effect.wet === 0) return 0
  if (effect.type === 'convolution') {
    const seconds = bound(effect.params.maxSeconds ?? 1, 0.01, 2)
    const maximum = Math.round(seconds * rate)
    const actual = source?.channels[0]?.length
      ? Math.ceil(((source.channels[0].length - 1) * rate) / source.rate) + 1
      : effect.assetId
        ? maximum
        : Math.ceil(rate * 0.035)
    return Math.max(0, Math.min(maximum, actual) - 1)
  }
  if (effect.type === 'amp') return Math.ceil(0.08 * rate)
  if (effect.type === 'vocoder')
    return Math.ceil(rate * (0.03 + 12 * bound(effect.params.release ?? 0.075, 0.005, 0.5)))
  if (effect.type === 'pitch') {
    const f = Math.abs(bound(effect.params.feedback ?? 0.12, -0.75, 0.75))
    const repeats = f ? Math.ceil(Math.log(1e-5) / Math.log(f)) : 1
    return repeats * (8 + Math.ceil((rate * bound(effect.params.window ?? 50, 15, 120)) / 1000))
  }
  if (effect.type === 'distortion' || effect.type === 'saturation')
    return oversampleFactor(effect) > 1 ? oversamplingLatency(rate) : 0
  if (effect.type === 'delay') {
    const f = bound(effect.params.feedback ?? feedback.default, 0, 0.95)
    const repeats = f ? Math.ceil(Math.log(1e-5) / Math.log(f)) : 1
    return repeats * Math.round(bound(effect.params.time ?? time.default, 0.001, 2) * rate)
  }
  if (effect.type === 'reverb') {
    const delay = bound(effect.params.preDelay ?? 14, 0, 250) / 1000
    return Math.ceil(rate * (delay + 0.12 + bound(effect.params.decay ?? 1.75, 0.1, 12) * 1.8))
  }
  if (effect.type === 'chorus' || effect.type === 'flanger' || effect.type === 'phaser') {
    const f = Math.abs(
      bound(effect.params.feedback ?? effectSpecs[effect.type].params.feedback.default, -0.92, 0.92),
    )
    const repeats = f ? Math.ceil(Math.log(1e-5) / Math.log(f)) : 1
    // The lowest phaser corner is about 103 Hz. Six cascaded all-passes
    // have up to 18.5 ms group delay there, even with zero feedback.
    return Math.ceil(
      repeats * rate * (effect.type === 'chorus' ? 0.03 : effect.type === 'flanger' ? 0.012 : 0.05),
    )
  }
  if (['eq', 'lowpass', 'highpass', 'lowShelf', 'highShelf', 'notch', 'dynamicEq'].includes(effect.type)) {
    const spec = effectSpecs[effect.type].params
    const freq = bound(effect.params.freq ?? spec.freq.default, spec.freq.min, spec.freq.max)
    const q = bound(effect.params.q ?? spec.q.default, spec.q.min, spec.q.max)
    const db = effect.params.gain ?? spec.gain?.default ?? 0
    const c =
      effect.type === 'dynamicEq'
        ? filterCoefficients('notch', rate, Math.min(0.45 * rate, freq), q)
        : filterCoefficients(effect.type, rate, freq, q, db)
    const discriminant = c.a1 * c.a1 - 4 * c.a2
    const radius =
      discriminant > 0 ? (Math.abs(c.a1) + Math.sqrt(discriminant)) * 0.5 : Math.sqrt(Math.max(c.a2, 0))
    return Math.ceil(Math.max(0.02 * rate, Math.log(1e-6) / Math.log(Math.min(0.99999999, radius))))
  }
  if (effect.type === 'multiband') {
    const split = bound(effect.params.lowHz ?? 180, 40, 850)
    return Math.ceil(rate * Math.max(0.02, Math.log(1e6) / (2 * Math.PI * split)))
  }
  if (effect.type === 'deesser') {
    const g = Math.tan((Math.PI * bound(effect.params.freq ?? 5300, 20, rate * 0.45)) / rate)
    const pole = Math.abs((1 - g) / (1 + g))
    return Math.ceil(Math.max(0.02 * rate, Math.log(1e-6) / Math.log(pole)))
  }
  return 0
}

function rangeOf(lane: Lane | undefined, base: number) {
  if (!lane || lane.disabled) return { low: base, high: base }
  let low = lane.points.length ? Infinity : base
  let high = lane.points.length ? -Infinity : base
  for (const point of lane.points) {
    low = Math.min(low, point.value)
    high = Math.max(high, point.value)
  }
  const lfo = Math.abs(lane.lfo?.depth ?? 0)
  const depth = lane.mod?.depth ?? 0
  const other = lane.mod?.bipolar ? -depth : 0
  return { low: low - lfo + Math.min(depth, other), high: high + lfo + Math.max(depth, other) }
}

/** Include LFOs, CCs, followers and automated macro targets when
 * budgeting tails. For resonant filters the slowest pole can occur
 * at either end of the frequency, damping or boost range. */
export function automatedTail(
  effect: Effect,
  rate: number,
  lanes: Lane[],
  source?: Source,
  macros?: Macro[],
) {
  if (!effect.enabled || (!lanes.length && !macros?.length) || !Object.hasOwn(effectSpecs, effect.type))
    return effectTail(effect, rate, source)
  const prefix = 'fx:' + effect.id + ':'
  const spec = effectSpecs[effect.type]
  const ranges = new Map<string, { low: number; high: number }>()
  const initial = (key: string) =>
    key === 'wet' ? (effect.wet ?? spec.wet) : (effect.params[key] ?? spec.params[key].default)
  const relevant = (key: string) =>
    key === 'wet' ||
    (['time', 'feedback', 'decay', 'q', 'freq', 'release', 'gain', 'lowHz'].includes(key) &&
      Object.hasOwn(spec.params, key) &&
      !spec.params[key].static)
  for (const lane of lanes) {
    if (
      lane.disabled ||
      !lane.param.startsWith(prefix) ||
      (!lane.points.length && !lane.lfo && !lane.mod?.depth)
    )
      continue
    const key = lane.param.slice(prefix.length)
    if (relevant(key)) ranges.set(key, rangeOf(lane, initial(key)))
  }
  for (const macro of macros ?? []) {
    for (const target of macro.targets) {
      if (!target.param.startsWith(prefix) || lanes.find((l) => l.param === target.param)?.disabled) continue
      const key = target.param.slice(prefix.length)
      if (!relevant(key)) continue
      const knob = rangeOf(
        lanes.find((l) => l.param === 'macro:' + macro.id),
        macro.value,
      )
      const lo = bound(knob.low, 0, 1) * target.amount
      const hi = bound(knob.high, 0, 1) * target.amount
      const range = ranges.get(key) ?? rangeOf(undefined, initial(key))
      range.low += Math.min(lo, hi)
      range.high += Math.max(lo, hi)
      ranges.set(key, range)
    }
  }
  if (!ranges.size) return effectTail(effect, rate, source)
  const copy = { ...effect, params: { ...effect.params } }
  const corners: { key: string; low: number; high: number }[] = []
  for (const [key, range] of ranges) {
    if (key === 'wet') {
      copy.wet = bound(range.high, 0, 1)
      continue
    }
    const { min, max } = spec.params[key]
    const low = bound(range.low, min, max),
      high = bound(range.high, min, max)
    if (key === 'time') copy.params[key] = Math.ceil(rate * high) / rate
    else if (key === 'feedback') copy.params[key] = Math.max(Math.abs(low), Math.abs(high))
    else if (key === 'lowHz') copy.params[key] = low
    else {
      copy.params[key] = high
      if (low !== high && (key === 'freq' || key === 'q' || key === 'gain')) corners.push({ key, low, high })
    }
  }
  let tail = 0
  for (let choice = 0; choice < 1 << corners.length; choice++) {
    for (let i = 0; i < corners.length; i++) {
      const { key, low, high } = corners[i]
      copy.params[key] = choice & (1 << i) ? low : high
    }
    tail = Math.max(tail, effectTail(copy, rate, source))
  }
  return tail
}

export type Stereo = { l: Float64Array; r: Float64Array }
export interface Processor {
  readonly type: string
  readonly id: string
  readonly latency: number
  readonly tail: number
  reduction: number
  reset(): void
  inherit?(prior: Processor): void
  adjust?(next: Effect, frames: number): void
  readonly vocal?: { readonly hz: number; readonly cents: number; readonly confidence: number }
  readonly mask?: number
  process(
    bus: Stereo,
    sidechain: Stereo | undefined,
    size: number,
    frame: number,
    step: number,
    outputFrame?: number,
  ): void
}

export class Control {
  readonly base: number
  readonly spec: Parameter
  readonly lane?: Envelope
  private history?: Float64Array
  private index = -1
  constructor(key: string, effect: Effect, lanes: Lane[], tempo?: TempoMap) {
    this.spec = effectSpecs[effect.type].params[key]
    this.base = bound(effect.params[key] ?? this.spec.default, this.spec.min, this.spec.max)
    if (!this.spec.static) this.lane = envelope(lanes, 'fx:' + effect.id + ':' + key, tempo, this.base)
  }
  at(t: number) {
    if (!this.lane) return this.base
    const value = bound(this.lane.at(t), this.spec.min, this.spec.max)
    const history = this.history
    if (!history) return value
    if (this.index < 0) {
      history.fill(value)
      this.index = 0
    }
    const aligned = history[this.index]
    history[this.index] = value
    if (++this.index === history.length) this.index = 0
    return aligned
  }
  /** Preserve each control alongside the sample it affects. Looking up an
   * earlier time instead would lose follower history and wrap incorrectly
   * when the insert latency straddles a loop seam. Read once per sample. */
  align(samples: number) {
    if (samples && this.lane) this.history = new Float64Array(samples)
  }
  reset() {
    this.index = -1
  }
  inherit(prior: Control) {
    if (!this.history || prior.history?.length !== this.history.length) return
    this.history.set(prior.history)
    this.index = prior.index
  }
}

export abstract class Base {
  readonly type: string
  readonly id: string
  readonly wet: number
  readonly rate: number
  readonly latency: number = 0
  readonly tail: number
  readonly p: Record<string, Control> = Object.create(null)
  readonly automated: boolean
  reduction = 0
  constructor(effect: Effect, rate: number, lanes: Lane[], tempo?: TempoMap) {
    this.type = effect.type
    this.id = effect.id
    this.wet = bound(effect.wet ?? effectSpecs[this.type].wet, 0, 1)
    this.rate = rate
    this.tail = effectTail(effect, rate)
    let automated = false
    for (const key of Object.keys(effectSpecs[this.type].params)) {
      this.p[key] = new Control(key, effect, lanes, tempo)
      if (this.p[key].lane) automated = true
    }
    this.automated = automated
  }
  reset() {
    this.reduction = 0
    if (this.automated) for (const key in this.p) this.p[key].reset()
  }
  protected inheritControls(prior: Base) {
    if (this.automated) for (const key in this.p) this.p[key].inherit(prior.p[key])
  }
}
