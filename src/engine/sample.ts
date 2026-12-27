import type { AudioClip } from '../model'
import { nativeChannel } from '../channels'
import { clipFade, envelope, type Envelope, gain } from './math'
import type { TempoMap } from './time'
import { sourceAt, reverseInterval, type EntryMap, type PageCache, type PageInfo, type Source } from './pages'
import { phaseFir, type PhaseFir } from './fir'
import { WarpReader } from './warp'
import { StretchReader } from './stretch-preview'

export { sourceAt } from './pages'

export type Kernel = { key: string; taps: number; step: number; phases: number; values: Float32Array }
const kernels = new Map<string, Kernel>()
const MAX_KERNELS = 12
const nativeRates = new Set([
  8000, 11025, 12000, 16000, 22050, 24000, 32000, 44100, 48000, 88200, 96000, 176400, 192000, 352800, 384000,
])
const fixedRatios = new Set([1.25, 1.5, 2, 4])

/** Bound simultaneous coefficient storage independently of the number of
 * different speeds on the timeline. At a given host rate, at most six of
 * these native rates lie in (rate,4*rate]. Four common varispeed ratios
 * and two interpolation grids complete the 12-bank budget. Every other
 * downward conversion uses the continuous radial lookup, as warps do. */
export function bankStep(c: AudioClip, rate: number, outputRate: number) {
  if (c.warp?.length) return 1
  const effective = rate * c.speed,
    step = effective / outputRate
  if (step <= 1 || fixedRatios.has(step) || (step <= 4 && nativeRates.has(effective))) return step
  return 1
}

/** Put common rational sample positions exactly on the coefficient grid.
 * 147 and 160 are the reduced denominator pair for 44.1 and 48 kHz.
 * Fractional slip, varispeed and nonstandard rates interpolate as needed. */
function phaseCount(step: number) {
  return !Number.isInteger(step) && Math.abs(Math.round(step * 147) - step * 147) < 1e-9 ? 588 : 640
}
export function kernelKey(step: number) {
  return phaseCount(step) + '/' + Math.max(1, Math.abs(step))
}
function tapCount(step: number) {
  return Math.min(768, 2 * Math.ceil(96 * Math.max(1, Math.abs(step))))
}
export function kernelBytes(step: number) {
  return (phaseCount(step) + 1) * tapCount(step) * Float32Array.BYTES_PER_ELEMENT
}
export function radialBytes() {
  return ((phaseCount(1) * tapCount(1)) / 2 + 2) * Float32Array.BYTES_PER_ELEMENT
}

/** Generate a symmetric, phase-interpolated Blackman-Harris low-pass bank.
 * Decreasing playback rate needs one fixed interpolation bank. Increasing
 * playback rate moves the stop band down and extends the filter support.
 * Table generation never occurs inside render().
 */
export function kernelFor(step: number): Kernel {
  const key = kernelKey(step)
  const existing = kernels.get(key)
  if (existing) return existing
  const phases = phaseCount(step)
  step = Math.max(1, Math.abs(step))
  const taps = tapCount(step)
  const table = new Float32Array((phases + 1) * taps)
  const cutoff = 0.953 / step
  // Rotate the two sinusoids across a row and mirror opposite phases.
  // This keeps first-use preparation off the expensive per-tap trig path.
  const windowStep = (2 * Math.PI) / taps
  const wc = Math.cos(windowStep),
    ws = Math.sin(windowStep)
  const cutoffStep = Math.PI * cutoff
  const sc = Math.cos(cutoffStep),
    ss = Math.sin(cutoffStep)
  for (let i = 0; i <= phases / 2; i++) {
    let sum = 0
    const origin = 1 - taps / 2 - i / phases
    let wCos = Math.cos(origin * windowStep),
      wSin = Math.sin(origin * windowStep)
    let sCos = Math.cos(origin * cutoffStep),
      sSin = Math.sin(origin * cutoffStep)
    for (let j = 0; j < taps; j++) {
      const x = j + origin
      const a = Math.PI * x
      // The analytic window's endpoints are small but nonzero. Force them
      // to exact zero so phase 1 and phase 0 of the next input sample agree,
      // including across a worklet quantum, seek or streamed page boundary.
      const window =
        Math.abs(2 * x) === taps ? 0 : 0.21747 + wCos * (0.45325 + wCos * (0.28256 + 0.04672 * wCos))
      const v = (x === 0 ? cutoff : sSin / a) * window
      sum += v
      table[i * taps + j] = v
      const w = wCos * wc - wSin * ws
      wSin = wSin * wc + wCos * ws
      wCos = w
      const s = sCos * sc - sSin * ss
      sSin = sSin * sc + sCos * ss
      sCos = s
    }
    for (let j = 0; j < taps; j++) {
      const index = i * taps + j
      table[index] /= sum
      if (i !== phases / 2) table[table.length - 1 - index] = table[index]
    }
  }
  const kernel = { key, taps, step, phases, values: table }
  installKernel(kernel)
  return kernel
}

export function installKernel(kernel: Kernel) {
  if (!kernels.has(kernel.key) && kernels.size >= MAX_KERNELS) kernels.delete(kernels.keys().next().value!)
  kernels.set(kernel.key, kernel)
}

export function sourceStep(
  clip: AudioClip,
  sourceRate: number,
  projectRate: number,
  outputRate: number,
): number {
  let step = (clip.speed * sourceRate) / outputRate
  if (clip.warp && clip.warp.length > 1) {
    step = 0
    for (let i = 1; i < clip.warp.length; i++) {
      const a = clip.warp[i - 1],
        b = clip.warp[i]
      if (b.frame <= a.frame) throw new Error('Warp anchors must be in increasing timeline order')
      step = Math.max(
        step,
        (Math.abs((b.source - a.source) / (b.frame - a.frame)) * projectRate) / outputRate,
      )
    }
  }
  return step
}

export class AudioRegion {
  readonly start: number
  readonly end: number
  readonly clip: AudioClip
  readonly left: Float32Array
  readonly right: Float32Array
  private readonly channelL: number
  private readonly channelR: number
  readonly ratio: number
  private readonly interval: number
  level: number
  private target: number
  private remaining = 0
  readonly envelope?: Envelope
  readonly kernel: Kernel | undefined
  readonly accelerated?: PhaseFir
  readonly sourceStep: number
  private readonly unitStep: boolean
  private readonly warp?: WarpReader
  private readonly stretch?: StretchReader
  private readonly cache: PageCache
  private readonly stream?: PageInfo
  private readonly pages?: EntryMap
  private dropout = false
  private continuity = 1
  private priorL = 0
  private priorR = 0
  constructor(
    c: AudioClip,
    source: Source,
    projectRate: number,
    outputRate: number,
    cache: PageCache,
    tempo?: TempoMap,
    previewStretch = false,
    stretchOrder = 0,
  ) {
    this.start = c.start
    this.end = c.start + c.length
    this.clip = c
    const channels = source.stream?.channels ?? source.channels.length
    this.channelL = nativeChannel(c, 0, channels)
    this.channelR = nativeChannel(c, 1, channels)
    if (
      !Number.isInteger(this.channelL) ||
      !Number.isInteger(this.channelR) ||
      this.channelL < 0 ||
      this.channelL >= channels ||
      this.channelR < 0 ||
      this.channelR >= channels ||
      (c.channelRight != null &&
        (c.channel == null || c.channelRight === c.channel || c.channelRight >= channels))
    ) {
      throw new RangeError('The clip refers to an unavailable channel pair.')
    }
    this.left = source.channels[this.channelL]
    this.right = source.channels[this.channelR]
    this.cache = cache
    this.stream = source.stream
    if (source.stream) this.pages = cache.pages(source.stream.id)
    this.ratio = source.rate / projectRate
    this.interval = reverseInterval(c, source.rate, projectRate, outputRate)
    this.level = this.target = gain(c.gainDb)
    if (c.automation) this.envelope = envelope(c.automation, 'gainDb', tempo, c.gainDb, c.start)
    const step = sourceStep(c, source.rate, projectRate, outputRate)
    this.sourceStep = step
    const unit = projectRate / outputRate
    this.unitStep =
      Math.abs(step - 1) < 1e-10 &&
      (!c.warp?.length ||
        c.warp.every((point, i, points) => {
          if (!i) return true
          const a = points[i - 1]
          return Math.abs(((point.source - a.source) * unit) / (point.frame - a.frame) - 1) < 1e-10
        }))
    if (previewStretch) {
      this.stretch = new StretchReader(
        c,
        source,
        projectRate,
        outputRate,
        cache,
        this.channelL,
        this.channelR,
        stretchOrder,
      )
      return
    }
    const selected = bankStep(c, source.rate, outputRate)
    if (c.warp && c.warp.length > 1 && !this.unitStep) {
      this.warp = new WarpReader(c.warp, source, cache, this.channelL, this.channelR, kernelFor(1))
    } else if (!c.warp?.length && step > 1 && selected === 1) {
      const slope = c.speed * this.ratio
      const points = [
        { frame: 0, source: c.offset },
        { frame: c.length, source: c.offset + slope * c.length },
      ]
      this.warp = new WarpReader(points, source, cache, this.channelL, this.channelR, kernelFor(1), slope)
    } else if (step !== 1 || c.warp?.length || !Number.isInteger(c.offset) || projectRate !== outputRate) {
      this.kernel = kernelFor(selected)
      if (!c.reverse && !c.warp?.length && step !== 1) this.accelerated = phaseFir(this.kernel, step)
    }
  }
  reset() {
    this.stretch?.reset()
    this.remaining = 0
    this.envelope?.resetBase()
    this.level = this.target
    this.dropout = false
    this.continuity = 1
    this.priorL = this.priorR = 0
  }
  inherit(other: AudioRegion) {
    if (other.stretch) this.stretch?.inherit(other.stretch)
    this.envelope?.inheritBase(other.envelope)
    if (this.target === other.target) {
      this.level = other.level
      this.remaining = other.remaining
    }
    this.continuity = other.continuity
    this.dropout = other.dropout
    this.priorL = other.priorL
    this.priorR = other.priorR
  }
  setLevel(db: number, count: number) {
    this.target = gain(db)
    this.envelope?.setBase(db, count)
    this.remaining = this.envelope ? 0 : count
    if (!this.remaining) this.level = this.target
  }
  private next() {
    if (this.remaining) this.level += (this.target - this.level) / this.remaining--
    return this.level
  }
  private converted(
    l: Float64Array,
    r: Float64Array,
    origin: number,
    step: number,
    from: number,
    to: number,
    sample: number,
  ) {
    const fir = this.accelerated!,
      c = this.clip
    const n = to - from
    let first = sourceAt(c, origin + (sample + from) * step - this.start, this.ratio)
    let left = this.left,
      right = this.right
    if (this.stream) {
      if (this.dropout || this.continuity !== 1) return false
      const block = this.stream.blockSize
      const index = Math.max(0, Math.floor((Math.floor(first) + 1 - this.kernel!.taps / 2) / block))
      const page = this.pages!.get(index)
      if (!page) return false
      const end = Math.floor(first + (n - 1) * this.sourceStep) + 1 + this.kernel!.taps / 2
      if (Math.min(end, this.stream.frames) > (index + 1) * block) return false
      this.cache.touch(page)
      first -= index * block
      left = page.channels[this.channelL]
      right = page.channels[this.channelR]
    }
    if (!fir.run(left, right, first, this.sourceStep, n)) return false
    if (fir.mode === 'simd') this.cache.stats.resampleSimdFrames += n
    else this.cache.stats.resampleWasmFrames += n
    const fade = !!(c.fadeIn || c.fadeOut)
    for (let j = 0; j < n; j++) {
      const t = origin + (sample + j + from) * step - this.start
      const g = this.envelope ? this.envelope.amplitude(t) : this.next()
      const amp = fade ? g * clipFade(c, t) : g
      l[j + from] += fir.left[j] * amp
      r[j + from] += fir.right[j] * amp
    }
    if (this.stream) {
      this.priorL = fir.left[n - 1]
      this.priorR = fir.right[n - 1]
    }
    return true
  }
  private streamed(
    l: Float64Array,
    r: Float64Array,
    origin: number,
    step: number,
    from: number,
    to: number,
    sample: number,
    direct: boolean,
    selected?: Kernel,
  ) {
    const stream = this.stream!,
      pages = this.pages!,
      cache = this.cache
    const c = this.clip,
      block = stream.blockSize,
      kernel = direct ? undefined : (selected ?? this.kernel)
    const cL = this.channelL,
      cR = this.channelR
    let pageIndex = -1,
      planes: Float32Array[] | undefined
    for (let i = from; i < to; i++) {
      const t = origin + step * (sample + i) - this.start
      const position = sourceAt(c, t, this.ratio, this.interval)
      const source = kernel ? Math.floor(position) : Math.round(position)
      let a = 0,
        b = 0,
        missing = false
      if (!kernel) {
        const index = Math.floor(source / block)
        if (index !== pageIndex) {
          const page = pages.get(index)
          if (page) cache.touch(page)
          planes = page?.channels
          pageIndex = index
        }
        if (planes) {
          const n = source - index * block
          a = planes[cL][n] ?? 0
          b = planes[cR][n] ?? 0
        } else if (source >= 0 && source < stream.frames) missing = true
      } else {
        const taps = kernel.taps,
          table = kernel.values
        const phase = kernel.phases * (position - source)
        const nearest = Math.round(phase),
          exact = Math.abs(nearest - phase) < 1e-4
        const bin = exact ? nearest : Math.floor(phase),
          blend = phase - bin
        const base = source + 1 - taps / 2,
          k = bin * taps
        const count = Math.min(taps, stream.frames - base)
        let j = Math.max(0, -base)
        while (j < count) {
          const index = Math.floor((base + j) / block)
          if (index !== pageIndex) {
            const page = pages.get(index)
            if (page) cache.touch(page)
            planes = page?.channels
            pageIndex = index
          }
          if (!planes) {
            missing = true
            break
          }
          const left = planes[cL],
            right = planes[cR]
          const offset = base - index * block
          const limit = Math.min(count, block - offset)
          if (exact)
            for (; j < limit; j++) {
              const weight = table[k + j]
              a += left[offset + j] * weight
              b += right[offset + j] * weight
            }
          else
            for (; j < limit; j++) {
              const first = table[k + j]
              const weight = first + blend * (table[k + j + taps] - first)
              a += left[offset + j] * weight
              b += right[offset + j] * weight
            }
        }
      }
      const g = (this.envelope ? this.envelope.amplitude(t) : this.next()) * clipFade(c, t)
      if (missing) {
        if (!this.dropout) cache.stats.underruns++
        cache.stats.missingFrames++
        this.continuity = Math.max(0, this.continuity - 1 / 64)
        this.dropout = true
        a = this.priorL
        b = this.priorR
      } else {
        this.priorL = a
        this.priorR = b
        if (this.continuity < 1) this.continuity += 1 / 64
        this.dropout = false
      }
      l[i] += a * g * this.continuity
      r[i] += b * g * this.continuity
    }
  }
  /** Derive each source time from one integer output position and a
   * common anchor. Two successive fractional additions can round a
   * different way after a streamed render changes its block size. */
  mix(
    l: Float64Array,
    r: Float64Array,
    frame: number,
    step: number,
    size: number,
    preview?: Kernel,
    origin = frame,
    sample = 0,
  ) {
    if (!step) return
    const from =
      step > 0
        ? Math.max(0, Math.ceil((this.start - frame) / step - 1e-8))
        : Math.max(0, Math.floor((frame - this.end) / -step + 1e-8) + 1)
    const to =
      step > 0
        ? Math.min(size, Math.ceil((this.end - frame) / step - 1e-8))
        : Math.min(size, Math.floor((frame - this.start) / -step + 1e-8) + 1)
    if (to <= from) return
    const left = this.left,
      right = this.right,
      c = this.clip
    const fade = !!(c.fadeIn || c.fadeOut)
    if (this.warp || this.stretch) {
      const warp = this.stretch ?? this.warp!
      this.cache.stats.resampleJsFrames += to - from
      for (let i = from; i < to; i++) {
        const t = origin + (sample + i) * step - this.start
        warp.read(!this.stretch && c.reverse ? c.length - this.interval - t : t, step)
        if (warp.missing) {
          if (!this.dropout) this.cache.stats.underruns++
          this.cache.stats.missingFrames++
          this.dropout = true
          this.continuity = Math.max(0, this.continuity - 1 / 64)
        } else {
          this.priorL = warp.left
          this.priorR = warp.right
          this.dropout = false
          if (this.continuity < 1) this.continuity += 1 / 64
        }
        const a = this.envelope ? this.envelope.amplitude(t) : this.next()
        const level = a * this.continuity * (fade ? clipFade(c, t) : 1)
        l[i] += this.priorL * level
        r[i] += this.priorR * level
      }
      this.stretch?.finishBlock(origin + (sample + to) * step - this.start)
      return
    }
    // An export at the source rate can be a true sample copy even though
    // the project's 48 kHz cursor advances by fractional frames. Recheck
    // phase on every seek and wrap, including an identity warp map.
    const pos = this.unitStep
      ? sourceAt(c, origin + (sample + from) * step - this.start, this.ratio, this.interval)
      : 0
    const kernel = preview ?? this.kernel
    const direct =
      !kernel ||
      (!preview &&
        this.unitStep &&
        Math.abs(pos - Math.round(pos)) <= Math.max(1e-8, Number.EPSILON * Math.abs(frame) * 4))
    if (
      !direct &&
      !preview &&
      step > 0 &&
      this.accelerated &&
      this.converted(l, r, origin, step, from, to, sample)
    )
      return
    if (!direct) this.cache.stats.resampleJsFrames += to - from
    if (this.stream) return this.streamed(l, r, origin, step, from, to, sample, direct, preview)
    if (!kernel || direct) {
      let index = Math.round(pos)
      const delta = (c.reverse ? -1 : 1) * (step > 0 ? 1 : -1)
      if (
        !fade &&
        !this.envelope &&
        !this.remaining &&
        delta === 1 &&
        index >= 0 &&
        index + to - from <= left.length
      ) {
        const g = this.level
        for (let i = from; i < to; i++, index++) {
          l[i] += left[index] * g
          r[i] += right[index] * g
        }
        return
      }
      for (let i = from; i < to; i++, index += delta) {
        if (index < 0 || index >= left.length) continue
        const pos = origin + step * (sample + i) - this.start
        const value = this.envelope ? this.envelope.amplitude(pos) : this.next()
        const g = fade ? value * clipFade(c, pos) : value
        l[i] += left[index] * g
        r[i] += right[index] * g
      }
      return
    }
    const taps = kernel.taps,
      table = kernel.values
    for (let i = from; i < to; i++) {
      const t = origin + (sample + i) * step - this.start
      const pos = sourceAt(c, t, this.ratio, this.interval)
      const whole = Math.floor(pos)
      const phase = kernel.phases * (pos - whole)
      const nearest = Math.round(phase),
        exact = Math.abs(nearest - phase) < 1e-4
      const bin = exact ? nearest : Math.floor(phase),
        blend = phase - bin
      const base = whole + 1 - taps / 2,
        k = bin * taps
      const count = Math.min(taps, left.length - base)
      let a = 0,
        b = 0
      if (exact)
        for (let j = Math.max(0, -base); j < count; j++) {
          const weight = table[k + j]
          a += left[base + j] * weight
          b += right[base + j] * weight
        }
      else
        for (let j = Math.max(0, -base); j < count; j++) {
          const first = table[k + j]
          const weight = first + blend * (table[k + j + taps] - first)
          a += left[base + j] * weight
          b += right[base + j] * weight
        }
      const value = this.envelope ? this.envelope.amplitude(t) : this.next()
      const g = fade ? value * clipFade(c, t) : value
      l[i] += a * g
      r[i] += b * g
    }
  }
}
