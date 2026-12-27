import type { Effect, Lane } from '../model'
import { Base, type Processor, type Stereo } from './effect-core'
import { gain } from './math'
import type { Source } from './pages'
import type { TempoMap } from './time'

const B = 128
const N = 2 * B
const BINS = B + 1
const cos = Float64Array.from({ length: B }, (_, i) => Math.cos((Math.PI * i) / B))
const sin = Float64Array.from({ length: B }, (_, i) => Math.sin((Math.PI * i) / B))
const permutations = Uint16Array.from({ length: N }, (_, i) => {
  let r = 0
  for (let j = 1; j < N; j *= 2) {
    r = (r << 1) | (i & 1)
    i >>= 1
  }
  return r
})

function transform(re: Float64Array, im: Float64Array, inverse: boolean) {
  for (let i = 0; i < N; i++) {
    const p = permutations[i]
    if (i < p) {
      const a = re[i],
        b = im[i]
      re[i] = re[p]
      im[i] = im[p]
      re[p] = a
      im[p] = b
    }
  }
  for (let size = 1; size < N; size *= 2) {
    const stride = B / size
    for (let first = 0; first < N; first += 2 * size) {
      for (let i = first, k = 0; i < first + size; i++, k += stride) {
        const j = i + size,
          a = cos[k],
          b = inverse ? sin[k] : -sin[k]
        const x = re[j] * a - im[j] * b,
          y = re[j] * b + im[j] * a
        re[j] = re[i] - x
        im[j] = im[i] - y
        re[i] += x
        im[i] += y
      }
    }
  }
}

const TAPS = 112
const PHASES = 512
let delays: Float64Array | undefined
function fractionalDelays() {
  if (delays) return delays
  const table = new Float64Array((PHASES + 1) * TAPS)
  for (let p = 0; p <= PHASES; p++) {
    let sum = 0
    for (let i = 0; i < TAPS; i++) {
      const delta = i + 1 - TAPS / 2 - p / PHASES
      const x = delta * Math.PI,
        t = (2 * x) / TAPS
      const w = 0.35875 + 0.48829 * Math.cos(t) + 0.14128 * Math.cos(2 * t) + 0.01168 * Math.cos(3 * t)
      const v = delta === 0 ? 1 : Number.isInteger(delta) ? 0 : (Math.sin(x) / x) * w
      table[p * TAPS + i] = v
      sum += v
    }
    for (let i = 0; i < TAPS; i++) table[p * TAPS + i] /= sum
  }
  return (delays = table)
}

/** An IR is a sequence of signed delayed contributions. Move each tap by
 * its physical delay and preserve its signed sum. Resampling as a waveform
 * would discard the negative-time lobe of a direct impulse at sample zero.
 */
function impulse(rate: number, plane: number, data: Float32Array | undefined, sourceRate: number, n: number) {
  if (!data) {
    // A short original cabinet reflection for audition before loading an IR.
    const out = new Float32Array(n)
    out[0] = 0.82
    for (let i = 1; i < n; i++) {
      const t = i / rate
      out[i] = 0.053 * Math.exp(-t * 330) * Math.sin(2 * Math.PI * (410 + plane * 70) * t)
    }
    return out
  }
  if (sourceRate === rate) return data.subarray(0, n)
  const out = new Float64Array(n)
  const values = fractionalDelays()
  for (let i = 0; i < data.length && i * rate < n * sourceRate; i++) {
    if (data[i] === 0) continue
    const x = Math.min(n - 1, (i * rate) / sourceRate)
    const center = Math.floor(x)
    if (x === center) {
      out[center] += data[i]
      continue
    }
    const start = center + 1 - TAPS / 2
    const position = (x - center) * PHASES,
      index = Math.floor(position)
    const blend = position - index,
      tap = index * TAPS
    const lo = Math.max(0, -start),
      hi = Math.min(TAPS, n - start)
    let scale = data[i]
    if (lo || hi !== TAPS) {
      let sum = 0
      for (let j = lo; j < hi; j++) {
        const w = values[tap + j]
        sum += w + blend * (values[tap + TAPS + j] - w)
      }
      scale /= sum
    }
    for (let j = lo; j < hi; j++) {
      const w = values[tap + j]
      out[start + j] += scale * (w + blend * (values[tap + TAPS + j] - w))
    }
  }
  return out
}

class Kernel {
  readonly count: number
  readonly re: Float64Array
  readonly im: Float64Array
  constructor(ir: Float32Array | Float64Array) {
    this.count = Math.ceil(ir.length / B)
    this.re = new Float64Array(this.count * BINS)
    this.im = new Float64Array(this.count * BINS)
    const re = new Float64Array(N),
      im = new Float64Array(N)
    for (let i = 0; i < this.count; i++) {
      im.fill(0)
      re.fill(0)
      re.set(ir.subarray(i * B, (i + 1) * B))
      transform(re, im, false)
      this.re.set(re.subarray(0, BINS), i * BINS)
      this.im.set(im.subarray(0, BINS), i * BINS)
    }
  }
}

export type StereoKernel = { l: Kernel; r: Kernel; rate: number; frames: number }
export const IR_VARIANTS = 4
const bank = new WeakMap<Source, Map<string, StereoKernel>>()
const cabinet = new Map<string, StereoKernel>()
/** Two inserts can trim the same IR to different lengths. Retain a
 * bounded set of compiled spectra for each immutable source. */
export function installIR(source: Source, kernel: StereoKernel) {
  let variants = bank.get(source)
  if (!variants) {
    variants = new Map()
    bank.set(source, variants)
  }
  const key = kernel.rate + '/' + kernel.frames
  if (!variants.has(key) && variants.size >= IR_VARIANTS) variants.delete(variants.keys().next().value!)
  variants.set(key, kernel)
}
export function copyIR(kernel: StereoKernel, transfer: ArrayBuffer[]): StereoKernel {
  function copy(channel: Kernel) {
    const re = channel.re.slice(),
      im = channel.im.slice()
    transfer.push(re.buffer, im.buffer)
    return { count: channel.count, re, im }
  }
  const l = copy(kernel.l),
    r = kernel.l === kernel.r ? l : copy(kernel.r)
  return { l, r, rate: kernel.rate, frames: kernel.frames }
}
export function prepareIR(rate: number, seconds: number, source?: Source): StereoKernel {
  if (source?.stream) throw new Error('Choose an impulse response from a shorter resident source.')
  const a = source?.channels[0],
    b = source?.channels[1]
  const sourceRate = source?.rate || rate
  const frames = Math.max(
    1,
    Math.min(
      Math.round(seconds * rate),
      a ? Math.ceil(((a.length - 1) * rate) / sourceRate) + 1 : Math.ceil(rate * 0.035),
    ),
  )
  const key = rate + '/' + frames
  const cached = source ? bank.get(source)?.get(key) : cabinet.get(key)
  if (cached && cached.rate === rate && cached.frames === frames) return cached
  const l = new Kernel(impulse(rate, 0, a, sourceRate, frames))
  const r = a && !b ? l : new Kernel(impulse(rate, 1, b, sourceRate, frames))
  const result = { l, r, rate, frames }
  if (source) installIR(source, result)
  else {
    if (cabinet.size >= 8) cabinet.delete(cabinet.keys().next().value!)
    cabinet.set(key, result)
  }
  return result
}

class Partition {
  readonly kernel: Kernel
  readonly current = new Float64Array(B)
  readonly output = new Float64Array(B)
  private readonly overlap = new Float64Array(B)
  private readonly real = new Float64Array(N)
  private readonly imaginary = new Float64Array(N)
  private readonly inputRe: Float64Array
  private readonly inputIm: Float64Array
  private index = 0
  private active = 0
  constructor(kernel: Kernel) {
    this.kernel = kernel
    this.inputRe = new Float64Array(kernel.re.length)
    this.inputIm = new Float64Array(kernel.im.length)
  }
  reset() {
    this.current.fill(0)
    this.output.fill(0)
    this.overlap.fill(0)
    this.index = this.active = 0
  }
  inherit(other: Partition) {
    if (other.kernel.count !== this.kernel.count) return
    this.current.set(other.current)
    this.output.set(other.output)
    this.overlap.set(other.overlap)
    this.inputRe.set(other.inputRe)
    this.inputIm.set(other.inputIm)
    this.index = other.index
    this.active = other.active
  }
  step() {
    const re = this.real,
      im = this.imaginary
    const xr = this.inputRe,
      xi = this.inputIm
    const hr = this.kernel.re,
      hi = this.kernel.im
    const start = this.index * BINS
    re.set(this.current)
    re.fill(0, B)
    im.fill(0)
    transform(re, im, false)
    for (let k = 0; k < BINS; k++) {
      xr[start + k] = re[k]
      xi[start + k] = im[k]
      re[k] = 0
      im[k] = 0
    }
    this.active = Math.min(this.kernel.count, this.active + 1)
    let offset = start
    for (let p = 0; p < this.active; p++) {
      const base = p * BINS
      for (let k = 0; k < BINS; k++) {
        const a = xr[offset + k],
          b = xi[offset + k]
        const c = hr[base + k],
          d = hi[base + k]
        re[k] += a * c - b * d
        im[k] += a * d + b * c
      }
      offset -= BINS
      if (offset < 0) offset += xr.length
    }
    for (let k = 1; k < B; k++) {
      re[N - k] = re[k]
      im[N - k] = -im[k]
    }
    transform(re, im, true)
    for (let i = 0; i < B; i++) {
      this.output[i] = this.overlap[i] + re[i] / N
      this.overlap[i] = re[i + B] / N
    }
    if (++this.index >= this.kernel.count) this.index = 0
  }
}

/** Uniform partitioned convolution, linear stereo, unnormalized. The
 * 128-sample transform hop is independent of the AudioWorklet quantum. */
export class Convolution extends Base {
  readonly latency = B
  private readonly left: Partition
  private readonly right: Partition
  private cursor = 0
  constructor(effect: Effect, rate: number, lanes: Lane[], tempo?: TempoMap, source?: Source) {
    super(effect, rate, lanes, tempo)
    this.p.gain.align(this.latency)
    const ir = prepareIR(rate, this.p.maxSeconds.base, source)
    this.left = new Partition(ir.l)
    this.right = new Partition(ir.r)
  }
  reset() {
    super.reset()
    this.left.reset()
    this.right.reset()
    this.cursor = 0
  }
  inherit(old: Processor) {
    if (!(old instanceof Convolution)) return
    if (old.left.kernel.count !== this.left.kernel.count) return
    this.inheritControls(old)
    this.left.inherit(old.left)
    this.right.inherit(old.right)
    this.cursor = old.cursor
  }
  process({ l, r }: Stereo, _side: Stereo | undefined, n: number, frame: number, step: number) {
    const left = this.left,
      right = this.right,
      wet = this.wet
    let amp = wet * gain(this.p.gain.base)
    for (let i = 0; i < n; i++) {
      const k = this.cursor
      if (this.automated) amp = wet * gain(this.p.gain.at(frame + step * i))
      const a = left.current[k],
        b = right.current[k]
      left.current[k] = l[i]
      right.current[k] = r[i]
      l[i] = a * (1 - wet) + left.output[k] * amp
      r[i] = b * (1 - wet) + right.output[k] * amp
      if (++this.cursor === B) {
        left.step()
        right.step()
        this.cursor = 0
      }
    }
  }
}
