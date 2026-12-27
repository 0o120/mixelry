import { TruePeakDetector } from './meter'

/** Stereo-linked, 4x true-peak sidechain. A monotone minimum queue holds each
 * constraint through the attack smoother. A separate deterministic measurement
 * verifies residual interpolation overshoot before delivery. */
export class PrintLimiter {
  readonly delayFrames: number
  private left = new TruePeakDetector()
  private right = new TruePeakDetector()
  private ceiling: number
  private release: number
  private envelope = 1
  private minimum = 1
  private time = 0
  private front = 0
  private back = 0
  private values: Float64Array
  private when: Float64Array
  private gain: Float64Array
  private sum: number
  private gainIndex = 0
  private l: Float32Array
  private r: Float32Array
  private index = 0
  private stereo: boolean

  constructor(rate: number, channels: number, ceilingDb: number, releaseMs = 120) {
    if (!Number.isFinite(ceilingDb) || ceilingDb < -120 || ceilingDb > 0)
      throw new Error('Choose a true-peak ceiling from −120 to 0 dBTP.')
    if (!Number.isFinite(releaseMs) || releaseMs < 10 || releaseMs > 2000)
      throw new Error('Choose a limiter release from 10 to 2,000 milliseconds.')
    const attack = Math.max(1, Math.round(rate * 0.005))
    this.delayFrames = attack + 12
    this.stereo = channels === 2
    this.ceiling = 10 ** (ceilingDb / 20)
    this.release = -Math.expm1(-1000 / (rate * releaseMs))
    this.gain = new Float64Array(attack).fill(1)
    this.sum = attack
    this.values = new Float64Array(this.delayFrames + 14)
    this.when = new Float64Array(this.values.length)
    this.l = new Float32Array(this.delayFrames)
    this.r = new Float32Array(this.delayFrames)
  }

  private target(peak: number) {
    const length = this.values.length
    const limit = peak > this.ceiling ? this.ceiling / peak : 1
    while (this.front !== this.back && this.when[this.front] < this.time - length + 2)
      this.front = (this.front + 1) % length
    while (this.front !== this.back) {
      const previous = this.back ? this.back - 1 : length - 1
      if (this.values[previous] < limit) break
      this.back = previous
    }
    this.values[this.back] = limit
    this.when[this.back] = this.time
    this.back = (this.back + 1) % length
    const target = this.values[this.front]
    const smooth = this.envelope > target ? target : this.envelope + this.release * (target - this.envelope)
    this.envelope = smooth
    this.sum += smooth - this.gain[this.gainIndex]
    this.gain[this.gainIndex] = smooth
    this.gainIndex = (this.gainIndex + 1) % this.gain.length
    return Math.max(0, Math.min(1, this.sum / this.gain.length))
  }

  get reductionDb() {
    return -20 * Math.log10(Math.max(this.minimum, 1e-16)) || 0
  }

  /** Returns the number of valid delayed samples now at the start of each
   * plane. Flush by feeding exactly delayFrames zeros after the last block. */
  process(left: Float32Array, right: Float32Array, count: number) {
    let out = 0
    for (let i = 0; i < count; i++) {
      const x = left[i],
        y = this.stereo ? right[i] : 0
      const peak = Math.max(this.left.interpolate(x), this.stereo ? this.right.interpolate(y) : 0)
      const gain = this.target(peak)
      if (this.time++ >= this.delayFrames) {
        this.minimum = Math.min(this.minimum, gain)
        left[out] = this.l[this.index] * gain
        right[out] = this.r[this.index] * gain
        out++
      }
      this.l[this.index] = x
      this.r[this.index] = y
      this.index = (this.index + 1) % this.delayFrames
    }
    return out
  }
}
