/** Reduce source blocks to interleaved min/max pairs. Coarsen adaptively if
 * duration was unknown at open time, with a fixed aggregate preview budget. */
const LIMIT = 16 * 1024 * 1024

export class Preview {
  stride = 256
  private planes: Float32Array[]
  private frames = 0
  private maxPairs: number
  constructor(channels: number, frames = 0) {
    this.maxPairs = Math.floor(LIMIT / channels / 8)
    while (Math.ceil(frames / this.stride) > this.maxPairs) this.stride *= 2
    const length = Math.ceil(frames / this.stride) || 4096
    this.planes = Array.from({ length: channels }, () => new Float32Array(length * 2))
  }
  private ensure(end: number) {
    while (Math.ceil(end / this.stride) > this.maxPairs) {
      const length = this.length
      for (const plane of this.planes) {
        for (let i = 0; i < length; i += 4) {
          const j = Math.min(length - 2, i + 2)
          plane[i / 2] = Math.min(plane[i], plane[j])
          plane[i / 2 + 1] = Math.max(plane[i + 1], plane[j + 1])
        }
      }
      this.stride *= 2
    }
    const need = Math.ceil(end / this.stride) * 2
    if (this.planes[0].length < need) {
      const capacity = Math.min(this.maxPairs * 2, Math.max(this.planes[0].length * 2, need))
      this.planes = this.planes.map((old) => {
        const next = new Float32Array(capacity)
        next.set(old)
        return next
      })
    }
  }
  private get length() {
    return Math.ceil(this.frames / this.stride) * 2
  }
  add(data: Float32Array[], count: number) {
    const start = this.frames,
      end = start + count
    this.ensure(end)
    const stride = this.stride
    for (let c = 0; c < data.length; c++) {
      const samples = data[c],
        dst = this.planes[c]
      for (let i = start; i < end;) {
        const group = Math.floor(i / stride)
        const until = Math.min(end, (group + 1) * stride)
        const output = group * 2
        let low = i % stride ? dst[output] : Infinity
        let high = i % stride ? dst[output + 1] : -Infinity
        for (; i < until; i++) {
          const value = samples[i - start]
          if (value < low) low = value
          if (value > high) high = value
        }
        dst[output] = low
        dst[output + 1] = high
      }
    }
    this.frames = end
  }
  finish() {
    return this.planes.map((plane) => plane.subarray(0, this.length))
  }
}
