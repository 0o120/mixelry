import type { MidiClip, Note } from '../model'
import { bound } from './math'
import type { TempoMap } from './time'

/** A note and all of its modulation destinations share one repeatable
 * probability decision. The result is independent of seeks and order. */
export function playsNote(note: Note) {
  if (note.velocity <= 0) return false
  const probability = note.probability ?? 1
  if (probability >= 1) return true
  if (probability <= 0) return false
  let h = 2166136261
  for (let i = 0; i < note.id.length; i++) h = Math.imul(h ^ note.id.charCodeAt(i), 16777619)
  return (h >>> 0) / 4294967296 < probability
}

export class Expression {
  frame = 0
  clock = 0
  pitch = 1
  volume = 1
  expression = 1
  panL = 1
  panR = 1
  pressure = 0
  timbre = 0.5
  modulation = 0
  vibratoCos = 0
  vibratoSin = 0
  sustained = false
  bank = 0
  program = 0
  private selectedMSB = 127
  private selectedLSB = 127
  private bend = 0
  private semitones?: number
  private cents = 0
  private fine = 8192
  private coarse = 0
  aftertouch?: Float32Array

  at(frame: number) {
    return this.clock + (frame - this.frame) * this.pitch
  }
  apply(frame: number, cc: number, value: number, range = 2, baseCents = 0, radians = 0) {
    const before = this.pitch * (baseCents + 50 * this.modulation)
    this.clock = this.at(frame)
    this.frame = frame
    const v = bound(value / 127, 0, 1)
    if (cc >= 128 && cc < 256) {
      this.aftertouch ??= new Float32Array(128)
      this.aftertouch[cc - 128] = v
    } else if (cc === -1) {
      this.bend = bound(value / 8192, -1, 1)
      this.updatePitch(range)
    } else if (cc === -2) this.program = value & 127
    else if (cc === 0) this.bank = ((value & 127) << 7) | (this.bank & 127)
    else if (cc === 32) this.bank = (this.bank & 16256) | (value & 127)
    else if (cc === 101) this.selectedMSB = value
    else if (cc === 100) this.selectedLSB = value
    else if (cc === 98 || cc === 99) this.selectedMSB = this.selectedLSB = 127
    else if ((cc === 6 || cc === 38) && this.selectedMSB === 0) {
      const v = Math.round(bound(value, 0, 127))
      if (this.selectedLSB === 0) {
        if (cc === 6) this.semitones = v
        else this.cents = v
      } else if (this.selectedLSB === 1) {
        this.fine = cc === 6 ? v * 128 + (this.fine & 127) : (this.fine & 16256) + v
      } else if (this.selectedLSB === 2 && cc === 6) this.coarse = v - 64
      this.updatePitch(range)
    } else if (cc === -3) this.pressure = v
    else if (cc === 1) this.modulation = v
    else if (cc === 7) this.volume = v
    else if (cc === 10) {
      this.panL = bound((127 - value) / 63, 0, 1)
      this.panR = bound(value / 64, 0, 1)
    } else if (cc === 11) this.expression = v
    else if (cc === 64) this.sustained = value >= 64
    else if (cc === 74) this.timbre = v
    else if (cc === 121) {
      this.pitch = this.expression = 1
      this.selectedMSB = this.selectedLSB = 127
      this.bend = this.coarse = this.cents = 0
      this.semitones = undefined
      this.fine = 8192
      this.pressure = this.modulation = 0
      this.timbre = 0.5
      this.sustained = false
      this.aftertouch?.fill(0)
    }
    // Integrate changes in pitch-scaled vibrato as two projections.
    // A note rotates these by its onset angle, so each held voice can
    // chase the same bend trajectory from any arrangement position.
    const delta = this.pitch * (baseCents + 50 * this.modulation) - before
    if (delta && radians) {
      this.vibratoCos += delta * Math.cos(frame * radians)
      this.vibratoSin += delta * Math.sin(frame * radians)
    }
  }
  private updatePitch(range: number) {
    const tuning = this.coarse + (this.fine - 8192) / 8192
    const bend = this.bend * ((this.semitones ?? range) + this.cents * 0.01)
    this.pitch = 2 ** ((tuning + bend) / 12)
  }
}

/** Pre-integrated bend clocks preserve oscillator phase under seeks. Changes
 * are channel-local, including per-note pressure and split MPE voices. */
export class ExpressionLane {
  readonly values: Expression[] = [new Expression()]
  motion = false
  constructor(
    clip: MidiClip,
    channel: number,
    clock: TempoMap,
    bendRange: number,
    baseCents = 0,
    radians = 0,
  ) {
    const events = clip.controllers.filter((e) => e.channel === channel).sort((a, b) => a.tick - b.tick)
    for (const event of events) {
      const previous = this.values[this.values.length - 1]
      const next = Object.assign(new Expression(), previous)
      if (previous.aftertouch && (event.cc >= 128 || event.cc === 121))
        next.aftertouch = previous.aftertouch.slice()
      next.apply(
        clock.tickToFrame(clip.startTick + event.tick),
        event.cc,
        event.value,
        bendRange,
        baseCents,
        radians,
      )
      if (next.vibratoCos || next.vibratoSin) this.motion = true
      this.values.push(next)
    }
  }
  index(frame: number) {
    let a = 0,
      b = this.values.length
    while (b - a > 1) {
      const m = (a + b) >>> 1
      if (this.values[m].frame <= frame) a = m
      else b = m
    }
    return a
  }
  release(frame: number, end: number) {
    let i = this.index(frame)
    if (!this.values[i].sustained) return frame
    while (++i < this.values.length) if (!this.values[i].sustained) return Math.min(end, this.values[i].frame)
    return end
  }
  /** Invert the integrated pitch clock to locate the natural end of an
   * unlooped sample, including bends after the initiating key was lifted. */
  travel(start: number, distance: number) {
    let lo = this.index(start),
      hi = this.values.length
    const initial = this.values[lo]
    if (lo + 1 === hi) return distance / initial.pitch
    const wanted = initial.at(start) + distance
    while (hi > lo + 1) {
      const mid = (lo + hi) >>> 1
      if (this.values[mid].clock <= wanted) lo = mid
      else hi = mid
    }
    const active = this.values[lo]
    return active === initial
      ? distance / initial.pitch
      : active.frame - start + (wanted - active.clock) / active.pitch
  }
}
