import { Spectrum, type WindowType } from '../fft'
import type { Job, Range } from '../../model'

export type Repair = {
  mode: 'denoise' | 'cut' | 'keep' | 'click'
  /** Native frames, relative to the half-open crop [from,to). */
  selection: Range
  from: number
  to: number
  fft: number
  minHz: number
  maxHz: number
  strength: number
  removed: boolean
  window?: WindowType
  transitionHz?: number
  edgeMs?: number
  sensitivity?: number
  protect?: number
  /** A pinned noise interval is independent from the range being repaired. */
  profile?: Range
  channel?: 'all' | 'left' | 'right' | 'mid' | 'side'
  sourceChannel?: number
  sourceChannelRight?: number
  /** Render a bounded excerpt while preserving the full clip's FFT lattice. */
  render?: Range
}

export type Profile = { power: Float64Array; meanSquare: number; windows: number }
export type Edits = { clicks: number }

const bound = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x))
const smooth = (x: number) => 0.5 - 0.5 * Math.cos(Math.PI * bound(x, 0, 1))

function interval(range: Range, length: number) {
  if (!Number.isFinite(range.start) || !Number.isFinite(range.end))
    throw new Error('Choose a valid selection.')
  const start = bound(Math.round(range.start), 0, length)
  const end = bound(Math.round(range.end), start, length)
  if (end <= start) throw new Error('Choose a non-empty range within this clip.')
  return { start, end }
}

export function parameters(dataLength: number, rate: number, settings: Repair) {
  if (
    !Number.isSafeInteger(dataLength) ||
    dataLength < 1 ||
    !Number.isSafeInteger(rate) ||
    rate < 1000 ||
    rate > 768000
  )
    throw new Error('The audio has an invalid length or sample rate.')
  const n = settings.fft
  if (!Number.isSafeInteger(n) || n < 128 || n > 32768 || n & (n - 1))
    throw new Error('Choose a power-of-two FFT from 128 to 32768.')
  if (!['cut', 'keep', 'click', 'denoise'].includes(settings.mode))
    throw new Error('Choose a supported repair operation.')
  if (
    settings.window !== undefined &&
    !['Hann', 'Blackman', 'Hamming', 'Rectangular'].includes(settings.window)
  )
    throw new Error('Choose a valid FFT window.')
  if (!Number.isFinite(settings.strength)) throw new Error('Enter a finite repair strength.')
  const selection = interval(settings.selection, dataLength)
  const entire = { start: 0, end: dataLength }
  const affected = settings.mode === 'denoise' && !settings.profile ? entire : selection
  const profile =
    settings.mode === 'denoise' ? interval(settings.profile ?? selection, dataLength) : undefined
  const output = settings.render ? interval(settings.render, dataLength) : entire
  if (profile && profile.end - profile.start < n)
    throw new Error('Select a noise-only interval of at least one FFT window.')
  if (
    settings.mode !== 'click' &&
    (!Number.isFinite(settings.minHz) ||
      !Number.isFinite(settings.maxHz) ||
      settings.maxHz <= settings.minHz ||
      settings.minHz >= rate / 2 ||
      settings.maxHz <= 0)
  )
    throw new Error('Choose a frequency band within the source bandwidth.')
  for (const value of [settings.sensitivity, settings.edgeMs, settings.protect, settings.transitionHz]) {
    if (value !== undefined && !Number.isFinite(value)) throw new Error('Enter finite repair parameters.')
  }
  return {
    n,
    rate,
    total: dataLength,
    affected,
    output,
    profile,
    mode: settings.mode,
    removed: settings.removed,
    strength: bound(settings.strength, 0, 1),
    window: settings.window ?? 'Hann',
    hop: n / 4,
    low: bound(settings.minHz, 0, rate / 2),
    high: bound(settings.maxHz, 0, rate / 2),
    // A 200 ms edge on the timeline at 16× is 3200 ms in the source.
    edge: Math.min((affected.end - affected.start) / 2, (rate * bound(settings.edgeMs ?? 3, 0, 3200)) / 1000),
    transition: bound(settings.transitionHz ?? 0, 0, rate / 2),
    sensitivity: bound(settings.sensitivity ?? 0.5, 0, 1),
    protect: bound(settings.protect ?? 0.85, 0, 1),
  }
}
export type Parameters = ReturnType<typeof parameters>

/** Sample evenly spaced complete frames for long profiles. Trim entire
 * outlying groups per bin to reduce sensitivity to a contaminated interval. */
export function noiseWindows(config: Parameters) {
  if (!config.profile) return []
  const { start, end } = config.profile
  const possible = Math.floor((end - start - config.n) / config.hop) + 1
  const count = Math.min(160, possible)
  return Array.from(
    { length: count },
    (_, i) => start + Math.round((i * (possible - 1)) / Math.max(1, count - 1)) * config.hop,
  )
}

export class NoiseEstimator {
  private readonly bins: Float64Array[]
  private readonly energies: Float64Array
  private readonly counts: Uint32Array
  private readonly sp: Spectrum
  constructor(
    private cfg: Parameters,
    private count: number,
  ) {
    const groups = Math.min(7, Math.max(1, Math.floor(count / 4)))
    this.bins = Array.from({ length: groups }, () => new Float64Array(cfg.n / 2 + 1))
    this.counts = new Uint32Array(groups)
    this.energies = new Float64Array(groups)
    this.sp = new Spectrum(cfg.n, cfg.window)
  }
  add(data: Float32Array, offset: number, index: number) {
    const group = Math.floor((index * this.bins.length) / this.count)
    const bin = this.bins[group]
    this.sp.transform(data, offset)
    let energy = 0
    for (let i = 0; i < this.cfg.n; i++) energy += data[offset + i] ** 2
    this.energies[group] += energy / this.cfg.n
    this.counts[group]++
    for (let k = 0; k < bin.length; k++) bin[k] += this.sp.re[k] ** 2 + this.sp.im[k] ** 2
  }
  finish(): Profile {
    const group = this.bins.length
    const values = new Float64Array(group)
    const trim = group >= 5 ? 1 : 0
    const aggregate = () => {
      values.sort()
      let sum = 0
      for (let i = trim; i < group - trim; i++) sum += values[i]
      return sum / (group - 2 * trim)
    }
    for (let i = 0; i < group; i++) values[i] = this.energies[i] / this.counts[i]
    const meanSquare = aggregate()
    const power = new Float64Array(this.cfg.n / 2 + 1)
    for (let k = 0; k < power.length; k++) {
      for (let i = 0; i < group; i++) values[i] = this.bins[i][k] / this.counts[i]
      power[k] = aggregate()
    }
    return { meanSquare, power, windows: this.count }
  }
}

function bandWeight(hz: number, cfg: Parameters) {
  const distance = Math.max(cfg.low - hz, hz - cfg.high, 0)
  const inside = distance === 0 ? 1 : cfg.transition === 0 ? 0 : smooth(1 - distance / cfg.transition)
  return cfg.mode === 'keep' ? 1 - inside : inside
}

function localPower(power: Float64Array, k: number) {
  return 0.5 * power[k] + 0.25 * (power[k - 1] ?? power[k]) + 0.25 * (power[k + 1] ?? power[k])
}

/** Accumulate the removed component in Float64. The synthesis normalizer
 * is the exact sum of squared windows for each hop phase, including
 * Blackman and Hamming. Unselected samples never enter a round-trip FFT. */
export class FrequencyMask {
  readonly spectrum: Spectrum
  private readonly scale: Float64Array
  private readonly weights: Float64Array
  private readonly power: Float64Array
  constructor(private cfg: Parameters) {
    const { n, window, hop } = cfg
    this.spectrum = new Spectrum(n, window)
    this.power = new Float64Array(n / 2 + 1)
    this.weights = Float64Array.from({ length: this.power.length }, (_, k) =>
      bandWeight((k * cfg.rate) / n, cfg),
    )
    const sums = new Float64Array(hop)
    for (let i = 0; i < n; i++) sums[i % hop] += this.spectrum.window[i] ** 2
    this.scale = Float64Array.from(this.spectrum.window, (w, i) => w / sums[i % hop])
  }

  process(
    data: Float32Array,
    origin: number,
    first: number,
    end: number,
    profile: Profile | undefined,
    job: Job,
  ) {
    const cfg = this.cfg
    const { n, hop, affected, edge } = cfg
    const lo = Math.max(first, affected.start),
      hi = Math.min(end, affected.end)
    const delta = new Float64Array(end - first)
    if (hi <= lo || !cfg.strength) return delta
    const entireBand = cfg.low === 0 && cfg.high === cfg.rate / 2 && !profile
    if (entireBand && cfg.mode === 'keep') return delta
    if (entireBand && cfg.mode === 'cut' && (!edge || (affected.start === 0 && affected.end === cfg.total))) {
      for (let i = lo; i < hi; i++) delta[i - first] = cfg.strength * data[i - origin]
      return delta
    }
    const { re, im, plan } = this.spectrum
    const begin = Math.floor(lo / hop) * hop + hop - n
    for (let start = begin; start < hi; start += hop) {
      job.signal?.throwIfAborted()
      const position = start - origin
      this.spectrum.transform(data, position)
      let strength = cfg.strength
      if (profile) {
        let peak = 0,
          energy = 0
        for (let i = Math.max(0, position); i < Math.min(data.length, position + n); i++) {
          const value = data[i] * data[i]
          peak = Math.max(peak, value)
          energy += value
        }
        const average = energy / n
        const crest = peak / (average + 1e-24)
        const excess = average / (profile.meanSquare + 1e-24)
        strength *= 1 - cfg.protect * bound((crest - 10) / 12, 0, 1) * bound((excess - 1.5) / 2, 0, 1)
        for (let k = 0; k <= n / 2; k++) this.power[k] = re[k] ** 2 + im[k] ** 2
      }
      for (let k = 0; k <= n / 2; k++) {
        let amount = this.weights[k] * strength
        if (profile) {
          const noise = localPower(profile.power, k)
          const observed = localPower(this.power, k)
          amount *= Math.min(1, (1.8 * noise) / (observed + 0.35 * noise + 1e-24))
        }
        re[k] *= amount
        im[k] *= amount
        if (k && k < n / 2) {
          re[n - k] = re[k]
          im[n - k] = -im[k]
        }
      }
      plan.run(re, im, true)
      for (let i = Math.max(0, lo - start); i < Math.min(n, hi - start); i++)
        delta[start + i - first] += re[i] * this.scale[i]
      if ((start - begin) % (32 * hop) === 0) job.progress?.((start - begin) / (hi - begin))
    }
    if (edge > 0)
      for (let frame = lo; frame < hi; frame++) {
        let blend = 1
        if (affected.start > 0 && frame < affected.start + edge)
          blend *= smooth((frame - affected.start + 0.5) / edge)
        if (affected.end < cfg.total && frame >= affected.end - edge)
          blend *= smooth((affected.end - frame - 0.5) / edge)
        delta[frame - first] *= blend
      }
    return delta
  }
}

/** An isolated digital click has a sharp entry and a second abrupt edge
 * returning to smooth neighboring samples. A sustained attack lacks that
 * return. Infer a short bridge from both endpoint slopes without changing
 * any sample outside the selected half-open region. */
export function clicks(
  data: Float32Array,
  origin: number,
  first: number,
  end: number,
  cfg: Parameters,
  stats: Edits,
  job: Job,
) {
  const delta = new Float64Array(end - first)
  if (!cfg.strength) return delta
  const maximum = bound(Math.round(cfg.rate * 0.00017), 2, 24)
  const context = bound(Math.round(cfg.rate * 0.00019), 6, 24)
  const ratio = 13 - 10 * cfg.sensitivity
  const floor = 0.0004 + 0.006 * (1 - cfg.sensitivity) ** 2
  const limit = Math.min(data.length - context - 1, cfg.affected.end - origin)
  const from = Math.max(context + 1, cfg.affected.start - origin, first - origin - maximum)
  for (let i = from; i < Math.min(limit, end - origin); i++) {
    if ((i & 4095) === 0) {
      job.signal?.throwIfAborted()
      job.progress?.((i - from) / Math.max(1, limit - from))
    }
    const jump = Math.abs(data[i] - data[i - 1])
    if (jump < floor || jump < ratio * 0.5 * Math.abs(data[i - 1] - data[i - 2])) continue
    let pre = 0
    for (let j = 1; j <= context; j++) pre += (data[i - j] - data[i - j - 1]) ** 2
    const before = Math.sqrt(pre / context)
    if (jump < floor + ratio * before) continue
    for (let stop = i + 1; stop <= Math.min(i + maximum, limit); stop++) {
      const exit = Math.abs(data[stop] - data[stop - 1])
      if (exit < floor || exit < 0.24 * jump || jump < 0.24 * exit) continue
      let post = 0
      for (let j = 1; j <= context; j++) post += (data[stop + j] - data[stop + j - 1]) ** 2
      const after = Math.sqrt(post / context)
      if (exit < floor + ratio * after) continue
      const a = data[i - 1],
        b = data[stop],
        width = stop - i + 1
      const velocity = Math.max(before, after)
      if (Math.abs(a - b) > Math.min(jump, exit) * 0.22 + velocity * width * 1.65) continue
      const m0 = (3 * a - 4 * data[i - 2] + data[i - 3]) * 0.5 * width
      const m1 = (-3 * b + 4 * data[stop + 1] - data[stop + 2]) * 0.5 * width
      if (i + origin >= first) stats.clicks++
      for (let j = Math.max(i, first - origin); j < Math.min(stop, end - origin); j++) {
        const t = (j - i + 1) / width
        const value =
          (2 * t ** 3 - 3 * t * t + 1) * a +
          (t ** 3 - 2 * t * t + t) * m0 +
          (-2 * t ** 3 + 3 * t * t) * b +
          (t ** 3 - t * t) * m1
        const pad = velocity * width
        delta[origin + j - first] =
          (data[j] - bound(value, Math.min(a, b) - pad, Math.max(a, b) + pad)) * cfg.strength
      }
      i = stop - 1
      break
    }
  }
  return delta
}

export function repairPlane(data: Float32Array, rate: number, settings: Repair, job: Job = {}) {
  job.signal?.throwIfAborted()
  const cfg = parameters(data.length, rate, settings)
  let profile: Profile | undefined
  if (cfg.profile) {
    const positions = noiseWindows(cfg)
    const estimator = new NoiseEstimator(cfg, positions.length)
    positions.forEach((offset, i) => {
      job.signal?.throwIfAborted()
      estimator.add(data, offset, i)
    })
    profile = estimator.finish()
    if (!(profile.meanSquare > 1e-16))
      throw new Error('The noise print is silent. Select steady room tone and retry.')
  }
  const { start, end } = cfg.output
  const delta =
    cfg.mode === 'click'
      ? clicks(data, 0, start, end, cfg, { clicks: 0 }, job)
      : new FrequencyMask(cfg).process(data, 0, start, end, profile, job)
  const out = new Float32Array(end - start)
  for (let i = 0; i < out.length; i++) {
    const sample = data[start + i]
    const next = Math.fround(sample - delta[i])
    if (!Number.isFinite(next)) throw new Error('The repair produced an invalid sample.')
    out[i] = cfg.removed ? sample - next : next
  }
  job.signal?.throwIfAborted()
  job.progress?.(1)
  return out
}
