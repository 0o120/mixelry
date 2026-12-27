export const WINDOW_FRAMES = 4096
export type WindowListener = (left: Float32Array, right: Float32Array, rate: number) => void
type Publish = (token: number, l: Float32Array, r: Float32Array) => void

/** Latest post-insert window. Never queue behind an unresponsive observer.
 * The rolling sample ring stays private and a single packet pair rotates
 * between worklet and host. Recording and pressure can suspend the tap. */
export class ChannelWindow {
  readonly id: string
  readonly token: number
  private readonly publish: Publish
  private readonly hop: number
  private readonly left = new Float32Array(WINDOW_FRAMES)
  private readonly right = new Float32Array(WINDOW_FRAMES)
  private a = new Float32Array(WINDOW_FRAMES)
  private b = new Float32Array(WINDOW_FRAMES)
  private index = 0
  private needed = WINDOW_FRAMES
  private busy = false
  private active = true
  dropped = 0
  constructor(id: string, token: number, rate: number, publish: Publish) {
    this.id = id
    this.token = token
    this.hop = Math.round(rate / 14)
    this.publish = publish
  }
  reset() {
    this.index = 0
    this.needed = WINDOW_FRAMES
  }
  enable(on: boolean) {
    if (on !== this.active) this.reset()
    this.active = on
  }
  recycle(token: number, a: Float32Array<ArrayBuffer>, b: Float32Array<ArrayBuffer>) {
    if (this.token !== token || a.length !== WINDOW_FRAMES || b.length !== WINDOW_FRAMES) return
    this.a = a
    this.b = b
    this.busy = false
  }
  push(left: Float64Array, right: Float64Array, n: number) {
    if (!this.active) return
    let cursor = this.index
    for (let i = 0; i < n; i++) {
      this.left[cursor] = left[i]
      this.right[cursor] = right[i]
      cursor = (cursor + 1) & (WINDOW_FRAMES - 1)
    }
    this.index = cursor
    this.needed -= n
    if (this.needed > 0) return
    this.needed += this.hop
    if (this.busy) {
      this.dropped++
      return
    }
    for (let i = 0; i < WINDOW_FRAMES; i++) {
      this.a[i] = this.left[cursor]
      this.b[i] = this.right[cursor]
      cursor = (cursor + 1) & (WINDOW_FRAMES - 1)
    }
    this.busy = true
    this.publish(this.token, this.a, this.b)
  }
}
