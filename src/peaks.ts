import { RATE, type PCM, type Range } from './model'

/** Live summaries are independent of the immutable raw packets sent for
 * recovery. Halving the retained column count doubles the stride. */
export class RecordingPeaks {
  readonly low: Float32Array[] = []
  readonly high: Float32Array[] = []
  stride = 128
  columns = 0
  written = 0
  revision = 0
  rate = RATE
  gaps = 0
  clipped = false
  constructor(
    readonly start: number,
    readonly loop?: Range,
    readonly limit = 262144,
  ) {}
  private reduce() {
    for (let c = 0; c < this.low.length; c++) {
      const l = this.low[c],
        h = this.high[c]
      for (let i = 0; i * 2 < this.columns; i++) {
        const j = Math.min(i * 2 + 1, this.columns - 1)
        l[i] = Math.min(l[i * 2], l[j])
        h[i] = Math.max(h[i * 2], h[j])
      }
    }
    this.columns = Math.ceil(this.columns / 2)
    this.stride *= 2
  }
  feed(pcm: PCM, offset: number) {
    if (!pcm.channels[0]?.length) return
    if (!this.low.length) {
      this.rate = pcm.rate
      for (let i = 0; i < pcm.channels.length; i++) {
        this.low.push(new Float32Array(this.limit))
        this.high.push(new Float32Array(this.limit))
      }
    }
    if (offset > this.written) this.gaps += offset - this.written
    const length = pcm.channels[0].length
    while (offset + length > this.limit * this.stride) this.reduce()
    for (let c = 0; c < this.low.length; c++) {
      const x = pcm.channels[c],
        l = this.low[c],
        h = this.high[c]
      if (!x) continue
      for (let j = 0; j < length;) {
        const index = Math.floor((j + offset) / this.stride)
        const stop = Math.min(length, (index + 1) * this.stride - offset)
        let min = index < this.columns ? l[index] : 1e9,
          max = index < this.columns ? h[index] : -1e9
        while (j < stop) {
          min = Math.min(min, x[j])
          max = Math.max(max, x[j])
          j++
        }
        if (min <= -1 || max >= 1) this.clipped = true
        l[index] = min
        h[index] = max
      }
    }
    this.written = offset + length
    this.columns = Math.ceil(this.written / this.stride)
    this.revision++
  }
  get bounds() {
    const recorded = (this.written * RATE) / this.rate
    const loop = this.loop
    if (!loop || recorded + this.start < loop.end)
      return { start: this.start, end: this.start + recorded, from: 0 }
    const width = loop.end - loop.start
    const body = (recorded + this.start - loop.end) % width
    return { start: loop.start, end: loop.start + body, from: recorded - body }
  }
}
