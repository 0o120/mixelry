import { Base, type Processor, type Stereo } from './effect-core'
import { cycleAt, flushTiny, gain } from './math'

/** Eight incommensurate delay lines with a lossless Householder reflection.
 * Each feedback coefficient is computed from its own round-trip length.
 * Decay is the target time to -60 dB in the undamped bands. */
export class Room extends Base {
  private readonly delays = [0.02973, 0.03311, 0.03869, 0.04153, 0.04493, 0.04963, 0.05371, 0.05933].map(
    (time) => new Float32Array(Math.round(time * this.rate * this.p.size.base) | 1),
  )
  private readonly indices = new Int32Array(8)
  private readonly low = new Float64Array(8)
  private readonly returns = new Float64Array(8)
  private readonly preL = new Float32Array(Math.round((this.rate * this.p.preDelay.base) / 1000))
  private readonly preR = new Float32Array(this.preL.length)
  private head = 0
  private previousDecay = 0
  reset() {
    for (let i = 0; i < 8; i++) this.delays[i].fill(0)
    this.indices.fill(0)
    this.low.fill(0)
    this.preL.fill(0)
    this.preR.fill(0)
    this.head = 0
  }
  inherit(prior: Processor) {
    if (!(prior instanceof Room)) return
    if (prior.preL.length === this.preL.length) {
      this.preL.set(prior.preL)
      this.preR.set(prior.preR)
      this.head = prior.head
    }
    if (prior.p.size.base !== this.p.size.base) return
    this.low.set(prior.low)
    this.indices.set(prior.indices)
    for (let i = 0; i < 8; i++) this.delays[i].set(prior.delays[i])
  }
  process({ l, r }: Stereo, _side: Stereo | undefined, n: number, frame: number, step: number) {
    const lines = this.delays,
      pos = this.indices,
      state = this.low,
      returns = this.returns
    for (let i = 0; i < n; i++) {
      const t = frame + i * step
      const damp = this.p.damping.at(t),
        decay = this.p.decay.at(t)
      if (decay !== this.previousDecay) {
        for (let k = 0; k < 8; k++)
          returns[k] = Math.exp((-Math.LN10 * 3 * lines[k].length) / (decay * this.rate))
        this.previousDecay = decay
      }
      let left = l[i],
        right = r[i]
      if (this.preL.length) {
        left = this.preL[this.head]
        right = this.preR[this.head]
        this.preL[this.head] = l[i]
        this.preR[this.head] = r[i]
        if (++this.head >= this.preL.length) this.head = 0
      }
      let sum = 0
      for (let k = 0; k < 8; k++) {
        const sample = lines[k][pos[k]]
        const value = sample + damp * (state[k] - sample)
        state[k] = Math.abs(value) < 1e-25 ? 0 : value
        sum += state[k]
      }
      for (let k = 0; k < 8; k++) {
        const drive = (k & 1 ? right : left) * (k & 2 ? -0.45 : 0.45)
        lines[k][pos[k]] = drive + (state[k] - sum * 0.25) * returns[k]
        if (++pos[k] === lines[k].length) pos[k] = 0
      }
      const a = (state[0] - state[1] + state[2] + state[3] - state[4] + state[5] - state[6] - state[7]) * 0.36
      // Orthogonal output patterns for each input's four direct returns.
      // Keeping one input entirely in the side channel would cancel its
      // early reflections when a mix is folded down to mono.
      const b = (state[0] - state[1] - state[2] - state[3] - state[4] + state[5] + state[6] + state[7]) * 0.36
      const mid = (a + b) * 0.5,
        side = (a - b) * 0.5 * this.p.width.at(t)
      l[i] += (mid + side - l[i]) * this.wet
      r[i] += (mid - side - r[i]) * this.wet
    }
  }
}

function read(buffer: Float32Array, position: number) {
  if (position < 0) position += buffer.length
  const i = Math.floor(position)
  const j = i + 1 === buffer.length ? 0 : i + 1
  return buffer[i] + (buffer[j] - buffer[i]) * (position - i)
}

function allPass(memory: Float64Array, sample: number, hz: number, rate: number) {
  const k = Math.tan(Math.PI * Math.min(hz / rate, 0.45))
  const a = (1 - k) / (1 + k)
  let value = sample
  for (let i = 0; i < memory.length; i++) {
    const out = -a * value + memory[i]
    memory[i] = value + a * out
    value = out
  }
  return value
}

export class Modulation extends Base {
  private readonly l = new Float32Array(Math.ceil(this.rate * 0.04))
  private readonly r = new Float32Array(this.l.length)
  private readonly stateL = new Float64Array(6)
  private readonly stateR = new Float64Array(6)
  private head = 0
  private phase = NaN
  private priorL = 0
  private priorR = 0
  reset() {
    this.l.fill(0)
    this.r.fill(0)
    this.stateL.fill(0)
    this.stateR.fill(0)
    this.head = this.priorL = this.priorR = 0
    this.phase = NaN
  }
  inherit(prior: Processor) {
    if (!(prior instanceof Modulation)) return
    this.l.set(prior.l)
    this.r.set(prior.r)
    this.stateL.set(prior.stateL)
    this.stateR.set(prior.stateR)
    this.head = prior.head
    this.phase = prior.phase
    this.priorL = prior.priorL
    this.priorR = prior.priorR
  }
  process({ l, r }: Stereo, _side: Stereo | undefined, n: number, frame: number, step: number) {
    const phaser = this.type === 'phaser',
      chorus = this.type === 'chorus'
    const center = this.rate * (chorus ? 0.018 : 0.0037)
    const amount = this.rate * (chorus ? 0.007 : 0.0035)
    if (!Number.isFinite(this.phase)) {
      this.phase = this.p.rate.lane?.activeAt(frame)
        ? 0
        : 2 * Math.PI * cycleAt(frame, step, this.p.rate.base / this.rate)
    }
    for (let i = 0; i < n; i++) {
      const t = frame + step * i
      const feedback = this.p.feedback.at(t)
      const depth = this.p.depth.at(t)
      const m = Math.sin(this.phase) * depth,
        s = Math.cos(this.phase) * depth
      this.phase += (this.p.rate.at(t) * 2 * Math.PI) / this.rate
      if (this.phase >= 2 * Math.PI) this.phase -= 2 * Math.PI
      if (phaser) {
        this.priorL = allPass(this.stateL, l[i] + feedback * this.priorL, 720 * 2 ** (m * 2.8), this.rate)
        this.priorR = allPass(this.stateR, r[i] + feedback * this.priorR, 720 * 2 ** (s * 2.8), this.rate)
      } else {
        this.priorL = read(this.l, this.head - center - m * amount)
        this.priorR = read(this.r, this.head - center - s * amount)
        this.l[this.head] = flushTiny(l[i] + this.priorL * feedback)
        this.r[this.head] = flushTiny(r[i] + this.priorR * feedback)
        if (++this.head >= this.l.length) this.head = 0
      }
      l[i] += (this.priorL - l[i]) * this.wet
      r[i] += (this.priorR - r[i]) * this.wet
    }
    if (phaser) {
      this.priorL = flushTiny(this.priorL)
      this.priorR = flushTiny(this.priorR)
      for (let i = 0; i < this.stateL.length; i++) {
        this.stateL[i] = flushTiny(this.stateL[i])
        this.stateR[i] = flushTiny(this.stateR[i])
      }
    }
  }
}

export class Image extends Base {
  process({ l, r }: Stereo, _side: Stereo | undefined, n: number, frame: number, step: number) {
    const p = this.p
    let midGain = gain(p.mid.base),
      sideGain = gain(p.side.base) * p.width.base
    for (let i = 0; i < n; i++) {
      if (this.automated) {
        const t = frame + i * step
        midGain = gain(p.mid.at(t))
        sideGain = gain(p.side.at(t)) * p.width.at(t)
      }
      const mid = (l[i] + r[i]) * 0.5 * midGain
      const side = (l[i] - r[i]) * 0.5 * sideGain
      l[i] += (mid + side - l[i]) * this.wet
      r[i] += (mid - side - r[i]) * this.wet
    }
  }
}

function grain(data: Float32Array, cursor: number, phase: number, span: number) {
  const second = phase < 0.5 ? phase + 0.5 : phase - 0.5
  const weight = 0.5 - 0.5 * Math.cos(phase * 2 * Math.PI)
  const a = read(data, cursor - 3 - span * phase)
  const b = read(data, cursor - 3 - span * second)
  return a * weight + b * (1 - weight)
}

/** Two overlapping read heads create a deliberately delayed, shifting
 * repeat. The separate Signalsmith bounce supplies fixed-range editing. */
export class PitchEcho extends Base {
  private readonly span = Math.round((this.rate * this.p.window.base) / 1000)
  private readonly left = new Float32Array(this.span + 8)
  private readonly right = new Float32Array(this.left.length)
  private cursor = 0
  private phase = NaN
  reset() {
    this.left.fill(0)
    this.right.fill(0)
    this.cursor = 0
    this.phase = NaN
  }
  inherit(prior: Processor) {
    if (!(prior instanceof PitchEcho) || prior.span !== this.span) return
    this.left.set(prior.left)
    this.right.set(prior.right)
    this.cursor = prior.cursor
    this.phase = prior.phase
  }
  process({ l, r }: Stereo, _side: Stereo | undefined, n: number, frame: number, step: number) {
    const p = this.p
    let delta = (1 - 2 ** (p.semitones.base / 12)) / this.span
    if (!Number.isFinite(this.phase))
      this.phase = p.semitones.lane?.activeAt(frame) ? 0 : cycleAt(frame, step, delta)
    for (let i = 0; i < n; i++) {
      const t = frame + i * step
      if (p.semitones.lane) delta = (1 - 2 ** (p.semitones.at(t) / 12)) / this.span
      const a = grain(this.left, this.cursor, this.phase, this.span)
      const b = grain(this.right, this.cursor, (this.phase + p.spread.at(t) * 0.25) % 1, this.span)
      const feedback = p.feedback.at(t)
      this.left[this.cursor] = flushTiny(l[i] + a * feedback)
      this.right[this.cursor] = flushTiny(r[i] + b * feedback)
      l[i] += (a - l[i]) * this.wet
      r[i] += (b - r[i]) * this.wet
      if (++this.cursor >= this.left.length) this.cursor = 0
      this.phase += delta
      this.phase -= Math.floor(this.phase)
    }
  }
}
