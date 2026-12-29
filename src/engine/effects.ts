import type { Effect, Lane, Song } from '../model'
import { VocalProcessor } from '../vocal/processor'
import { VOCAL } from '../vocal/settings'
import { runtimeState } from '../processor-state'
import { bound, gain, flushTiny, saturate } from './math'
import type { TempoMap } from './time'
import { Base, oversampleFactor, type Processor, type Stereo } from './effect-core'
import { DynamicTone, Gate, Multiband, Transient, Vocoder } from './dynamics'
import { Image, Modulation, PitchEcho, Room } from './space'
import { tremolo } from './plugins'
import { Nonlinear } from './nonlinear'
import { Convolution } from './convolution'
import type { SourceMap } from './pages'
export * from './effect-core'

export * from './biquad'

/** State-variable filters share two trapezoidal integrators across their
 * fixed, automated and live-slewed paths. Retaining physical state avoids
 * transferring coefficient-dependent direct-form memories on a live edit.
 */
class Filter extends Base {
  private l1 = 0
  private l2 = 0
  private r1 = 0
  private r2 = 0
  private g = 0
  private norm = 1
  private dry = 1
  private band = 0
  private low = 0
  private freq = this.p.freq.base
  private q = this.p.q.base
  private db = this.p.gain?.base ?? 0
  private blend = this.wet
  private targetHz = this.freq
  private targetQ = this.q
  private targetDb = this.db
  private targetWet = this.blend
  private freqRatio = 1
  private remaining = 0
  constructor(effect: Effect, rate: number, lanes: Lane[], tempo?: TempoMap) {
    super(effect, rate, lanes, tempo)
    this.coefficients(this.freq, this.q, this.db, this.blend)
  }
  private coefficients(freq: number, q: number, db: number, wet: number) {
    let g = Math.tan(Math.PI * Math.min(0.49, freq / this.rate))
    let k = 1 / q
    let dry = 1,
      band = 0,
      low = 0
    switch (this.type) {
      case 'lowpass':
        dry = 0
        low = 1
        break
      case 'highpass':
        band = -k
        low = -1
        break
      case 'notch':
        band = -k
        break
      default: {
        const a = gain(db * 0.5)
        if (this.type === 'lowShelf') {
          g /= Math.sqrt(a)
          band = k * (a - 1)
          low = a * a - 1
        } else if (this.type === 'highShelf') {
          g *= Math.sqrt(a)
          dry = a * a
          band = k * a * (1 - a)
          low = 1 - dry
        } else {
          k /= a
          band = k * (a * a - 1)
        }
      }
    }
    this.g = g
    this.norm = 1 / (1 + g * (g + k))
    this.dry = 1 + (dry - 1) * wet
    this.band = band * wet
    this.low = low * wet
  }
  private settle() {
    this.freq = this.targetHz
    this.q = this.targetQ
    this.db = this.targetDb
    this.blend = this.targetWet
    this.remaining = 0
    this.coefficients(this.freq, this.q, this.db, this.blend)
  }
  adjust(effect: Effect, frames: number) {
    this.targetHz = bound(effect.params.freq ?? this.p.freq.spec.default, 20, 20000)
    this.targetQ = bound(effect.params.q ?? this.p.q.spec.default, 0.1, 20)
    this.targetDb = bound(effect.params.gain ?? this.p.gain?.spec.default ?? 0, -24, 24)
    this.targetWet = bound(effect.wet ?? 1, 0, 1)
    this.remaining = frames
    if (!frames) this.settle()
    else this.freqRatio = (this.targetHz / this.freq) ** (1 / frames)
  }
  reset() {
    this.l1 = this.l2 = this.r1 = this.r2 = 0
    if (this.remaining) this.settle()
  }
  inherit(prior: Processor) {
    if (!(prior instanceof Filter)) return
    this.l1 = prior.l1
    this.l2 = prior.l2
    this.r1 = prior.r1
    this.r2 = prior.r2
    if (
      prior.remaining &&
      this.targetHz === prior.targetHz &&
      this.targetQ === prior.targetQ &&
      this.targetDb === prior.targetDb &&
      this.targetWet === prior.targetWet
    ) {
      this.freq = prior.freq
      this.q = prior.q
      this.db = prior.db
      this.blend = prior.blend
      this.freqRatio = prior.freqRatio
      this.remaining = prior.remaining
    }
  }
  process({ l, r }: Stereo, _side: Stereo | undefined, size: number, frame: number, step: number) {
    let l1 = this.l1,
      l2 = this.l2,
      r1 = this.r1,
      r2 = this.r2
    if (!this.automated && !this.remaining && this.low === 0 && this.dry === 1) {
      // The common static bell / notch case only needs a band coefficient.
      const { g, norm, band } = this
      for (let i = 0; i < size; i++) {
        const a = l[i],
          b = r[i]
        const bl = (l1 + g * (a - l2)) * norm
        const br = (r1 + g * (b - r2)) * norm
        l1 = 2 * bl - l1
        l2 += 2 * g * bl
        r1 = 2 * br - r1
        r2 += 2 * g * br
        l[i] = a + band * bl
        r[i] = b + band * br
      }
    } else {
      for (let i = 0; i < size; i++) {
        if (this.automated) {
          const t = frame + i * step
          this.coefficients(this.p.freq.at(t), this.p.q.at(t), this.p.gain?.at(t) ?? 0, this.wet)
        } else if (this.remaining) {
          if (this.remaining === 1) this.settle()
          else {
            this.freq *= this.freqRatio
            this.q += (this.targetQ - this.q) / this.remaining
            this.db += (this.targetDb - this.db) / this.remaining
            this.blend += (this.targetWet - this.blend) / this.remaining
            this.remaining--
            this.coefficients(this.freq, this.q, this.db, this.blend)
          }
        }
        const a = l[i],
          b = r[i]
        const bl = (l1 + this.g * (a - l2)) * this.norm
        const br = (r1 + this.g * (b - r2)) * this.norm
        const loL = l2 + this.g * bl,
          loR = r2 + this.g * br
        l1 = 2 * bl - l1
        l2 += 2 * this.g * bl
        r1 = 2 * br - r1
        r2 += 2 * this.g * br
        l[i] = this.dry * a + this.band * bl + this.low * loL
        r[i] = this.dry * b + this.band * br + this.low * loR
      }
    }
    this.l1 = Math.abs(l1) > 1e-30 ? l1 : 0
    this.l2 = Math.abs(l2) > 1e-30 ? l2 : 0
    this.r1 = Math.abs(r1) > 1e-30 ? r1 : 0
    this.r2 = Math.abs(r2) > 1e-30 ? r2 : 0
  }
}

class Delay extends Base {
  private readonly length = 1 + Math.ceil(this.rate * (this.p.time.lane ? 2 : this.p.time.base))
  private readonly left = new Float32Array(this.length)
  private readonly right = new Float32Array(this.length)
  private head = 0
  inherit(prior: Processor) {
    if (!(prior instanceof Delay)) return
    if (this.length === prior.length) {
      this.head = prior.head
      this.left.set(prior.left)
      this.right.set(prior.right)
    } else {
      const n = Math.min(this.length, prior.length)
      for (let i = 1; i <= n; i++) {
        const src = (prior.head - i + prior.length) % prior.length
        this.left[this.length - i] = prior.left[src]
        this.right[this.length - i] = prior.right[src]
      }
    }
  }
  reset() {
    this.head = 0
    this.left.fill(0)
    this.right.fill(0)
  }
  process({ l, r }: Stereo, _side: Stereo | undefined, size: number, frame: number, step: number) {
    const wet = this.wet,
      left = this.left,
      right = this.right
    let head = this.head
    for (let i = 0; i < size; i++) {
      const t = frame + i * step
      const fb = this.p.feedback.at(t)
      const samples = this.p.time.at(t) * this.rate
      let read = head - Math.max(1, this.p.time.lane?.activeAt(t) ? samples : Math.round(samples))
      if (read < 0) read += this.length
      const index = Math.floor(read)
      const next = index + 1 === this.length ? 0 : index + 1
      const fraction = read - index
      const a = left[index] + (left[next] - left[index]) * fraction
      const b = right[index] + (right[next] - right[index]) * fraction
      left[head] = flushTiny(l[i] + a * fb)
      right[head] = flushTiny(r[i] + b * fb)
      l[i] = l[i] * (1 - wet) + a * wet
      r[i] = r[i] * (1 - wet) + b * wet
      if (++head >= this.length) head = 0
    }
    this.head = head
  }
}

class Compressor extends Base {
  private level = 1
  reset() {
    this.level = 1
    this.reduction = 0
  }
  inherit(prior: Processor) {
    if (prior instanceof Compressor) this.level = prior.level
  }
  process({ l, r }: Stereo, side: Stereo | undefined, size: number, frame: number, step: number) {
    const detectorL = side?.l ?? l,
      detectorR = side?.r ?? r
    const limiter = this.type === 'limiter',
      wet = this.wet
    let level = this.level
    let threshold = gain(this.p.threshold.base)
    let ratio = limiter ? 1 : 1 - 1 / this.p.ratio.base
    let makeup = limiter ? 1 : gain(this.p.makeup.base)
    let attack = limiter ? 0 : Math.exp(-1 / (this.rate * this.p.attack.base))
    let release = Math.exp(-1 / (this.rate * this.p.release.base))
    for (let i = 0; i < size; i++) {
      if (this.automated) {
        const t = frame + i * step
        threshold = gain(this.p.threshold.at(t))
        release = Math.exp(-1 / (this.rate * this.p.release.at(t)))
        if (!limiter) {
          ratio = 1 - 1 / this.p.ratio.at(t)
          makeup = gain(this.p.makeup.at(t))
          attack = Math.exp(-1 / (this.rate * this.p.attack.at(t)))
        }
      }
      const key = Math.max(Math.abs(detectorL[i]), Math.abs(detectorR[i]))
      const peak = limiter && side ? Math.max(key, Math.abs(l[i]), Math.abs(r[i])) : key
      const desired = peak > threshold ? (limiter ? threshold / peak : (threshold / peak) ** ratio) : 1
      level = desired + (level - desired) * (level > desired ? attack : release)
      const a = 1 - wet + level * makeup * wet
      l[i] *= a
      r[i] *= a
    }
    this.level = level
    this.reduction = -20 * Math.log10(Math.max(1e-12, level))
  }
}

/** Stereo-linked sample peak limiter. The sliding maximum deque bounds
 * detector cost without an O(lookahead) scan on each sample. The latency is
 * explicit and compensated by the rack, including all dry taps. */
class AnticipatingLimiter extends Base {
  readonly latency = Math.max(1, Math.round((this.p.lookahead.base * this.rate) / 1000))
  private readonly length = this.latency + 1
  private readonly l = new Float64Array(this.length)
  private readonly r = new Float64Array(this.length)
  private readonly peaks = new Float64Array(this.length)
  private readonly stamps = new Float64Array(this.length)
  private readonly demand = new Float64Array(this.length)
  private count = 0
  private first = 0
  private size = 0
  private level = 1
  inherit(prior: Processor) {
    if (!(prior instanceof AnticipatingLimiter) || prior.latency !== this.latency) return
    this.l.set(prior.l)
    this.r.set(prior.r)
    this.peaks.set(prior.peaks)
    this.stamps.set(prior.stamps)
    this.demand.set(prior.demand)
    this.count = prior.count
    this.first = prior.first
    this.size = prior.size
    this.level = prior.level
  }
  reset() {
    this.count = this.first = this.size = this.reduction = 0
    this.l.fill(0)
    this.r.fill(0)
    this.demand.fill(0)
    this.level = 1
  }
  process({ l, r }: Stereo, side: Stereo | undefined, size: number, frame: number, step: number) {
    const capacity = this.length
    let threshold = gain(this.p.threshold.base)
    let release = Math.exp(-1 / (this.rate * this.p.release.base))
    for (let i = 0; i < size; i++) {
      if (this.automated) {
        const t = frame + i * step
        threshold = gain(this.p.threshold.at(t))
        release = Math.exp(-1 / (this.rate * this.p.release.at(t)))
      }
      const position = this.count++
      const main = Math.max(Math.abs(l[i]), Math.abs(r[i]))
      const peak = (side ? Math.max(main, Math.abs(side.l[i]), Math.abs(side.r[i])) : main) / threshold
      if (this.size && this.stamps[this.first] < position - this.latency) {
        this.first = (this.first + 1) % capacity
        this.size--
      }
      while (this.size && this.peaks[(this.first + this.size - 1) % capacity] <= peak) this.size--
      const next = (this.first + this.size) % capacity
      this.peaks[next] = peak
      this.stamps[next] = position
      this.size++
      const target = 1 / Math.max(1, this.peaks[this.first])
      const write = position % capacity,
        read = (write + 1) % capacity
      // Retain each incoming sample's own ceiling. Re-reading the current
      // automation value after a lookahead delay would offset the ceiling.
      const current = 1 / Math.max(1, this.demand[read])
      this.demand[write] = peak
      if (this.level > target) {
        const until = this.stamps[this.first] - position + this.latency
        // At the deadline assign the exact gain. Subtracting nearly equal
        // values here can cancel an extremely small valid gain to zero.
        this.level = until ? (this.level * until + target) / (until + 1) : target
      } else this.level = target + (this.level - target) * release
      this.level = Math.min(current, this.level)
      this.l[write] = l[i]
      this.r[write] = r[i]
      const amp = 1 - this.wet + this.wet * this.level
      l[i] = this.l[read] * amp
      r[i] = this.r[read] * amp
    }
    this.reduction = -20 * Math.log10(Math.max(1e-12, this.level))
  }
}

class Saturator extends Base {
  process({ l, r }: Stereo, _side: Stereo | undefined, size: number, frame: number, step: number) {
    let amount = gain(this.p.drive.base)
    const wet = this.wet
    for (let i = 0; i < size; i++) {
      if (this.automated) amount = gain(this.p.drive.at(frame + step * i))
      l[i] = saturate(l[i] * amount) * wet + l[i] * (1 - wet)
      r[i] = saturate(r[i] * amount) * wet + r[i] * (1 - wet)
    }
  }
}

export function prepareEffect(
  effect: Effect,
  rate: number,
  lanes: Lane[],
  tempo?: TempoMap,
  sources?: SourceMap,
  chords?: Song['chords'],
): Processor | undefined {
  if (!effect.enabled || effect.wet === 0) return
  const restored = runtimeState(effect)
  if (!restored) return
  effect = restored
  switch (effect.type) {
    case VOCAL:
      return new VocalProcessor(effect, rate, lanes, tempo, chords)
    case tremolo.id: {
      const controls = new PluginControls(effect, rate, lanes, tempo)
      return tremolo.prepare({ id: effect.id, sampleRate: rate, wet: controls.wet, controls: controls.p })
    }
    case 'eq':
    case 'lowShelf':
    case 'highShelf':
    case 'notch':
    case 'lowpass':
    case 'highpass':
      return new Filter(effect, rate, lanes, tempo)
    case 'delay':
      return new Delay(effect, rate, lanes, tempo)
    case 'limiter':
      return (effect.params.lookahead ?? 0) > 0
        ? new AnticipatingLimiter(effect, rate, lanes, tempo)
        : new Compressor(effect, rate, lanes, tempo)
    case 'compressor':
      return new Compressor(effect, rate, lanes, tempo)
    case 'saturation':
      return oversampleFactor(effect) > 1
        ? new Nonlinear(effect, rate, lanes, tempo)
        : new Saturator(effect, rate, lanes, tempo)
    case 'distortion':
    case 'amp':
      return new Nonlinear(effect, rate, lanes, tempo)
    case 'gate':
    case 'expander':
      return new Gate(effect, rate, lanes, tempo)
    case 'deesser':
    case 'dynamicEq':
      return new DynamicTone(effect, rate, lanes, tempo)
    case 'multiband':
      return new Multiband(effect, rate, lanes, tempo)
    case 'transient':
      return new Transient(effect, rate, lanes, tempo)
    case 'vocoder':
      return new Vocoder(effect, rate, lanes, tempo)
    case 'pitch':
      return new PitchEcho(effect, rate, lanes, tempo)
    case 'reverb':
      return new Room(effect, rate, lanes, tempo)
    case 'convolution': {
      const source = effect.assetId ? sources?.[effect.assetId] : undefined
      if (effect.assetId && !source) return
      return new Convolution(effect, rate, lanes, tempo, source)
    }
    case 'imaging':
      return new Image(effect, rate, lanes, tempo)
    case 'chorus':
    case 'flanger':
    case 'phaser':
      return new Modulation(effect, rate, lanes, tempo)
  }
}

class PluginControls extends Base {}
