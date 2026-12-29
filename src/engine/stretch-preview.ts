import type { AudioClip } from '../model'
import type { MonitorClip } from '../clip-time'
import {
  sourceAt,
  STRETCH_HOP_SECONDS,
  STRETCH_SEARCH_SECONDS,
  type EntryMap,
  type PageCache,
  type Source,
} from './pages'

const PROBES = 32
const PHASES = 128
const filters = new Map<number, Float32Array>()

function cubic(a: number, b: number, c: number, d: number, t: number) {
  return b + 0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)))
}

function interpolate(plane: Float32Array, i: number, d: number, t: number) {
  return cubic(plane[i - d], plane[i], plane[i + d], plane[i + 2 * d], t)
}

// A short, normalized low-pass for the audition path. It only depends
// on the device conversion ratio and the requested grain pitch.
function lowpass(ratio: number) {
  let filter = filters.get(ratio)
  if (filter) return filter
  const taps = 2 * Math.min(32, Math.ceil(8 * ratio))
  filter = new Float32Array((PHASES + 1) * taps)
  const cutoff = 0.9 / ratio
  for (let p = 0; p <= PHASES; p++) {
    let sum = 0
    for (let j = 0; j < taps; j++) {
      const x = j + 1 - taps / 2 - p / PHASES
      const w = 0.5 + 0.5 * Math.cos((2 * Math.PI * x) / taps)
      const value = w * (x === 0 ? cutoff : Math.sin(Math.PI * cutoff * x) / (Math.PI * x))
      filter[p * taps + j] = value
      sum += value
    }
    for (let j = 0; j < taps; j++) filter[p * taps + j] /= sum
  }
  if (filters.size >= 8) filters.delete(filters.keys().next().value!)
  filters.set(ratio, filter)
  return filter
}

/** Real-time waveform-similarity overlap/add for the temporary edit only.
 * The clip map anchors each grain in absolute time. A short correlation
 * search aligns the incoming grain, with one offset for both channels.
 * No worker, forward processing delay or in-callback allocation is needed. */
export class StretchReader {
  left = 0
  right = 0
  missing = false
  private readonly pages?: EntryMap
  private readonly block: number
  private window?: Float32Array[]
  private probePlanes?: Float32Array[]
  private nextPlanes?: Float32Array[]
  private probeBase = 0
  private windowStart = 0
  private windowEnd = 0
  private incomingPage?: Float32Array[]
  private incomingStart = 0
  private incomingEnd = 0
  private readonly ratio: number
  private readonly interval: number
  private readonly first: number
  private readonly span: number
  private readonly direction: number
  private readonly length: number
  private readonly count: number
  private readonly hop: number
  private readonly stride: number
  private readonly search: number
  private readonly slot: number
  private due = Infinity
  private prepared = -1
  private readonly filter?: Float32Array
  private readonly offsets = new Int32Array(PROBES)
  private readonly physicalOffsets = new Int32Array(PROBES)
  private readonly reference = new Float32Array(PROBES)
  private readonly other = new Float32Array(PROBES)
  private index = -2
  private outgoing = 0
  private incoming = 0
  private stereo = false
  private energy = 0
  constructor(
    private clip: AudioClip,
    private source: Source,
    projectRate: number,
    outputRate: number,
    private cache: PageCache,
    private channelL: number,
    private channelR: number,
    order = 0,
  ) {
    const { stream, rate } = source
    if (stream) this.pages = cache.pages(stream.id)
    this.block = stream?.blockSize ?? 0
    this.ratio = rate / projectRate
    this.interval = projectRate / outputRate
    const n = stream?.frames ?? source.channels[0].length
    const lo = Math.max(0, Math.round(clip.warp?.[0]?.source ?? clip.offset))
    const hi =
      Math.min(
        n,
        Math.round(clip.warp?.at(-1)?.source ?? clip.offset + clip.length * clip.speed * this.ratio),
      ) - 1
    this.span = Math.max(0, hi - lo)
    this.first = clip.reverse ? hi : lo
    this.direction = clip.reverse ? -1 : 1
    this.length = Math.max(0, clip.length - this.interval)
    const controls = (clip as MonitorClip).previewTiming
    const pitch = controls
      ? (controls.preservePitch ? controls.varispeed : controls.effective) * 2 ** (controls.semitones / 12)
      : 1
    const grainRate = this.ratio * pitch
    const maxHop = Math.max(
      this.interval,
      Math.min((projectRate * STRETCH_HOP_SECONDS) / Math.max(1, pitch), this.span / (2 * grainRate)),
    )
    this.count = Math.max(1, Math.ceil(this.length / maxHop))
    this.hop = this.length / this.count || this.interval
    // An irrational rotation spreads adjacent and nested selections
    // across the hop. Only the time of the calculation changes.
    this.slot = this.hop * (0.08 + 0.7 * ((0.5 + order * 0.6180339887498949) % 1))
    this.stride = Math.min(this.span / 2, this.hop * grainRate)
    this.search = Math.round(rate * STRETCH_SEARCH_SECONDS)
    if (rate * pitch > outputRate) this.filter = lowpass((rate * pitch) / outputRate)
    // Slightly irregular spacing avoids sampling only the zero crossings
    // of a tone at a multiple of the probe rate.
    for (let i = 0; i < PROBES; i++) {
      const phase = (i + 0.15 + (((i * 13) % PROBES) * 0.7) / PROBES) / PROBES
      this.offsets[i] = Math.round((phase - 1) * this.stride)
      this.physicalOffsets[i] = this.direction * this.offsets[i]
    }
  }
  reset() {
    this.index = -2
    this.prepared = -1
    this.due = Infinity
  }
  private buffered(center: number) {
    if (!this.pages) return true
    // Include both overlap windows and the optional isolated-hit scan.
    // Speculation must never request a page or count a dropout.
    const radius = this.search + Math.ceil(this.stride * 2.25) + 4
    const lo = Math.max(0, Math.min(this.incoming - 2, center - radius))
    const hi = Math.min(this.span, Math.max(this.incoming + this.stride + 2, center + radius))
    const a = this.first + lo * this.direction,
      b = this.first + hi * this.direction
    const start = Math.floor(Math.min(a, b) / this.block),
      end = Math.floor(Math.max(a, b) / this.block)
    if (end - start > 16) return false
    for (let i = start; i <= end; i++) if (!this.pages.has(i)) return false
    return true
  }
  finishBlock(end: number) {
    if (end >= this.due && !this.missing) {
      this.due = Infinity
      const k = this.index + 2
      const center = this.anchor(k)
      if (this.buffered(center)) {
        const next = this.align(center, k, this.incoming)
        if (!this.missing) this.prepared = next
        this.missing = false
      }
    }
    // A feeder transfer can recycle the page between callbacks. Never
    // retain a valid pointer beyond the synchronous mix of one region.
    this.window = undefined
    this.incomingPage = undefined
    this.incomingStart = this.incomingEnd = 0
    this.probePlanes = this.nextPlanes = undefined
    this.windowStart = this.windowEnd = 0
  }
  inherit(other: StretchReader) {
    const a = this.clip,
      b = other.clip
    if (
      a.assetId !== b.assetId ||
      a.start !== b.start ||
      a.length !== b.length ||
      a.speed !== b.speed ||
      this.stride !== other.stride ||
      a.offset !== b.offset ||
      a.reverse !== b.reverse ||
      this.channelL !== other.channelL ||
      this.channelR !== other.channelR ||
      this.source !== other.source ||
      a.warp?.length !== b.warp?.length
    )
      return
    if (a.warp && b.warp)
      for (let i = 0; i < a.warp.length; i++)
        if (a.warp[i].frame !== b.warp[i].frame || a.warp[i].source !== b.warp[i].source) return
    this.index = other.index
    this.outgoing = other.outgoing
    this.incoming = other.incoming
    this.prepared = other.prepared
    this.due = other.due
  }
  private at(x: number, channel: number) {
    const i = this.first + this.direction * Math.max(0, Math.min(this.span, x))
    if (!this.pages) return this.source.channels[channel][i] ?? 0
    if (i >= this.windowStart && i < this.windowEnd) return this.window![channel][i - this.windowStart]
    const k = Math.floor(i / this.block),
      page = this.pages.get(k)
    if (!page) {
      this.missing = true
      return 0
    }
    this.cache.touch(page)
    this.window = page.channels
    this.windowStart = k * this.block
    this.windowEnd = this.windowStart + page.channels[channel].length
    return page.channels[channel][i - k * this.block] ?? 0
  }
  private sample(pos: number, channel: number) {
    const i = Math.floor(pos),
      t = pos - i
    if (t < 1e-8) return this.at(i, channel)
    if (t > 1 - 1e-8) return this.at(i + 1, channel)
    const a = this.at(i - 1, channel),
      b = this.at(i, channel),
      c = this.at(i + 1, channel),
      d = this.at(i + 2, channel)
    return cubic(a, b, c, d, t)
  }
  private unfiltered(pos: number, weight: number) {
    const i = Math.floor(pos),
      t = pos - i,
      d = this.direction
    if (i > 0 && i + 2 <= this.span) {
      let base = this.first + d * i
      let planes: Float32Array[] | undefined
      if (!this.pages) planes = this.source.channels
      else {
        if (base < this.windowStart || base >= this.windowEnd) this.at(i, this.channelL)
        if (base - 2 >= this.windowStart && base + 2 < this.windowEnd) {
          base -= this.windowStart
          planes = this.window
        }
      }
      if (planes) {
        const l = planes[this.channelL],
          r = planes[this.channelR]
        if (t < 1e-8 || t > 1 - 1e-8) {
          if (t > 1 - 1e-8) base += d
          this.left += l[base] * weight
          this.right += r[base] * weight
        } else {
          const a = interpolate(l, base, d, t)
          this.left += a * weight
          this.right += (l === r ? a : interpolate(r, base, d, t)) * weight
        }
        return
      }
    }
    const a = this.sample(pos, this.channelL)
    this.left += a * weight
    this.right += (this.channelL === this.channelR ? a : this.sample(pos, this.channelR)) * weight
  }
  private add(pos: number, weight: number) {
    if (!weight) return
    const filter = this.filter
    if (!filter) return this.unfiltered(pos, weight)
    const i = Math.floor(pos),
      taps = filter.length / (PHASES + 1),
      base = i + 1 - taps / 2
    const offset = Math.round((pos - i) * PHASES) * taps
    const d = this.direction
    let start = this.first + d * base
    const end = start + d * (taps - 1)
    let planes: Float32Array[] | undefined
    if (base >= 0 && base + taps - 1 <= this.span) {
      if (!this.pages) planes = this.source.channels
      else {
        if (start < this.windowStart || start >= this.windowEnd) this.at(base, this.channelL)
        if (
          start >= this.windowStart &&
          start < this.windowEnd &&
          end >= this.windowStart &&
          end < this.windowEnd
        ) {
          start -= this.windowStart
          planes = this.window
        }
      }
    }
    // The common case reads both channels in one tight loop. Split
    // pages and selection edges retain the exact same coefficients.
    let l = 0,
      r = 0
    if (planes) {
      const a = planes[this.channelL],
        b = planes[this.channelR]
      // Unroll pairs without regrouping products. Every kernel has an
      // even number of taps, including the downconversion limit.
      for (let k = 0; k < taps; k += 2, start += 2 * d) {
        const w = filter[offset + k]
        l += w * a[start]
        r += w * b[start]
        const z = filter[offset + k + 1]
        l += z * a[start + d]
        r += z * b[start + d]
      }
    } else {
      for (let k = 0; k < taps; k++) {
        const w = filter[offset + k]
        l += w * this.at(base + k, this.channelL)
        r += w * this.at(base + k, this.channelR)
      }
    }
    this.left += l * weight
    this.right += r * weight
  }
  /** Both grains normally read contiguous FIR spans. Keep separate page
   * views so a pair straddling a seam does not churn the LRU per sample. */
  private overlap(x: number, y: number, weight: number, filter: Float32Array) {
    const a = Math.floor(x),
      b = Math.floor(y),
      taps = filter.length / (PHASES + 1)
    let i = a + 1 - taps / 2,
      j = b + 1 - taps / 2
    if (i < 0 || j < 0 || i + taps - 1 > this.span || j + taps - 1 > this.span) return false
    i += this.first
    j += this.first
    let first = this.source.channels,
      second = first
    if (this.pages) {
      if (i < this.windowStart || i >= this.windowEnd) this.at(i - this.first, this.channelL)
      if (i < this.windowStart || i + taps > this.windowEnd) return false
      first = this.window!
      i -= this.windowStart
      if (j >= this.windowStart && j + taps <= this.windowEnd) {
        second = first
        j -= this.windowStart
      } else {
        if (j < this.incomingStart || j >= this.incomingEnd) {
          const index = Math.floor(j / this.block),
            page = this.pages.get(index)
          if (!page) return false
          this.cache.touch(page)
          this.incomingPage = page.channels
          this.incomingStart = index * this.block
          this.incomingEnd = this.incomingStart + page.channels[this.channelL].length
        }
        if (j + taps > this.incomingEnd) return false
        second = this.incomingPage!
        j -= this.incomingStart
      }
    }
    const l = first[this.channelL],
      r = first[this.channelR]
    const u = second[this.channelL],
      v = second[this.channelR]
    const p = Math.round((x - a) * PHASES) * taps,
      q = Math.round((y - b) * PHASES) * taps
    let al = 0,
      ar = 0,
      bl = 0,
      br = 0
    for (let k = 0; k < taps; k++) {
      const h = filter[p + k],
        g = filter[q + k]
      al += l[i + k] * h
      ar += r[i + k] * h
      bl += u[j + k] * g
      br += v[j + k] * g
    }
    this.left = al * (1 - weight) + bl * weight
    this.right = ar * (1 - weight) + br * weight
    return true
  }
  private anchor(k: number) {
    if (k === 0) return 0
    if (k >= this.count) return this.span
    const pos = (sourceAt(this.clip, k * this.hop, this.ratio, this.interval) - this.first) * this.direction
    return Math.max(this.stride, Math.min(this.span - this.stride, pos))
  }
  // Resolve the full search span once per grain. Normal pages cover
  // all candidates with one or two contiguous buffers, even in reverse.
  private bindProbes(lo: number, hi: number) {
    this.probePlanes = this.nextPlanes = undefined
    const x = lo + this.offsets[0],
      y = hi + this.offsets[PROBES - 1]
    if (x < 0 || y > this.span) return
    this.probeBase = this.first
    if (!this.pages) {
      this.probePlanes = this.source.channels
      return
    }
    const a = this.first + this.direction * x,
      b = this.first + this.direction * y
    const low = Math.floor(Math.min(a, b) / this.block),
      high = Math.floor(Math.max(a, b) / this.block)
    if (high - low > 1) return
    const head = this.pages.get(low)
    if (!head) return
    if (high !== low) {
      const tail = this.pages.get(high)
      if (!tail) return
      this.cache.touch(tail)
      this.nextPlanes = tail.channels
    }
    this.cache.touch(head)
    this.probeBase -= low * this.block
    this.probePlanes = head.channels
  }
  private correlation(center: number) {
    let power = 0,
      dot = 0
    const planes = this.probePlanes
    if (!planes) return this.boundaryCorrelation(center)
    const offsets = this.physicalOffsets,
      base = this.probeBase + this.direction * center
    const l = planes[this.channelL],
      r = planes[this.channelR],
      x = this.reference,
      y = this.other
    // Keep the original Float64 accumulation order and tie breaks.
    if (this.nextPlanes) {
      const nextL = this.nextPlanes[this.channelL],
        nextR = this.nextPlanes[this.channelR]
      const split = this.block
      for (let j = 0; j < PROBES; j++) {
        const at = base + offsets[j]
        const v = at < split ? l[at] : nextL[at - split]
        power += v * v
        dot += x[j] * v
        if (this.stereo) {
          const w = at < split ? r[at] : nextR[at - split]
          power += w * w
          dot += y[j] * w
        }
      }
    } else if (this.stereo)
      for (let j = 0; j < PROBES; j++) {
        const at = base + offsets[j],
          v = l[at],
          w = r[at]
        power += v * v
        dot += x[j] * v
        power += w * w
        dot += y[j] * w
      }
    else
      for (let j = 0; j < PROBES; j++) {
        const v = l[base + offsets[j]]
        power += v * v
        dot += x[j] * v
      }
    return (2 * dot) / (this.energy + power + 1e-30)
  }
  private boundaryCorrelation(center: number) {
    let power = 0,
      dot = 0
    for (let j = 0; j < PROBES; j++) {
      const v = this.at(center + this.offsets[j], this.channelL)
      power += v * v
      dot += this.reference[j] * v
      if (this.stereo) {
        const w = this.at(center + this.offsets[j], this.channelR)
        power += w * w
        dot += this.other[j] * w
      }
    }
    // Symmetric, energy-weighted similarity. Quiet tails do not pull a
    // loud onset into a region that should remain silent.
    return (2 * dot) / (this.energy + power + 1e-30)
  }
  /** A silent overlap has no phase to correlate. For a single isolated
   * short hit, place both neighboring grains on its mapped sample. This
   * avoids skipping the hit between two analysis windows, or repeating
   * it when moving more slowly. The scan covers at most 4,097 samples. */
  private transient(index: number) {
    if (Math.abs(this.stride - this.hop * this.ratio) > 1e-7) return NaN
    const speed = this.clip.speed
    const radius = Math.ceil(Math.max(1, speed) * this.stride)
    if (this.clip.warp?.length || radius > 2048 || speed < 0.25 || speed > 2.25) return NaN
    const time = index * this.stride
    const center = time * speed
    const lo = Math.max(0, Math.ceil(center - radius)),
      hi = Math.min(this.span, Math.floor(center + radius))
    const limit = Math.min(this.source.rate * 0.002, this.stride / 5)
    let first = -1,
      last = -1,
      at = 0,
      peak = 0
    const left = this.pages ? undefined : this.source.channels[this.channelL],
      right = this.pages ? undefined : this.source.channels[this.channelR]
    let sampleIndex = this.first + lo * this.direction
    for (let i = lo; i <= hi; i++, sampleIndex += this.direction) {
      const a = Math.abs(left ? left[sampleIndex] : this.at(i, this.channelL))
      const value = this.stereo
        ? Math.max(a, Math.abs(right ? right[sampleIndex] : this.at(i, this.channelR)))
        : a
      if (value <= 1e-6) continue
      if (first < 0) first = i
      if (i - first > limit) return NaN
      last = i
      if (value > peak) {
        peak = value
        at = i
      }
    }
    if (first <= lo || last >= hi || peak < 1e-4) return NaN
    const sample = this.interval * this.ratio
    const hit = Math.round(at / (speed * sample)) * sample
    const shift = Math.max(-1.25 * this.stride, Math.min(1.25 * this.stride, at + time - hit - center))
    return Math.max(0, Math.min(this.span, center + shift))
  }
  private align(nominal: number, index: number, previous: number) {
    const continuation = previous + this.stride
    if ((Math.abs(continuation - nominal) < 1e-7 && this.clip.speed === 1) || this.stride < PROBES)
      return nominal
    const lo = Math.ceil(Math.max(this.stride, nominal - this.search))
    const hi = Math.floor(Math.min(this.span - this.stride, nominal + this.search))
    if (hi <= lo) return nominal
    const origin = Math.round(continuation)
    let active = 0,
      a = 0,
      b = 0
    for (let j = 0; j < PROBES; j++) {
      const x = origin + this.offsets[j]
      const l = this.at(x, this.channelL),
        r = this.channelR === this.channelL ? l : this.at(x, this.channelR)
      this.reference[j] = l
      this.other[j] = r
      if (Math.abs(l) + Math.abs(r) > 1e-6) active++
      a += l * l
      b += r * r
    }
    this.stereo = this.channelL !== this.channelR
    this.energy = this.stereo ? a + b : a
    if (active <= 4) {
      const hit = this.transient(index)
      if (Number.isFinite(hit)) return hit
    }
    if (Math.abs(continuation - nominal) < 1e-7) return nominal
    if (this.energy < 1e-20) return nominal
    const penalty = 0.035 / this.search
    let best = Math.round(nominal)
    this.bindProbes(Math.min(lo, best), Math.max(hi, best))
    let score = this.correlation(best)
    let step = Math.max(1, Math.ceil((hi - lo) / 112))
    for (let i = lo; i <= hi; i += step) {
      const value = this.correlation(i) - Math.abs(i - nominal) * penalty
      if (value > score) {
        best = i
        score = value
      }
    }
    // The distance term selects the nearest strong match, then the
    // unpenalized local peak restores low-frequency phase accuracy.
    if (score < 0.22) return nominal
    score = this.correlation(best)
    while (step > 1) {
      const center = best
      step = Math.floor(step / 2)
      for (let i = center - step; i <= center + step; i += 2 * step) {
        if (i < lo || i > hi) continue
        const value = this.correlation(i)
        if (value > score) {
          best = i
          score = value
        }
      }
    }
    // Sub-sample refinement avoids a systematic frequency bias when an
    // integer number of periods falls between native sample positions.
    let offset = continuation - origin
    if (best > lo && best < hi) {
      const l = this.correlation(best - 1),
        m = this.correlation(best),
        r = this.correlation(best + 1)
      const curve = 2 * m - l - r
      if (curve > 1e-8) offset += Math.max(-0.5, Math.min(0.5, (r - l) / (2 * curve)))
    }
    return Math.min(hi, Math.max(lo, best + offset))
  }
  read(t: number) {
    this.missing = false
    const k = Math.min(this.count - 1, Math.max(0, Math.floor(t / this.hop)))
    if (k !== this.index) {
      const successive = k === this.index + 1
      this.outgoing = successive ? this.incoming : this.anchor(k)
      this.incoming =
        k + 1 === this.count
          ? this.span
          : successive && this.prepared >= 0
            ? this.prepared
            : this.align(this.anchor(k + 1), k + 1, this.outgoing)
      this.prepared = -1
      const due = k * this.hop + this.slot
      this.due = k + 2 < this.count && due > t + (successive ? 0 : 128 * this.interval) ? due : Infinity
      this.index = k
    }
    const phase = Math.max(0, Math.min(1, (t - k * this.hop) / this.hop))
    const x = this.outgoing + phase * this.stride,
      y = this.incoming + (phase - 1) * this.stride
    const weight = 0.5 - 0.5 * Math.cos(Math.PI * phase)
    this.left = this.right = 0
    if (Math.abs(x - y) < 1e-9) this.add(x, 1)
    else {
      if (
        this.filter &&
        this.direction === 1 &&
        weight > 0 &&
        weight < 1 &&
        this.overlap(x, y, weight, this.filter)
      )
        return
      this.add(x, 1 - weight)
      this.add(y, weight)
    }
  }
}
