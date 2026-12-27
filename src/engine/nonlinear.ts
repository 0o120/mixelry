import type { Effect, Lane } from '../model'
import { Base, oversamplingLatency, type Processor, type Stereo } from './effect-core'
import { bound, gain, saturate } from './math'
import type { TempoMap } from './time'

const orders = new Map<number, Float64Array>()
function lowpass(factor: number, latency: number) {
  const key = latency * 10 + factor
  const existing = orders.get(key)
  if (existing) return existing
  const half = (latency * factor) / 2
  const c = new Float64Array(2 * half + 1)
  const cutoff = 1 / factor
  for (let i = 0; i < c.length; i++) {
    const x = (i - half) * Math.PI
    const w = x / half
    const window = 0.35875 + 0.48829 * Math.cos(w) + 0.14128 * Math.cos(2 * w) + 0.01168 * Math.cos(3 * w)
    c[i] = x === 0 ? cutoff : i % factor === 0 ? 0 : (Math.sin(x * cutoff) / x) * window
  }
  for (let phase = 1; phase < factor; phase++) {
    let sum = 0
    for (let i = phase; i < c.length; i += factor) sum += c[i]
    for (let i = phase; i < c.length; i += factor) c[i] /= sum * factor
  }
  orders.set(key, c)
  return c
}

class Path {
  private readonly history: Float64Array
  private readonly coefficients: Float64Array
  private readonly high: Float64Array
  private cursor = 0
  private highIndex = 0
  private hp = 0
  private lp = 0
  private readonly factor: number
  private readonly amp: boolean
  private readonly clip: boolean
  private readonly bass: number
  dry = 0
  constructor(rate: number, factor: number, type: string) {
    this.factor = factor
    this.amp = type === 'amp'
    this.clip = type === 'distortion'
    this.bass = 1 - Math.exp((-2 * Math.PI * 74) / rate)
    const latency = oversamplingLatency(rate)
    this.history = new Float64Array(latency + 1)
    this.coefficients = lowpass(factor, latency)
    this.high = new Float64Array(this.coefficients.length)
  }
  reset() {
    this.cursor = this.highIndex = this.hp = this.lp = this.dry = 0
    this.history.fill(0)
    this.high.fill(0)
  }
  settle() {
    if (Math.abs(this.hp) < 1e-30) this.hp = 0
    if (Math.abs(this.lp) < 1e-30) this.lp = 0
  }
  inherit(other: Path) {
    if (other.factor !== this.factor) return
    this.history.set(other.history)
    this.high.set(other.high)
    this.cursor = other.cursor
    this.highIndex = other.highIndex
    this.hp = other.hp
    this.lp = other.lp
  }
  private distort(value: number, bias: number) {
    if (this.clip) return bound(value + bias, -1, 1) - bias
    return bias ? saturate(value + bias) - saturate(bias) : saturate(value)
  }
  process(x: number, drive: number, bias: number, tone: number) {
    if (this.factor === 1) {
      this.dry = x
      x = this.distort(x * drive, bias)
    } else {
      const c = this.coefficients,
        ring = this.history,
        hi = this.high,
        f = this.factor
      let out = 0
      ring[this.cursor] = x
      this.dry = ring[(this.cursor + 1) % ring.length]
      for (let phase = 0; phase < f; phase++) {
        if (phase) {
          let up = 0,
            index = this.cursor
          for (let i = phase; i < c.length; i += f) {
            up += c[i] * ring[index]
            if (--index < 0) index = ring.length - 1
          }
          hi[this.highIndex] = this.distort(up * f * drive, bias)
        } else {
          const sample = (this.cursor + ring.length - (ring.length >>> 1)) % ring.length
          hi[this.highIndex] = this.distort(ring[sample] * drive, bias)
          // The exact center sample is the only non-zero coefficient in
          // phase zero. Fold the symmetric pairs of the remaining phases.
          const half = c.length >>> 1
          out = hi[(this.highIndex + c.length - half) % c.length] / f
          for (let p = 1; p < f; p++) {
            let before = this.highIndex - p,
              after = this.highIndex + 1 + p
            for (let i = p; i < half; i += f) {
              if (before < 0) before += hi.length
              if (after >= hi.length) after -= hi.length
              out += c[i] * (hi[before] + hi[after])
              before -= f
              after += f
            }
          }
        }
        if (++this.highIndex === hi.length) this.highIndex = 0
      }
      if (++this.cursor === ring.length) this.cursor = 0
      x = out
    }
    if (this.amp) {
      this.hp += this.bass * (x - this.hp)
      this.lp += tone * (x - this.hp - this.lp)
      return this.lp
    }
    return x
  }
}

/** Linear phase interpolation and decimation around the nonlinearity.
 * A delayed dry sample preserves wet/dry alignment before compensation. */
export class Nonlinear extends Base {
  private readonly factor = Math.round(this.p.oversample.base)
  readonly latency = this.factor > 1 ? oversamplingLatency(this.rate) : 0
  private readonly left = new Path(this.rate, this.factor, this.type)
  private readonly right = new Path(this.rate, this.factor, this.type)
  constructor(effect: Effect, rate: number, lanes: Lane[], tempo?: TempoMap) {
    super(effect, rate, lanes, tempo)
    // The shaper follows the interpolator, halfway through the pair of
    // symmetric filters. The cabinet and output follow the decimator.
    this.p.drive.align(this.latency / 2)
    this.p.bias?.align(this.latency / 2)
    this.p.tone?.align(this.latency)
    this.p.output?.align(this.latency)
  }
  reset() {
    super.reset()
    this.left.reset()
    this.right.reset()
  }
  inherit(old: Processor) {
    if (!(old instanceof Nonlinear)) return
    this.inheritControls(old)
    this.left.inherit(old.left)
    this.right.inherit(old.right)
  }
  process({ l, r }: Stereo, _side: Stereo | undefined, length: number, frame: number, step: number) {
    const p = this.p,
      wet = this.wet
    let drive = 1,
      bias = 0,
      tone = 1,
      output = 1
    for (let i = 0; i < length; i++) {
      if (!i || this.automated) {
        const t = frame + i * step
        drive = gain(p.drive.at(t))
        bias = p.bias?.at(t) ?? 0
        if (p.tone) tone = 1 - Math.exp((-2 * Math.PI * p.tone.at(t)) / this.rate)
        if (p.output) output = gain(p.output.at(t))
      }
      const a = this.left.process(l[i], drive, bias, tone)
      const b = this.right.process(r[i], drive, bias, tone)
      l[i] = this.left.dry * (1 - wet) + a * wet * output
      r[i] = this.right.dry * (1 - wet) + b * wet * output
    }
    this.left.settle()
    this.right.settle()
  }
}
