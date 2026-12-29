/** Optional dry stereo monitor. A start, disarm or device-layout change
 * joins from the last emitted contribution. Never read a fresh input sample
 * for the monitor after the user switches it off. Capture is independent. */
export class InputMonitor {
  private readonly duration: number
  private width = 0
  private remaining = 0
  private priorL = 0
  private priorR = 0
  private lastL = 0
  private lastR = 0
  constructor(rate: number) {
    this.duration = Math.max(1, Math.round(0.005 * rate))
  }
  reset() {
    this.width = this.remaining = this.priorL = this.priorR = this.lastL = this.lastR = 0
  }
  /** Preserve the last sample for a bounded handoff between hearing the
   * input directly and a delayed copy on the audition path. */
  handoff() {
    this.width = -1
  }
  mix(input: Float32Array[] | undefined, left: Float32Array, right: Float32Array, enabled: boolean) {
    const width = enabled ? (input?.length ?? 0) : 0
    if (this.width !== width) {
      this.width = width
      this.priorL = this.lastL
      this.priorR = this.lastR
      this.remaining = this.duration
    }
    if (!width && !this.remaining) return
    const a = width ? input?.[0] : undefined
    const b = width > 1 ? input?.[1] : a
    for (let i = 0; i < left.length; i++) {
      let l = a && Number.isFinite(a[i]) ? a[i] * 0.5 : 0
      let r = b && Number.isFinite(b[i]) ? b[i] * 0.5 : 0
      if (this.remaining) {
        const x = this.remaining-- / this.duration
        const gain = x * x * (3 - 2 * x)
        l += (this.priorL - l) * gain
        r += (this.priorR - r) * gain
      }
      this.lastL = l
      this.lastR = r
      left[i] += l
      right[i] += r
    }
  }
}
