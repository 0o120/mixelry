import type { ExportReport } from './types'

// BS.1770-5 Annex 1, stage 1 high shelf followed by the RLB high-pass.
// Transform the prototype at the export rate instead of reusing 48 kHz taps.
class Section {
  private b0: number
  private b1: number
  private b2: number
  private a1: number
  private a2: number
  private z1 = 0
  private z2 = 0
  constructor(rate: number, shelf: boolean) {
    const frequency = shelf ? 1681.974450955533 : 38.13547087602444
    const q = shelf ? 0.7071752369554196 : 0.5003270373238773
    const k = Math.tan((Math.PI * frequency) / rate)
    const k2 = k * k
    const a0 = 1 + k / q + k2
    this.a1 = (2 * (k2 - 1)) / a0
    this.a2 = (1 - k / q + k2) / a0
    const high = 10 ** (3.999843853973347 / 20)
    const mid = high ** 0.4996667741545416
    this.b0 = shelf ? (high + (mid * k) / q + k2) / a0 : 1
    this.b1 = shelf ? (2 * (k2 - high)) / a0 : -2
    this.b2 = shelf ? (high - (mid * k) / q + k2) / a0 : 1
  }
  filter(x: number) {
    const y = x * this.b0 + this.z1
    this.z1 = x * this.b1 - y * this.a1 + this.z2
    this.z2 = x * this.b2 - y * this.a2
    return y
  }
}

// BS.1770-5 Annex 2 example interpolation filter. The final two phases
// are the first two reversed. Integer taps share the divisor 8192.
const phase0 = [14, 90, -161, 272, -487, 1125, 7964, -838, 390, -218, 122, -68]
const phase1 = [-239, 240, -424, 730, -1364, 3810, 6388, -1641, 832, -477, 271, -155]

export class TruePeakDetector {
  private history = new Float64Array(24)
  private pos = 0
  truePeak = 0
  private pendingHistory = 0

  /** At a live boundary the preceding signal is unknown. Always include
   * observed samples, and evaluate oversampled peaks as soon as the
   * entire 12-tap support belongs to this contiguous input window. */
  liveBoundary() {
    this.pendingHistory = 11
  }

  interpolate(sample: number) {
    const ring = this.history
    const p = this.pos
    ring[p] = ring[p + 12] = sample
    this.pos = p ? p - 1 : 11
    if (this.pendingHistory > 0) {
      this.pendingHistory--
      const peak = Math.abs(sample)
      this.truePeak = Math.max(this.truePeak, peak)
      return peak
    }
    let a = 0,
      b = 0,
      c = 0,
      d = 0
    for (let i = 0; i < 12; i++) {
      const x = ring[p + i]
      a += phase0[i] * x
      b += phase1[i] * x
      c += phase1[11 - i] * x
      d += phase0[11 - i] * x
    }
    const peak = Math.max(
      Math.abs(sample),
      Math.abs(a) / 8192,
      Math.abs(b) / 8192,
      Math.abs(c) / 8192,
      Math.abs(d) / 8192,
    )
    this.truePeak = Math.max(this.truePeak, peak)
    return peak
  }

  flushedPeak() {
    const history = this.history.slice(),
      pos = this.pos,
      peak = this.truePeak,
      wait = this.pendingHistory
    for (let i = 0; i < 11; i++) this.interpolate(0)
    const flushed = this.truePeak
    this.history.set(history)
    this.pos = pos
    this.truePeak = peak
    this.pendingHistory = wait
    return flushed
  }
}

class Channel extends TruePeakDetector {
  private shelf: Section
  private rlb: Section
  peak = 0
  square = 0
  clipped = 0
  constructor(rate: number) {
    super()
    this.shelf = new Section(rate, true)
    this.rlb = new Section(rate, false)
  }
  add(value: number) {
    const absolute = Math.abs(value)
    if (absolute > 1) this.clipped++
    this.peak = Math.max(this.peak, absolute)
    this.square += value * value
    this.interpolate(value)
    const weighted = this.rlb.filter(this.shelf.filter(value))
    return weighted * weighted
  }
}

function loudness(power: number) {
  return -0.691 + 10 * Math.log10(power)
}

// Accumulate energies (not logarithms) in 0.01 LU buckets. This bounds
// analysis memory independently of render duration.
class Distribution {
  private counts = new Uint32Array(16001)
  private powers = new Float64Array(16001)
  private total = 0
  private values = 0
  add(power: number) {
    const lu = loudness(power)
    if (lu <= -70) return
    const bucket = Math.min(16000, Math.round((lu + 70) * 100))
    this.counts[bucket]++
    this.powers[bucket] += power
    this.total += power
    this.values++
  }
  copy() {
    const result = new Distribution()
    result.counts.set(this.counts)
    result.powers.set(this.powers)
    result.total = this.total
    result.values = this.values
    return result
  }
  result(relative: number) {
    if (!this.values) return { lufs: -Infinity, range: 0 }
    const threshold = Math.max(-70, loudness(this.total / this.values) + relative)
    const start = Math.max(0, Math.round((threshold + 70) * 100))
    let count = 0,
      sum = 0
    for (let i = start; i < this.counts.length; i++) {
      count += this.counts[i]
      sum += this.powers[i]
    }
    const percentile = (fraction: number) => {
      const goal = 1 + Math.round(fraction * (count - 1))
      let seen = 0
      for (let i = start; i < this.counts.length; i++) {
        seen += this.counts[i]
        if (seen >= goal) return i
      }
      return 0
    }
    return {
      lufs: count ? loudness(sum / count) : -Infinity,
      range: (percentile(0.95) - percentile(0.1)) / 100,
    }
  }
}

export class ProgramMeter {
  private left: Channel
  private right?: Channel
  private frames = 0
  private rate: number
  private step: number
  private hops = 0
  private offset = 0
  private energy = 0
  private cross = 0
  private history = new Float64Array(300)
  private momentary = new Distribution()
  private short = new Distribution()
  private currentM = 0
  private currentS = 0
  private maxM = 0
  private maxS = 0

  constructor(rate: number, channels: number) {
    if (!Number.isFinite(rate) || rate < 8000 || rate > 384000 || ![1, 2].includes(channels))
      throw new RangeError('A program meter needs a valid mono or stereo stream.')
    this.rate = rate
    this.left = new Channel(rate)
    if (channels === 2) this.right = new Channel(rate)
    this.step = Math.round(rate / 100)
  }

  reset() {
    this.left = new Channel(this.rate)
    if (this.right) this.right = new Channel(this.rate)
    this.frames = this.hops = this.offset = this.energy = this.cross = 0
    this.currentM = this.currentS = this.maxM = this.maxS = 0
    this.history.fill(0)
    this.momentary = new Distribution()
    this.short = new Distribution()
  }

  liveBoundary() {
    this.left.liveBoundary()
    this.right?.liveBoundary()
  }

  // Ten-millisecond updates catch maxima between the absolute and relative
  // gating windows. Summing only the active window avoids cumulative drift.
  private window(length: number, skip = 0) {
    const h = this.history
    let sum = 0,
      index = (this.hops + h.length - 1) % h.length
    for (let i = skip; i < length; i++) {
      sum += h[index]
      index = index ? index - 1 : h.length - 1
    }
    return sum / length
  }

  add(left: Float32Array, right: Float32Array, count: number) {
    const stereo = this.right
    if (!Number.isInteger(count) || count < 0 || count > left.length || (stereo && count > right.length))
      throw new RangeError('Invalid meter block size.')
    for (let i = 0; i < count; i++) {
      const x = left[i]
      if (!Number.isFinite(x) || (stereo && !Number.isFinite(right[i])))
        throw new Error('Non-finite meter input.')
      this.energy += this.left.add(x)
      if (stereo) {
        const y = right[i]
        this.energy += stereo.add(y)
        this.cross += x * y
      }
      if (++this.offset === this.step) {
        const h = this.history
        h[this.hops++ % h.length] = this.energy / this.step
        if (this.hops >= 40) {
          this.currentM = this.window(40)
          this.maxM = Math.max(this.currentM, this.maxM)
          if (this.hops % 10 === 0) this.momentary.add(this.currentM)
        }
        if (this.hops >= 300) {
          this.currentS = this.window(300)
          this.maxS = Math.max(this.currentS, this.maxS)
          if (this.hops % 10 === 0) this.short.add(this.currentS)
        }
        this.energy = this.offset = 0
      }
    }
    this.frames += count
  }

  /** Snapshot never pads or resets a live observation. */
  snapshot(): ExportReport {
    return this.report(0, false)
  }

  finish(gainDb = 0): ExportReport {
    return this.report(gainDb, true)
  }

  private report(gainDb: number, final: boolean): ExportReport {
    const l = this.left,
      r = this.right
    // EBU Tech 3342 recommends 1.5 s of trailing silence for a file. Only
    // the LRA distribution sees this padding. It cannot change audio length.
    let distribution = this.short
    if (final && this.hops >= 300) {
      distribution = this.short.copy()
      for (let i = 10 - (this.hops % 10); i <= 150; i += 10) distribution.add(this.window(300, i))
    }
    const peak = Math.max(l.peak, r?.peak ?? 0)
    const truePeak = Math.max(
      peak,
      final ? l.flushedPeak() : l.truePeak,
      (final ? r?.flushedPeak() : r?.truePeak) ?? 0,
    )
    const channels = r ? 2 : 1
    const rms = (l.square + (r?.square ?? 0)) / (Math.max(1, this.frames) * channels)
    return {
      frames: this.frames,
      rate: this.rate,
      channels,
      peakDb: 20 * Math.log10(peak),
      truePeakDb: 20 * Math.log10(truePeak),
      rmsDb: 10 * Math.log10(rms),
      lufs: this.momentary.result(-10).lufs,
      clipped: l.clipped + (r?.clipped ?? 0),
      gainDb,
      momentaryLufs: loudness(this.currentM),
      shortTermLufs: loudness(this.currentS),
      maxMomentaryLufs: loudness(this.maxM),
      maxShortTermLufs: loudness(this.maxS),
      rangeLu: distribution.result(-20).range,
      correlation: r && l.square && r.square ? this.cross / Math.sqrt(l.square * r.square) : 0,
    }
  }
}
