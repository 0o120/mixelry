import type { Stereo } from './effects'
import { bound, gain } from './math'
import { Align, Scratch } from './rack'

/** Auxiliary monitoring never enters a track destination or export tap.
 * Blend pre/post contributions in one scratch pair, then delay the result
 * once to align it with the master processing path. */
export class CueSend {
  private readonly sum: Stereo
  private readonly scratch = new Scratch()
  private readonly line?: Align
  private pre = 0
  private post = 0
  private goalPre = 0
  private goalPost = 0
  private remaining = 0
  private retireAfter = -1
  constructor(sum: Stereo, latency: number, db: number, pre: boolean, ramp: number) {
    this.sum = sum
    if (latency > 0) this.line = new Align(latency)
    this.set(db, pre, ramp)
  }
  set(db: number, pre: boolean, ramp: number) {
    this.retireAfter = -1
    const amp = gain(bound(db, -120, 12))
    const nextPre = pre ? amp : 0,
      nextPost = pre ? 0 : amp
    // Editing another send must not restart this in-flight transition.
    if (ramp && nextPre === this.goalPre && nextPost === this.goalPost) return
    this.goalPre = nextPre
    this.goalPost = nextPost
    this.remaining = ramp
    if (!ramp) this.commit()
  }
  remove(ramp: number) {
    if (this.retireAfter >= 0) return
    this.set(-120, false, ramp)
    this.retireAfter = ramp + (this.line?.l.length ?? 0)
  }
  get retired() {
    return this.retireAfter === 0
  }
  private commit() {
    this.pre = this.goalPre
    this.post = this.goalPost
    this.remaining = 0
  }
  reset() {
    this.commit()
    this.line?.reset()
    if (this.retireAfter >= 0) this.retireAfter = 0
  }
  inherit(other?: CueSend) {
    if (!other) return
    this.line?.inherit(other.line)
    if (this.goalPre === other.goalPre && this.goalPost === other.goalPost && other.remaining) {
      this.pre = other.pre
      this.post = other.post
      this.remaining = other.remaining
    }
  }
  before(channel: Stereo, n: number) {
    const { l, r } = this.scratch
    let left = this.remaining
    for (let i = 0; i < n; i++) {
      if (left) this.pre += (this.goalPre - this.pre) / left--
      l[i] = channel.l[i] * this.pre
      r[i] = channel.r[i] * this.pre
    }
  }
  after(channel: Stereo, n: number) {
    const { l, r } = this.scratch
    for (let i = 0; i < n; i++) {
      if (this.remaining) this.post += (this.goalPost - this.post) / this.remaining--
      l[i] += channel.l[i] * this.post
      r[i] += channel.r[i] * this.post
    }
    this.line?.run(this.scratch, this.scratch, n)
    if (this.retireAfter >= 0) this.retireAfter = Math.max(0, this.retireAfter - n)
    for (let i = 0; i < n; i++) {
      this.sum.l[i] += l[i]
      this.sum.r[i] += r[i]
    }
  }
}
