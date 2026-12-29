import type { Range } from '../model'
import { BLOCK, type Renderer } from './render'

/** Finish the remaining few milliseconds of an interrupted graph fade
 * on the control message. Retain only the outgoing samples, so another
 * rapid edit never needs an unbounded chain of old renderers. */
export class FadeHistory {
  readonly left = new Float32Array(BLOCK)
  readonly right = new Float32Array(BLOCK)
  readonly cueL = new Float32Array(BLOCK)
  readonly cueR = new Float32Array(BLOCK)
  cueBL?: Float32Array
  cueBR?: Float32Array
  private bx?: Float32Array
  private by?: Float32Array
  private readonly a: Float32Array
  private readonly b: Float32Array
  private readonly x: Float32Array
  private readonly y: Float32Array
  private cursor = 0
  private remaining = 0
  constructor(duration: number) {
    this.a = new Float32Array(duration)
    this.b = new Float32Array(duration)
    this.x = new Float32Array(duration)
    this.y = new Float32Array(duration)
  }
  reset() {
    this.cursor = this.remaining = 0
  }
  /** Prepared on graph messages only. A project using one cue retains
   * its original scratch allocation. */
  enableB() {
    if (this.cueBL) return
    this.cueBL = new Float32Array(BLOCK)
    this.cueBR = new Float32Array(BLOCK)
    this.bx = new Float32Array(this.a.length)
    this.by = new Float32Array(this.a.length)
  }
  mix(
    left: Float32Array,
    right: Float32Array,
    offset: number,
    count: number,
    cueL?: Float32Array,
    cueR?: Float32Array,
    cueBL?: Float32Array,
    cueBR?: Float32Array,
  ) {
    const n = Math.min(count, this.remaining)
    for (let i = 0; i < n; i++) {
      const weight = this.remaining-- / this.a.length
      const k = this.cursor++,
        j = i + offset
      left[j] += (this.a[k] - left[j]) * weight
      right[j] += (this.b[k] - right[j]) * weight
      if (cueL && cueR) {
        cueL[j] += (this.x[k] - cueL[j]) * weight
        cueR[j] += (this.y[k] - cueR[j]) * weight
      }
      if (cueBL && cueBR && this.bx && this.by) {
        cueBL[j] += (this.bx[k] - cueBL[j]) * weight
        cueBR[j] += (this.by[k] - cueBR[j]) * weight
      }
    }
  }
  read(previous: Renderer, count: number, preview: boolean) {
    this.cueL.fill(0, 0, count)
    this.cueR.fill(0, 0, count)
    this.cueBL?.fill(0, 0, count)
    this.cueBR?.fill(0, 0, count)
    // Suppress the recording tap. A transition changes monitoring only.
    previous.render(
      this.left,
      this.right,
      0,
      count,
      preview,
      true,
      this.cueL,
      this.cueR,
      this.cueBL,
      this.cueBR,
    )
    this.mix(this.left, this.right, 0, count, this.cueL, this.cueR, this.cueBL, this.cueBR)
  }
  retain(previous: Renderer, count: number, preview: boolean, loop?: Range) {
    let position = 0
    while (position < count) {
      let size = Math.min(BLOCK, count - position)
      if (!preview && loop && loop.end > loop.start) {
        if (previous.frame >= loop.end - 1e-8) {
          const extra = Math.max(0, previous.frame - loop.end)
          previous.seek(loop.start + (extra % (loop.end - loop.start)), true)
        }
        size = Math.min(size, Math.max(1, Math.ceil((loop.end - previous.frame) / previous.step - 1e-8)))
      }
      this.read(previous, size, preview)
      for (let i = 0; i < size; i++, position++) {
        this.a[position] = this.left[i]
        this.b[position] = this.right[i]
        this.x[position] = this.cueL[i]
        this.y[position] = this.cueR[i]
        if (this.cueBL && this.cueBR) {
          this.bx![position] = this.cueBL[i]
          this.by![position] = this.cueBR[i]
        }
      }
    }
    this.cursor = 0
    this.remaining = count
  }
}
