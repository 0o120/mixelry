import { RENDER_SIZE } from '../media/common'
import { TruePeakDetector } from '../media/meter'
import type { Speaker } from './model'

/** Stereo confidence mix. The center and ipsilateral surrounds use the
 * BS.775 table 2 coefficients. Heights use a project-specific -6 dB send.
 * LFE is always isolated from the confidence mix. */
export function foldSend(speaker: Speaker): readonly [number, number] {
  if (speaker === 'LFE') return [0, 0]
  if (speaker === 'FC') return [Math.SQRT1_2, Math.SQRT1_2]
  const gain = speaker[0] === 'F' ? 1 : speaker[0] === 'T' ? 0.5 : Math.SQRT1_2
  return speaker.endsWith('L') ? [gain, 0] : [0, gain]
}

export type Level = {
  /** Linear peak and RMS before sample-format quantization. */
  peak: number
  truePeak: number
  rms: number
  /** Offset from the first delivered sample, zero based. */
  peakAt: number
  over: number
}

export class LevelMeter {
  private peak = 0
  private peakAt = 0
  private sum = 0
  private count = 0
  private over = 0
  private detector = new TruePeakDetector()
  private remaining = 0

  add(input: Float64Array, n: number) {
    let peak = this.peak,
      over = this.over,
      sum = this.sum
    for (let i = 0; i < n; i++) {
      const value = Math.abs(input[i])
      // Each nonzero sample contributes to this sample and eleven more
      // phases of history. Skip only fully silent filter windows.
      if (value) this.remaining = 12
      if (this.remaining > 0) {
        this.detector.interpolate(input[i])
        this.remaining--
      }
      if (value > peak) {
        peak = value
        this.peakAt = this.count + i
      }
      if (value > 1) over++
      sum += value * value
    }
    if (!Number.isFinite(sum) || !Number.isFinite(Math.fround(peak)))
      throw Error('A spatial source is outside the floating-point range. Check routing and levels.')
    this.peak = peak
    this.sum = sum
    this.count += n
    this.over = over
  }
  result(): Level {
    return {
      peak: this.peak,
      truePeak: this.detector.flushedPeak(),
      rms: Math.sqrt(this.sum / this.count),
      peakAt: this.peakAt,
      over: this.over,
    }
  }
}

export class Bed {
  readonly planes: Float64Array[]
  readonly meters: LevelMeter[]
  readonly left = new Float64Array(RENDER_SIZE)
  readonly right = new Float64Array(RENDER_SIZE)
  readonly fold = [new LevelMeter(), new LevelMeter()]
  private readonly sends: number[][]
  constructor(order: readonly Speaker[], trimDb: number) {
    this.planes = order.map(() => new Float64Array(RENDER_SIZE))
    this.meters = order.map(() => new LevelMeter())
    const amp = 10 ** (trimDb / 20)
    this.sends = order.map((speaker) => foldSend(speaker).map((gain) => gain * amp))
  }
  mix(n: number) {
    this.left.fill(0, 0, n)
    this.right.fill(0, 0, n)
    for (let c = 0; c < this.planes.length; c++) {
      const row = this.planes[c],
        [l, r] = this.sends[c]
      this.meters[c].add(row, n)
      for (let i = 0; i < n; i++) {
        this.left[i] += row[i] * l
        this.right[i] += row[i] * r
      }
    }
    this.fold[0].add(this.left, n)
    this.fold[1].add(this.right, n)
  }
}

/** Interleave without quantizing through stereo. Float keeps headroom.
 * Integer export aborts on overload so a partial file is never committed. */
export class PlaneWriter {
  private state = 0x61d0b352
  constructor(
    readonly bits: 24 | 32,
    readonly dither = false,
  ) {}
  private uniform() {
    let x = this.state
    x ^= x << 13
    x ^= x >>> 17
    x ^= x << 5
    this.state = x
    return (x >>> 0) / 4294967296
  }
  pack(planes: Float64Array[], n: number) {
    const channels = planes.length
    const data = new Uint8Array(n * channels * (this.bits / 8))
    const view = new DataView(data.buffer)
    let at = 0
    for (let i = 0; i < n; i++)
      for (let c = 0; c < channels; c++) {
        const value = planes[c][i]
        if (this.bits === 32) {
          view.setFloat32(at, value, true)
          at += 4
        } else {
          if (!Number.isFinite(value) || Math.abs(value) > 1)
            throw Error('Channel ' + (c + 1) + ' exceeds 0 dBFS. Reduce the sends or print a float bed.')
          const noise = this.dither ? this.uniform() - this.uniform() : 0
          const sample = Math.max(-8388608, Math.min(8388607, Math.round(value * 8388608 + noise)))
          data[at++] = sample
          data[at++] = sample >> 8
          data[at++] = sample >> 16
        }
      }
    return data
  }
}
