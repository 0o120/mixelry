import type { Effect, Lane, Song } from '../model'
import type { TempoMap } from '../engine/time'
import { Base, type Processor, type Stereo } from '../engine/effect-core'
import { allowedNotes, ChordMasks, voiceRanges, voiceSettings, type VoiceSettings } from './settings'
import { VocalKernel } from './dsp/kernel'

/** Keep the pitch class schedule out of the inner sample loop. Intervals
 * arrive split at tempo-wrapped input and output boundaries by Renderer.
 * The worklet and offline renderer share this exact adapter. */
const QUANTUM = 16
export class VocalProcessor extends Base {
  readonly vocal: VocalKernel
  readonly latency: number
  private scale: number
  private settings: VoiceSettings
  private range: (typeof voiceRanges)[number]
  private readonly chords?: ChordMasks
  private readonly a = new Float64Array(QUANTUM)
  private readonly b = new Float64Array(QUANTUM)
  private held = 0
  private amount = 0
  private speed = 0
  private vibrato = 0
  private formant = 0
  private protect = 0
  mask: number
  constructor(effect: Effect, rate: number, lanes: Lane[], map?: TempoMap, chords?: Song['chords']) {
    super(effect, rate, lanes, map)
    this.settings = voiceSettings(effect)
    const { params: p } = this.settings
    this.vocal = new VocalKernel(rate)
    this.latency = this.vocal.latency
    this.mask = this.scale = allowedNotes(p)
    this.range = voiceRanges[p.range]
    if (p.follow && map && chords?.length) this.chords = new ChordMasks(chords, map)
    for (const control of Object.values(this.p)) control.align(this.latency)
  }
  reset() {
    super.reset()
    this.vocal.reset()
    this.held = 0
    this.mask = this.scale
  }
  /** Scalar moves keep the detector, phase, delay and formant history.
   * The control thread sends a new graph for automation or a change
   * to the chord follower, which needs a compiled time map. */
  adjust(effect: Effect) {
    if (this.automated) return
    this.held = 0
    this.settings = voiceSettings(effect)
    const p = this.settings.params
    this.mask = this.scale = allowedNotes(p)
    this.range = voiceRanges[p.range]
  }
  inherit(other: Processor) {
    if (!(other instanceof VocalProcessor) || this.rate !== other.rate) return
    this.inheritControls(other)
    this.vocal.inherit(other.vocal)
    if (this.automated && other.automated) {
      this.held = other.held
      this.amount = other.amount
      this.speed = other.speed
      this.vibrato = other.vibrato
      this.formant = other.formant
      this.protect = other.protect
    }
  }
  process(
    bus: Stereo,
    _side: Stereo | undefined,
    n: number,
    frame: number,
    step: number,
    out = frame - this.latency * step,
  ) {
    const { l, r } = bus,
      p = this.p,
      range = this.range
    const controls = this.settings.params
    if (!this.automated && (!this.chords || this.chords.next(out) > out + (n - 1) * step)) {
      this.mask = this.chords?.at(out) || this.scale
      this.vocal.process(
        l,
        r,
        n,
        this.mask,
        controls.amount / 100,
        controls.speed,
        controls.vibrato / 100,
        controls.formant / 100,
        controls.protect / 100,
        range.low,
        range.high,
        this.settings.wet,
      )
      return
    }
    let start = 0
    while (start < n) {
      const at = out + start * step
      if (this.chords) this.mask = this.chords.at(at) || this.scale
      let count = Math.min(n - start, this.held || QUANTUM)
      if (this.chords && step > 0)
        count = Math.min(count, Math.max(1, Math.ceil((this.chords.next(at) - at) / step - 1e-8)))
      for (let i = 0; i < count; i++) {
        const t = frame + (start + i) * step
        const amount = this.automated ? p.amount.at(t) : controls.amount,
          speed = this.automated ? p.speed.at(t) : controls.speed,
          vibrato = this.automated ? p.vibrato.at(t) : controls.vibrato,
          formant = this.automated ? p.formant.at(t) : controls.formant,
          protect = this.automated ? p.protect.at(t) : controls.protect
        if (!this.held) {
          this.amount = amount / 100
          this.speed = speed
          this.vibrato = vibrato / 100
          this.formant = formant / 100
          this.protect = protect / 100
          this.held = QUANTUM
        }
        this.held--
        this.a[i] = l[start + i]
        this.b[i] = r[start + i]
      }
      this.vocal.process(
        this.a,
        this.b,
        count,
        this.mask,
        this.amount,
        this.speed,
        this.vibrato,
        this.formant,
        this.protect,
        range.low,
        range.high,
        this.settings.wet,
      )
      for (let i = 0; i < count; i++) {
        l[start + i] = this.a[i]
        r[start + i] = this.b[i]
      }
      start += count
    }
  }
}

/** Isolated headphone path. The source arrays are read-only. Unplug,
 * disarm and source changes clear the delay so old audio cannot reappear. */
export class MonitoredVoice {
  readonly kernel: VocalKernel
  private settings: VoiceSettings
  mask = 0
  private classes = 4095
  private width = 0
  private channel = -1
  readonly planes = [new Float32Array(1024), new Float32Array(1024)]
  constructor(rate: number, settings: VoiceSettings, channel: number) {
    this.kernel = new VocalKernel(rate)
    this.settings = settings
    this.set(settings, channel)
  }
  set(settings: VoiceSettings, channel: number) {
    if (this.channel !== channel) this.clear()
    this.settings = settings
    this.channel = channel
    this.classes = allowedNotes(settings.params)
  }
  clear() {
    this.width = 0
    this.kernel.reset()
  }
  run(input: Float32Array[], n: number, chord = 0) {
    if (n > 1024 || this.channel >= input.length || !input.length) {
      if (this.width) this.clear()
      return
    }
    if (this.width !== input.length) {
      this.kernel.reset()
      this.width = input.length
    }
    const a = input[Math.max(0, this.channel)],
      b = this.channel < 0 && input.length > 1 ? input[1] : a
    const [l, r] = this.planes
    for (let i = 0; i < n; i++) {
      l[i] = a[i]
      r[i] = b[i]
    }
    const p = this.settings.params,
      range = voiceRanges[p.range]
    this.mask = (p.follow && chord) || this.classes
    this.kernel.process(
      l,
      r,
      n,
      this.mask,
      p.amount / 100,
      p.speed,
      p.vibrato / 100,
      p.formant / 100,
      p.protect / 100,
      range.low,
      range.high,
      this.settings.wet,
    )
    return this.planes
  }
}
