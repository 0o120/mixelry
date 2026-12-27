import { Base, type Processor, type Stereo } from './effect-core'
import { bound, cycleAt, flushTiny, gain } from './math'
import { oscillator } from './oscillator'

function coefficient(seconds: number, rate: number) {
  return Math.exp(-1 / (rate * seconds))
}
function compress(peak: number, threshold: number, ratio: number) {
  if (peak <= threshold || ratio <= 1) return 1
  return (threshold / peak) ** (1 - 1 / ratio)
}

export class Gate extends Base {
  private level = 0
  private hold = 0
  private peak = 0
  reset() {
    this.level = this.hold = this.peak = this.reduction = 0
  }
  inherit(prior: Processor) {
    if (!(prior instanceof Gate)) return
    this.level = prior.level
    this.hold = prior.hold
    this.peak = prior.peak
  }
  process({ l, r }: Stereo, side: Stereo | undefined, n: number, frame: number, step: number) {
    const p = this.p,
      gate = this.type === 'gate'
    const a = side?.l ?? l,
      b = side?.r ?? r
    const detector = coefficient(0.008, this.rate)
    let threshold = gain(p.threshold.base),
      floor = gain(-p.range.base)
    let attack = coefficient(p.attack.base, this.rate),
      release = coefficient(p.release.base, this.rate)
    for (let i = 0; i < n; i++) {
      const t = frame + i * step
      if (this.automated) {
        threshold = gain(p.threshold.at(t))
        floor = gain(-p.range.at(t))
        attack = coefficient(p.attack.at(t), this.rate)
        release = coefficient(p.release.at(t), this.rate)
      }
      const peak = Math.max(Math.abs(a[i]), Math.abs(b[i]))
      this.peak = Math.max(peak, this.peak * detector)
      let desired: number
      if (gate) {
        if (this.peak >= threshold) this.hold = Math.round(p.hold.at(t) * this.rate)
        else if (this.hold > 0) this.hold--
        desired = this.hold || this.peak >= threshold ? 1 : floor
      } else {
        desired = this.peak >= threshold ? 1 : Math.max(floor, (this.peak / threshold) ** (p.ratio.at(t) - 1))
      }
      this.level = desired + (this.level - desired) * (this.level < desired ? attack : release)
      const g = 1 + (this.level - 1) * this.wet
      l[i] *= g
      r[i] *= g
    }
    if (this.peak < 1e-25) this.peak = 0
    this.reduction = -20 * Math.log10(Math.max(this.level, 1e-9))
  }
}

/** A topology-preserving state-variable band filter. The band output is
 * normalized so its gain is unity at the center frequency. */
class Band {
  private a = 0
  private b = 0
  reset() {
    this.a = this.b = 0
  }
  inherit(old: Band) {
    this.a = old.a
    this.b = old.b
  }
  sample(x: number, g: number, k: number, norm: number, high: boolean) {
    if (high) {
      // Complementary one-pole split. Subtracting the output of a two-pole
      // high pass from the dry path causes a boost around the crossover.
      const low = (g * x + this.b) / (1 + g)
      this.b = 2 * low - this.b
      if (Math.abs(this.b) < 1e-27) this.b = 0
      return x - low
    }
    const band = (this.a + g * (x - this.b)) * norm
    const lo = this.b + g * band
    this.a = 2 * band - this.a
    this.b = 2 * lo - this.b
    if (Math.abs(this.a) < 1e-27) this.a = 0
    if (Math.abs(this.b) < 1e-27) this.b = 0
    return band * k
  }
}

export class DynamicTone extends Base {
  private mainL = new Band()
  private mainR = new Band()
  private triggerL = new Band()
  private triggerR = new Band()
  private level = 1
  reset() {
    this.level = 1
    this.reduction = 0
    this.mainL.reset()
    this.mainR.reset()
    this.triggerL.reset()
    this.triggerR.reset()
  }
  inherit(prior: Processor) {
    if (!(prior instanceof DynamicTone)) return
    this.level = prior.level
    this.mainL.inherit(prior.mainL)
    this.mainR.inherit(prior.mainR)
    this.triggerL.inherit(prior.triggerL)
    this.triggerR.inherit(prior.triggerR)
  }
  process({ l, r }: Stereo, side: Stereo | undefined, n: number, frame: number, step: number) {
    const p = this.p,
      deess = this.type === 'deesser'
    let threshold = gain(p.threshold.base)
    let attack = coefficient(p.attack.base, this.rate),
      release = coefficient(p.release.base, this.rate)
    let g = Math.tan(Math.PI * Math.min(0.45, p.freq.base / this.rate))
    let k = deess ? Math.SQRT2 : 1 / p.q.base
    let norm = 1 / (1 + g * (g + k))
    let change = deess ? -1 : gain(p.gain.base) - 1
    for (let i = 0; i < n; i++) {
      const t = frame + i * step
      if (this.automated) {
        threshold = gain(p.threshold.at(t))
        attack = coefficient(p.attack.at(t), this.rate)
        release = coefficient(p.release.at(t), this.rate)
        g = Math.tan(Math.PI * Math.min(0.45, p.freq.at(t) / this.rate))
        k = deess ? Math.SQRT2 : 1 / p.q.at(t)
        norm = 1 / (1 + g * (g + k))
        if (!deess) change = gain(p.gain.at(t)) - 1
      }
      const a = this.mainL.sample(l[i], g, k, norm, deess)
      const b = this.mainR.sample(r[i], g, k, norm, deess)
      const x = side ? this.triggerL.sample(side.l[i], g, k, norm, deess) : a
      const y = side ? this.triggerR.sample(side.r[i], g, k, norm, deess) : b
      const target = compress(Math.max(Math.abs(x), Math.abs(y)), threshold, p.ratio.at(t))
      this.level = target + (this.level - target) * (this.level > target ? attack : release)
      const amount = (1 - this.level) * change * this.wet
      l[i] += a * amount
      r[i] += b * amount
    }
    this.reduction = -20 * Math.log10(Math.max(1e-9, 1 + (1 - this.level) * change))
  }
}

/** Complementary residual crossovers retain the unprocessed sum. Every
 * band has a separate stereo-linked gain envelope. */
export class Multiband extends Base {
  private readonly low = new Float64Array(2)
  private readonly high = new Float64Array(2)
  private readonly levels = new Float64Array([1, 1, 1])
  private readonly makeup = new Float64Array(3)
  private readonly left = new Float64Array(3)
  private readonly right = new Float64Array(3)
  private split(value: number, channel: number, bands: Float64Array, a: number, b: number) {
    this.low[channel] += a * (value - this.low[channel])
    this.high[channel] += b * (value - this.high[channel])
    bands[0] = this.low[channel]
    bands[1] = this.high[channel] - this.low[channel]
    bands[2] = value - this.high[channel]
  }
  reset() {
    this.reduction = 0
    this.low.fill(0)
    this.high.fill(0)
    this.levels.fill(1)
  }
  inherit(prior: Processor) {
    if (!(prior instanceof Multiband)) return
    this.low.set(prior.low)
    this.high.set(prior.high)
    this.levels.set(prior.levels)
  }
  process({ l, r }: Stereo, _side: Stereo | undefined, n: number, frame: number, step: number) {
    const p = this.p
    const x = this.left,
      y = this.right,
      levels = this.levels,
      makeup = this.makeup
    let a = 0,
      b = 0,
      threshold = 0,
      attack = 0,
      release = 0,
      ratio = 0
    for (let i = 0; i < n; i++) {
      if (!i || this.automated) {
        const t = frame + step * i
        a = 1 - Math.exp((-2 * Math.PI * p.lowHz.at(t)) / this.rate)
        b = 1 - Math.exp((-2 * Math.PI * p.highHz.at(t)) / this.rate)
        threshold = gain(p.threshold.at(t))
        attack = coefficient(p.attack.at(t), this.rate)
        release = coefficient(p.release.at(t), this.rate)
        ratio = p.ratio.at(t)
        makeup[0] = gain(p.lowGain.at(t))
        makeup[1] = gain(p.midGain.at(t))
        makeup[2] = gain(p.highGain.at(t))
      }
      this.split(l[i], 0, x, a, b)
      this.split(r[i], 1, y, a, b)
      let left = 0,
        right = 0
      for (let k = 0; k < 3; k++) {
        const target = compress(Math.max(Math.abs(x[k]), Math.abs(y[k])), threshold, ratio)
        levels[k] = target + (levels[k] - target) * (levels[k] > target ? attack : release)
        left += x[k] * levels[k] * makeup[k]
        right += y[k] * levels[k] * makeup[k]
      }
      l[i] += (left - l[i]) * this.wet
      r[i] += (right - r[i]) * this.wet
    }
    this.reduction = -20 * Math.log10(Math.max(1e-9, Math.min(levels[0], levels[1], levels[2])))
    for (let i = 0; i < 2; i++) {
      this.low[i] = flushTiny(this.low[i])
      this.high[i] = flushTiny(this.high[i])
    }
  }
}

export class Transient extends Base {
  private fast = 0
  private slow = 0
  reset() {
    this.fast = this.slow = 0
  }
  inherit(prior: Processor) {
    if (!(prior instanceof Transient)) return
    this.fast = prior.fast
    this.slow = prior.slow
  }
  process({ l, r }: Stereo, side: Stereo | undefined, n: number, frame: number, step: number) {
    const p = this.p,
      a = side?.l ?? l,
      b = side?.r ?? r
    const fast = coefficient(0.006, this.rate),
      hold = coefficient(0.022, this.rate)
    let release = coefficient(p.release.base, this.rate)
    for (let i = 0; i < n; i++) {
      const t = frame + i * step
      if (this.automated) release = coefficient(p.release.at(t), this.rate)
      const x = Math.max(Math.abs(a[i]), Math.abs(b[i]))
      this.fast = Math.max(x, this.fast * fast)
      this.slow = x + (this.slow - x) * (x > this.slow ? hold : release)
      const onset = bound(1 - this.slow / Math.max(1e-10, this.fast), 0, 1)
      const amp = gain(p.attackDb.at(t) * onset + p.sustainDb.at(t) * (1 - onset))
      const g = 1 + this.wet * (amp - 1)
      l[i] *= g
      r[i] *= g
    }
    this.fast = flushTiny(this.fast)
    this.slow = flushTiny(this.slow)
  }
}

class ChannelBand {
  readonly modulator = new Band()
  readonly modulatorR = new Band()
  readonly left = new Band()
  readonly right = new Band()
  readonly source: number
  readonly carrier: number
  readonly normA: number
  readonly normB: number
  readonly width: number
  energy = 0
  constructor(hz: number, rate: number, shift: number, count: number) {
    this.source = Math.tan(Math.PI * Math.min(0.43, hz / rate))
    this.carrier = Math.tan(Math.PI * Math.min(0.43, (hz * 2 ** (shift / 12)) / rate))
    this.width = 5.5 / count
    this.normA = 1 / (1 + this.source * (this.source + this.width))
    this.normB = 1 / (1 + this.carrier * (this.carrier + this.width))
  }
}

/** The main input supplies articulation. The carrier is the sidechain or
 * an internal band-limited saw when no sidechain is routed. */
export class Vocoder extends Base {
  private phase = NaN
  private readonly count = Math.round(this.p.bands.base)
  private readonly bands = Array.from(
    { length: this.count },
    (_, i) =>
      new ChannelBand(
        85 * (Math.min(11000, this.rate * 0.42) / 85) ** (i / (this.count - 1)),
        this.rate,
        this.p.shift.base,
        this.count,
      ),
  )
  reset() {
    this.phase = NaN
    for (let i = 0; i < this.bands.length; i++) {
      const b = this.bands[i]
      b.left.reset()
      b.right.reset()
      b.modulator.reset()
      b.modulatorR.reset()
      b.energy = 0
    }
  }
  inherit(prior: Processor) {
    if (!(prior instanceof Vocoder) || this.bands.length !== prior.bands.length) return
    this.phase = prior.phase
    for (let i = 0; i < this.bands.length; i++) {
      const b = this.bands[i],
        old = prior.bands[i]
      b.left.inherit(old.left)
      b.right.inherit(old.right)
      b.modulator.inherit(old.modulator)
      b.modulatorR.inherit(old.modulatorR)
      b.energy = old.energy
    }
  }
  process({ l, r }: Stereo, side: Stereo | undefined, n: number, frame: number, step: number) {
    const p = this.p
    let attack = coefficient(p.attack.base, this.rate),
      release = coefficient(p.release.base, this.rate)
    let output = gain(p.output.base)
    if (!Number.isFinite(this.phase)) this.phase = cycleAt(frame, step, p.carrierHz.base / this.rate)
    for (let i = 0; i < n; i++) {
      const t = frame + i * step
      if (this.automated) {
        attack = coefficient(p.attack.at(t), this.rate)
        release = coefficient(p.release.at(t), this.rate)
        output = gain(p.output.at(t))
      }
      const increment = p.carrierHz.at(t) / this.rate
      const a = side ? side.l[i] : oscillator(1, this.phase, increment)
      const b = side ? side.r[i] : a
      this.phase += increment
      this.phase -= Math.floor(this.phase)
      let x = 0,
        y = 0
      for (let j = 0; j < this.bands.length; j++) {
        const band = this.bands[j]
        const ml = band.modulator.sample(l[i], band.source, band.width, band.normA, false)
        const mr = band.modulatorR.sample(r[i], band.source, band.width, band.normA, false)
        // Derive the articulation envelope from stereo energy. Averaging
        // the waveforms here can erase an opposite-polarity source.
        const v = Math.sqrt(0.5 * (ml * ml + mr * mr))
        const env = v + (band.energy - v) * (v > band.energy ? attack : release)
        band.energy = env > 1e-25 ? env : 0
        x += band.left.sample(a, band.carrier, band.width, band.normB, false) * env
        y += band.right.sample(b, band.carrier, band.width, band.normB, false) * env
      }
      l[i] += (x * output - l[i]) * this.wet
      r[i] += (y * output - r[i]) * this.wet
    }
  }
}
