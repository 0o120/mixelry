import type { Effect, Lane, Range, Song } from '../model'
import { effectSpecs, prepareEffect, type Processor, type Stereo } from './effects'
import { bound, envelope, type Envelope } from './math'
import type { TempoMap } from './time'
import type { SourceMap } from './pages'

export const BLOCK = 1024
export type LatencyBus = Stereo & { latency: number }
export class Scratch implements Stereo {
  readonly l = new Float64Array(BLOCK)
  readonly r = new Float64Array(BLOCK)
}

export function wrap(frame: number, range?: Range) {
  if (!range || frame < range.end - 1e-8) return frame
  return range.start + (Math.max(0, frame - range.end) % (range.end - range.start))
}

/** Stereo integer delay for path alignment. It is deliberately independent
 * of the audible echo effect. All times are host output samples. */
export class Align {
  readonly l: Float64Array
  readonly r: Float64Array
  private index = 0
  constructor(size: number) {
    if (!Number.isSafeInteger(size) || size < 1 || size > 3840000)
      throw new RangeError('Invalid alignment delay')
    this.l = new Float64Array(size)
    this.r = new Float64Array(size)
  }
  reset() {
    this.index = 0
    this.l.fill(0)
    this.r.fill(0)
  }
  inherit(old?: Align) {
    if (!old || old.l.length !== this.l.length) return
    this.index = old.index
    this.l.set(old.l)
    this.r.set(old.r)
  }
  run(input: Stereo, out: Stereo, count: number) {
    const a = this.l,
      b = this.r,
      x = input.l,
      y = input.r,
      l = out.l,
      r = out.r
    let pos = this.index
    for (let i = 0; i < count; i++) {
      const left = a[pos],
        right = b[pos]
      a[pos] = x[i]
      b[pos] = y[i]
      l[i] = left
      r[i] = right
      if (++pos === a.length) pos = 0
    }
    this.index = pos
  }
}

class Branch {
  monitoredBypass = false
  offset = 0
  held = false
  readonly dsp: Processor
  readonly side?: LatencyBus
  readonly wet?: Envelope
  readonly dry?: Scratch
  readonly dryDelay?: Align
  sideDelay?: Align
  sideBuffer?: Scratch
  padding?: Align
  work?: Scratch
  constructor(dsp: Processor, side: LatencyBus | undefined, wet: Envelope | undefined) {
    this.dsp = dsp
    this.side = side
    this.wet = wet
    if (wet) {
      this.dry = new Scratch()
      if (dsp.latency) this.dryDelay = new Align(dsp.latency)
    }
  }
  prepare(input: number, output: number, parallel: boolean) {
    this.offset = input
    if (this.side && this.side.latency < input) {
      this.sideDelay = new Align(input - this.side.latency)
      this.sideBuffer = new Scratch()
    }
    if (parallel) {
      this.work = new Scratch()
      const pad = output - input - this.dsp.latency
      if (pad) this.padding = new Align(pad)
    }
  }
  reset() {
    this.held = false
    this.dsp.reset()
    this.dryDelay?.reset()
    this.sideDelay?.reset()
    this.padding?.reset()
  }
  inherit(prior: Branch) {
    this.dsp.inherit?.(prior.dsp)
    this.dryDelay?.inherit(prior.dryDelay)
    this.sideDelay?.inherit(prior.sideDelay)
    this.padding?.inherit(prior.padding)
  }
  process(bus: Stereo, n: number, frame: number, step: number, outputFrame: number) {
    const target = this.work ?? bus
    if (this.held) {
      // Warm an incoming side path, but do not advance retained detector
      // or effect memories through an upstream processor's empty delay.
      if (this.sideDelay) this.sideDelay.run(this.side!, this.sideBuffer!, n)
      target.l.fill(0, 0, n)
      target.r.fill(0, 0, n)
      return
    }
    if (this.work) {
      for (let i = 0; i < n; i++) {
        target.l[i] = bus.l[i]
        target.r[i] = bus.r[i]
      }
    }
    if (this.sideDelay) this.sideDelay.run(this.side!, this.sideBuffer!, n)
    if (this.dry) {
      if (this.dryDelay) this.dryDelay.run(bus, this.dry, n)
      else {
        for (let i = 0; i < n; i++) {
          this.dry.l[i] = bus.l[i]
          this.dry.r[i] = bus.r[i]
        }
      }
    }
    this.dsp.process(target, this.sideBuffer ?? this.side, n, frame, step, outputFrame)
    if (this.wet && this.dry) {
      for (let i = 0; i < n; i++) {
        const wet = bound(this.wet.at(outputFrame + step * i), 0, 1)
        target.l[i] = this.dry.l[i] * (1 - wet) + target.l[i] * wet
        target.r[i] = this.dry.r[i] * (1 - wet) + target.r[i] * wet
      }
    }
    this.padding?.run(target, target, n)
  }
}

interface Stage {
  readonly offset: number
  held: boolean
  inherit(source: this): void
}
type Handoff = { previous: Stage; next: Stage }

/** The exact signal time at an insert is the source head minus its input
 * offset. If latency moves, save each old insert when that signal reaches
 * the original source head and resume the corresponding new insert when
 * its own input reaches the same point. Only graph changes use this path. */
export class RackHandoff {
  private readonly transfers: Handoff[] = []
  private readonly held: Stage[] = []
  private oldIndex = 0
  private newIndex = 0
  private oldClock = 0
  private newClock = 0
  add<T extends Stage>(previous: T, next: T) {
    if (previous.offset) this.transfers.push({ previous, next })
    else next.inherit(previous)
    if (next.offset) {
      next.held = true
      this.held.push(next)
    }
  }
  prepare(oldLatency: number, newLatency: number) {
    this.transfers.sort((a, b) => a.previous.offset - b.previous.offset)
    this.held.sort((a, b) => a.offset - b.offset)
    return Math.max(this.transfers.at(-1)?.previous.offset ?? 0, oldLatency - newLatency)
  }
  get done() {
    return this.oldIndex === this.transfers.length && this.newIndex === this.held.length
  }
  oldSpan(n: number) {
    const next = this.transfers[this.oldIndex]
    return next ? Math.min(n, next.previous.offset - this.oldClock) : n
  }
  advanceOld(n: number) {
    this.oldClock += n
    while (this.oldIndex < this.transfers.length) {
      const record = this.transfers[this.oldIndex]
      if (record.previous.offset > this.oldClock) break
      record.next.inherit(record.previous)
      this.oldIndex++
    }
  }
  newSpan(n: number) {
    const next = this.held[this.newIndex]
    return next ? Math.min(n, next.offset - this.newClock) : n
  }
  advanceNew(n: number) {
    this.newClock += n
    while (this.newIndex < this.held.length && this.held[this.newIndex].offset <= this.newClock) {
      this.held[this.newIndex++].held = false
    }
  }
}

type Group = { branches: Branch[]; offset: number; latency: number; monitor: boolean }

/** Consecutive effects sharing a parallel key consume identical input and
 * are averaged after latency alignment. Other effects execute serially. */
export class Rack {
  readonly groups: Group[] = []
  readonly latency: number
  readonly input: number
  readonly members = new Map<string, Branch>()
  constructor(
    effects: Effect[],
    lanes: Lane[],
    buses: Map<string, LatencyBus>,
    rate: number,
    tempo: TempoMap,
    input: number,
    sources: SourceMap,
    chords?: Song['chords'],
  ) {
    let prefix = 0
    for (let i = 0; i < effects.length;) {
      const parallel = effects[i].parallel
      const branches: Branch[] = []
      let latency = 0
      do {
        const fx = effects[i++]
        const wet = envelope(lanes, 'fx:' + fx.id + ':wet', tempo, fx.wet ?? effectSpecs[fx.type]?.wet ?? 1)
        const dsp = prepareEffect(wet ? { ...fx, wet: 1 } : fx, rate, lanes, tempo, sources, chords)
        if (dsp) {
          const side = fx.sidechain ? buses.get(fx.sidechain) : undefined
          if (side) input = Math.max(input, side.latency - prefix)
          const branch = new Branch(dsp, side, wet)
          branch.monitoredBypass = !!(fx.wet === 0 && wet?.monitorOnly)
          branches.push(branch)
          this.members.set(fx.id, branch)
          latency = Math.max(latency, dsp.latency)
        }
      } while (parallel && i < effects.length && effects[i].parallel === parallel)
      if (!branches.length) continue
      this.groups.push({
        branches,
        latency,
        offset: prefix,
        monitor: branches.some((b) => b.monitoredBypass),
      })
      prefix += latency
    }
    this.input = input
    this.latency = prefix
    for (const group of this.groups) {
      group.offset += input
      for (const fx of group.branches)
        fx.prepare(group.offset, group.offset + group.latency, group.branches.length > 1)
    }
  }
  reset() {
    for (let i = 0; i < this.groups.length; i++) {
      const members = this.groups[i].branches
      for (let j = 0; j < members.length; j++) members[j].reset()
    }
  }
  moved(prior: Rack) {
    if (this.input !== prior.input || this.latency !== prior.latency) return true
    for (const [id, branch] of this.members) {
      const old = prior.members.get(id)
      if (old && (branch.offset !== old.offset || branch.dsp.latency !== old.dsp.latency)) return true
      if (!old && branch.dsp.latency) return true
    }
    return false
  }
  inherit(prior: Rack, handoff?: RackHandoff) {
    for (const [id, branch] of this.members) {
      const other = prior.members.get(id)
      if (!other || other.dsp.type !== branch.dsp.type) continue
      if (handoff) handoff.add(other, branch)
      else branch.inherit(other)
    }
  }
  process(bus: Stereo, n: number, frame: number, step: number, loop?: Range) {
    const groups = this.groups
    for (let i = 0; i < groups.length; i++) {
      const group = groups[i],
        list = group.branches
      const input = wrap(frame - group.offset * step, loop)
      for (let j = 0; j < list.length; j++) {
        const branch = list[j]
        const t =
          branch.wet || branch.dsp.vocal
            ? wrap(frame - (group.offset + branch.dsp.latency) * step, loop)
            : input
        branch.process(bus, n, input, step, t)
      }
      if (list.length > 1 && group.monitor) {
        // A previously bypassed parallel branch must contribute neither
        // sound nor divisor before the first wet write, or after release.
        const out = wrap(frame - (group.offset + group.latency) * step, loop)
        for (let k = 0; k < n; k++) {
          let a = 0,
            b = 0,
            sum = 0
          for (let j = 0; j < list.length; j++) {
            const branch = list[j]
            const weight = branch.monitoredBypass ? branch.wet!.participation(out + k * step) : 1
            a += branch.work!.l[k] * weight
            b += branch.work!.r[k] * weight
            sum += weight
          }
          bus.l[k] = sum ? a / sum : list[0].work!.l[k]
          bus.r[k] = sum ? b / sum : list[0].work!.r[k]
        }
      } else if (list.length > 1) {
        for (let k = 0; k < n; k++) {
          let a = 0,
            b = 0
          for (let j = 0; j < list.length; j++) {
            a += list[j].work!.l[k]
            b += list[j].work!.r[k]
          }
          bus.l[k] = a / list.length
          bus.r[k] = b / list.length
        }
      }
    }
  }
}
