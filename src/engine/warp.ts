import type { AudioClip } from '../model'
import type { EntryMap, PageCache, PageInfo, Source } from './pages'
import type { Kernel } from './sample'

// Reuse one normalized kernel as a continuous radial low-pass lookup.
// Per-anchor rate changes never allocate another phase bank on the audio
// thread. Interpolation radius is measured in native source samples.
let shared: Float32Array | undefined
function radial(bank: Kernel) {
  if (shared) return shared
  const { phases, taps, values } = bank
  const table = new Float32Array((phases * taps) / 2 + 2)
  for (let i = 0; i < taps / 2; i++) {
    for (let p = 0; p < phases; p++) table[i * phases + p] = values[(phases - p) * taps + taps / 2 + i]
  }
  return (shared = table)
}
function smooth(x: number) {
  return x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x)
}

/** Evaluate a piecewise source map and choose interpolation support from
 * the local slope. A faster neighbor narrows the cutoff just before its
 * boundary, then relaxes over 48 frames when returning to a slower rate.
 * A unity segment recovers exact integral samples away from the seam. */
export class WarpReader {
  readonly points: NonNullable<AudioClip['warp']>
  private readonly slopes: Float64Array
  private readonly table: Float32Array
  private readonly phases: number
  private readonly radius: number
  private readonly frames: number
  private readonly stream?: PageInfo
  private readonly cache: PageCache
  private readonly pages?: EntryMap
  private readonly channelL: number
  private readonly channelR: number
  private readonly rawL: Float32Array
  private readonly rawR: Float32Array
  private segment = 0
  left = 0
  right = 0
  missing = false
  constructor(
    points: NonNullable<AudioClip['warp']>,
    source: Source,
    cache: PageCache,
    channelL: number,
    channelR: number,
    bank: Kernel,
    fixedSlope?: number,
  ) {
    this.points = points
    this.slopes = new Float64Array(points.length - 1)
    for (let i = 0; i < this.slopes.length; i++) {
      const a = points[i],
        b = points[i + 1]
      this.slopes[i] = fixedSlope ?? (b.source - a.source) / (b.frame - a.frame)
    }
    this.table = radial(bank)
    this.phases = bank.phases
    this.radius = bank.taps / 2
    this.cache = cache
    this.stream = source.stream
    this.pages = source.stream ? cache.pages(source.stream.id) : undefined
    this.channelL = channelL
    this.channelR = channelR
    this.rawL = source.channels[channelL]
    this.rawR = source.channels[channelR]
    this.frames = source.stream?.frames ?? this.rawL.length
  }
  read(frame: number, step: number) {
    this.missing = false
    const points = this.points,
      slopes = this.slopes
    let index = this.segment
    if (frame < points[index].frame || frame >= points[index + 1].frame) {
      let lo = 0,
        hi = points.length - 1
      while (hi > lo + 1) {
        const mid = (lo + hi) >>> 1
        if (points[mid].frame <= frame) lo = mid
        else hi = mid
      }
      index = this.segment = lo
    }
    const a = points[index],
      b = points[index + 1]
    const position = a.source + (frame - a.frame) * slopes[index]
    const inc = Math.abs(step),
      exactSpeed = Math.abs(slopes[index]) * inc
    let cutoffRatio = Math.max(1, exactSpeed)
    const transition = inc * 48
    if (index > 0 && frame - a.frame < transition) {
      const faster = Math.abs(slopes[index - 1]) * inc
      cutoffRatio += Math.max(0, faster - cutoffRatio) * (1 - smooth((frame - a.frame) / transition))
    }
    if (index + 1 < slopes.length && b.frame - frame < transition) {
      const faster = Math.abs(slopes[index + 1]) * inc
      cutoffRatio += Math.max(0, faster - cutoffRatio) * (1 - smooth((b.frame - frame) / transition))
    }
    const nearest = Math.round(position)
    const direct =
      Math.abs(exactSpeed - 1) < 1e-10 && Math.abs(position - nearest) < 1e-7
        ? 1 - smooth((cutoffRatio - 1) / 0.06)
        : 0
    const stream = this.stream
    let left = this.rawL,
      right = this.rawR
    let origin = 0,
      boundary = stream ? 0 : this.frames
    if (direct === 1) {
      if (nearest < 0 || nearest >= this.frames) {
        this.left = this.right = 0
        return
      }
      if (stream) {
        const page = Math.floor(nearest / stream.blockSize)
        const entry = this.pages!.get(page)
        if (!entry) {
          this.missing = true
          return
        }
        this.cache.touch(entry)
        origin = page * stream.blockSize
        left = entry.channels[this.channelL]
        right = entry.channels[this.channelR]
      }
      this.left = left[nearest - origin]
      this.right = right[nearest - origin]
      return
    }
    const scale = this.phases / cutoffRatio
    const size = Math.min(384, Math.ceil(this.radius * cutoffRatio))
    const base = Math.floor(position)
    const table = this.table
    let sumL = 0,
      sumR = 0,
      exactL = 0,
      exactR = 0,
      norm = 0
    for (let j = base + 1 - size; j <= base + size; j++) {
      const x = Math.abs(j - position)
      const phase = x * scale
      const bin = Math.floor(phase)
      if (bin + 1 >= table.length) continue
      let weight = table[bin] + (table[bin + 1] - table[bin]) * (phase - bin)
      if (cutoffRatio > 4) {
        const window = 1 - (x * x) / (size * size)
        weight *= window * window
      }
      norm += weight
      if (j < 0 || j >= this.frames) continue
      if (stream && (j < origin || j >= boundary)) {
        const page = Math.floor(j / stream.blockSize)
        const entry = this.pages!.get(page)
        if (!entry) {
          this.missing = true
          return
        }
        this.cache.touch(entry)
        origin = page * stream.blockSize
        boundary = origin + stream.blockSize
        left = entry.channels[this.channelL]
        right = entry.channels[this.channelR]
      }
      const l = left[j - origin],
        r = right[j - origin]
      sumL += weight * l
      sumR += weight * r
      if (nearest === j) {
        exactL = l
        exactR = r
      }
    }
    const multiplier = norm > 1e-12 ? (1 - direct) / norm : 0
    this.left = sumL * multiplier + direct * exactL
    this.right = sumR * multiplier + direct * exactR
  }
}
