import type { Macro, Modulation, Range, Track } from '../model'
import { ADDITION, bound, type BoundLane, envelope, type Envelope, type ModValue } from './math'
import { Align, BLOCK, type LatencyBus, type Rack, type RackHandoff, Scratch, wrap } from './rack'
import type { TempoMap } from './time'
import { playsNote } from './controllers'

class Sum implements ModValue {
  readonly items: ModValue[] = []
  readonly meter: string
  latest = 0
  frame = NaN
  constructor(meter: string) {
    this.meter = meter
  }
  observe(value: number, frame: number) {
    this.latest = value
    this.frame = frame
  }
  value(frame: number) {
    let result = 0
    for (let i = 0; i < this.items.length; i++) result += this.items[i].value(frame)
    return result
  }
}

class Knob implements ModValue {
  private readonly base: number
  private readonly lane?: Envelope
  private readonly amount: number
  constructor(macro: Macro, amount: number, lanes: BoundLane[], map: TempoMap) {
    this.base = macro.value
    this.lane = envelope(lanes, 'macro:' + macro.id, map, macro.value)
    this.amount = amount
  }
  value(frame: number) {
    return bound(this.lane?.at(frame) ?? this.base, 0, 1) * this.amount
  }
}

function shape(m: Modulation, input: number) {
  const v = bound(input, 0, 1)
  return (m.bipolar ? v * 2 - 1 : v) * m.depth
}
function normalized(cc: number, value: number) {
  return bound(cc === -1 ? (value + 8192) / 16383 : value / 127, 0, 1)
}
type Key = { frame: number; target: number; initial: number; divisor: number }

/** A slope segment starts from the previous segment's value, including
 * overlapping note-offs. The analytic decay is seekable at any frame. */
class EventInput implements ModValue {
  readonly config: Modulation
  private readonly events: Key[] = []
  private readonly keys = new Uint8Array(16 * 128)
  private readonly held = new Uint16Array(16 * 128)
  private override?: number
  private current = 0
  constructor(config: Modulation, track: Track, time: TempoMap, rate: number) {
    this.config = config
    const edges: { frame: number; value: number; change: number }[] = []
    const all = config.channel == null
    const controller = config.cc ?? 1
    for (const c of track.clips) {
      if (c.kind !== 'midi' || c.muted) continue
      if (config.source === 'cc') {
        for (const e of c.controllers) {
          if (e.cc !== controller || (!all && e.channel !== config.channel)) continue
          edges.push({
            frame: time.tickToFrame(c.startTick + e.tick),
            value: normalized(controller, e.value),
            change: 0,
          })
        }
      } else {
        for (const n of c.notes) {
          if (!all && (n.channel ?? 0) !== config.channel) continue
          if (n.tick >= c.lengthTicks || !playsNote(n)) continue
          const value = bound(Math.round(n.velocity), 1, 127)
          edges.push({ frame: time.tickToFrame(c.startTick + n.tick), value, change: 1 })
          edges.push({
            frame: time.tickToFrame(c.startTick + Math.min(c.lengthTicks, n.tick + n.duration)),
            value,
            change: -1,
          })
        }
      }
    }
    edges.sort((a, b) => a.frame - b.frame)
    const velocity = new Uint32Array(128)
    let loudest = 0
    for (const edge of edges) {
      let target = edge.value
      if (edge.change) {
        velocity[edge.value] += edge.change
        loudest = Math.max(loudest, edge.value)
        while (loudest > 0 && !velocity[loudest]) loudest--
        target = loudest / 127
      }
      const initial = this.raw(edge.frame)
      const duration = target > initial ? config.attack : config.release
      this.events.push({ frame: edge.frame, initial, target, divisor: bound(duration ?? 0, 0, 10) * rate })
      this.current = this.events.length - 1
    }
    this.current = 0
  }
  private raw(frame: number) {
    const p = this.events
    if (!p.length || frame < p[0].frame) return 0
    let i = this.current
    if (frame < p[i].frame || (i + 1 < p.length && frame >= p[i + 1].frame)) {
      let hi = p.length
      i = 0
      while (hi > i + 1) {
        const m = (i + hi) >>> 1
        if (p[m].frame <= frame) i = m
        else hi = m
      }
      this.current = i
    }
    const e = p[i]
    return e.divisor ? e.target + (e.initial - e.target) * Math.exp((e.frame - frame) / e.divisor) : e.target
  }
  value(frame: number) {
    const level =
      this.config.source === 'notes' && this.override !== undefined
        ? Math.max(this.override, this.raw(frame))
        : (this.override ?? this.raw(frame))
    return shape(this.config, level)
  }
  reset() {
    this.keys.fill(0)
    this.held.fill(0)
    this.override = undefined
  }
  inherit(previous: EventInput) {
    this.keys.set(previous.keys)
    this.held.set(previous.held)
    this.override = previous.override
  }
  control(cc: number, value: number, channel: number) {
    const m = this.config
    if (m.channel != null && channel !== m.channel) return
    if (cc === 120 || cc === 121 || cc === 123) {
      if (m.source === 'notes' && m.channel == null) {
        this.keys.fill(0, channel * 128, (channel + 1) * 128)
        this.held.fill(0, channel * 128, (channel + 1) * 128)
        this.recalculate()
      } else this.reset()
    } else if (m.source === 'cc' && (m.cc ?? 1) === cc) this.override = normalized(cc, value)
  }
  note(pitch: number, velocity: number, channel: number) {
    const m = this.config
    if (m.source !== 'notes' || (m.channel != null && channel !== m.channel)) return
    const index = pitch + channel * 128
    if (velocity > 0) {
      this.held[index] = Math.min(65535, this.held[index] + 1)
      this.keys[index] = velocity
    } else if (this.held[index] && !--this.held[index]) this.keys[index] = 0
    this.recalculate()
  }
  private recalculate() {
    let peak = 0
    for (let i = 0; i < this.keys.length; i++) peak = Math.max(peak, this.keys[i])
    this.override = peak ? peak / 127 : undefined
  }
}

class Follower implements ModValue {
  held = false
  get offset() {
    return this.latency
  }
  readonly input: string
  readonly param: string
  private readonly mod: Modulation
  private readonly attack: number
  private readonly release: number
  private source!: LatencyBus
  private line?: Align
  private aligned?: Scratch
  private memory = 0
  private latency = 0
  private first = 0
  private scale = 1
  private count = 0
  private readonly data = new Float64Array(BLOCK)
  constructor(param: string, mod: Modulation, rate: number) {
    if (param.startsWith('instrument:'))
      throw new Error('Use a note or controller source for instrument modulation.')
    this.input = mod.trackId
    this.param = param
    this.mod = mod
    this.attack = Math.exp(-1 / Math.max(0.001, rate * bound(mod.attack ?? 0.003, 0, 10)))
    this.release = Math.exp(-1 / Math.max(0.001, rate * bound(mod.release ?? 0.08, 0, 10)))
  }
  connect(bus: LatencyBus, rack: Rack) {
    this.source = bus
    this.latency = this.param === 'trimDb' ? rack.input : rack.input + rack.latency
    for (const group of rack.groups) {
      for (const fx of group.branches) {
        const prefix = 'fx:' + fx.dsp.id + ':'
        if (this.param.startsWith(prefix))
          this.latency = group.offset + (this.param === prefix + 'wet' ? fx.dsp.latency : 0)
      }
    }
    if (this.latency > bus.latency) {
      this.line = new Align(this.latency - bus.latency)
      this.aligned = new Scratch()
    }
  }
  reset() {
    this.held = false
    this.memory = 0
    this.count = 0
    this.line?.reset()
  }
  inherit(previous: Follower) {
    this.memory = previous.memory
    this.line?.inherit(previous.line)
  }
  process(frame: number, step: number, n: number, loop?: Range) {
    if (this.held) {
      this.count = 0
      this.line?.run(this.source, this.aligned!, n)
      return
    }
    this.first = wrap(frame - this.latency * step, loop)
    this.scale = 1 / step
    this.count = n
    if (this.line) this.line.run(this.source, this.aligned!, n)
    const bus = this.aligned ?? this.source
    let level = this.memory
    for (let i = 0; i < n; i++) {
      const peak = Math.max(Math.abs(bus.l[i]), Math.abs(bus.r[i]))
      level = peak + (level - peak) * (peak > level ? this.attack : this.release)
      this.data[i] = shape(this.mod, level)
    }
    this.memory = level > 1e-24 ? level : 0
  }
  value(frame: number) {
    return this.count ? this.data[bound(Math.round((frame - this.first) * this.scale), 0, this.count - 1)] : 0
  }
}

export class ModulationMatrix {
  private readonly readings: Sum[] = []
  readonly track: Track
  readonly events: EventInput[] = []
  readonly followers: Follower[] = []
  constructor(track: Track, tracks: Map<string, Track>, time: TempoMap, rate: number, outputRate: number) {
    const lanes: BoundLane[] = track.automation.map((l) => ({ ...l }))
    const bind = (param: string, source: ModValue) => {
      let lane = lanes.find((l) => l.param === param)
      if (!lane) {
        lane = { param, points: [] }
        lanes.push(lane)
      }
      const old = lane[ADDITION]
      if (old instanceof Sum) old.items.push(source)
      else {
        const sum = new Sum('mod:' + track.id + ':' + param)
        this.readings.push(sum)
        sum.items.push(source)
        lane[ADDITION] = sum
      }
    }
    for (const lane of lanes) {
      const m = lane.mod
      if (!m || !m.depth || lane.disabled) continue
      const source = tracks.get(m.trackId)
      if (!source) throw new Error('Missing modulation source')
      if (m.source === 'follower') {
        const follower = new Follower(lane.param, m, outputRate)
        this.followers.push(follower)
        bind(lane.param, follower)
      } else {
        const value = new EventInput(m, source, time, rate)
        this.events.push(value)
        bind(lane.param, value)
      }
    }
    for (const macro of track.macros ?? []) {
      for (const target of macro.targets) {
        if (target.param.startsWith('macro:')) throw new Error('A macro cannot control another macro.')
        bind(target.param, new Knob(macro, target.amount, lanes, time))
      }
    }
    this.track = { ...track, automation: lanes }
  }
  prepare(buses: Map<string, LatencyBus>, original: number) {
    let latency = original
    for (const follower of this.followers) latency = Math.max(latency, buses.get(follower.input)!.latency)
    return latency
  }
  connect(buses: Map<string, LatencyBus>, rack: Rack) {
    for (const follower of this.followers) follower.connect(buses.get(follower.input)!, rack)
  }
  process(frame: number, step: number, size: number, loop?: Range) {
    for (let i = 0; i < this.followers.length; i++) this.followers[i].process(frame, step, size, loop)
  }
  /** Emit only sampled lanes. Observing a control must never rerun an
   * envelope or advance a fader, detector or compensation delay. */
  meters(out: Record<string, [number, number]>) {
    for (let i = 0; i < this.readings.length; i++) {
      const lane = this.readings[i]
      if (Number.isFinite(lane.frame) && Number.isFinite(lane.latest)) {
        out[lane.meter] = [lane.latest, lane.frame]
      }
      lane.frame = NaN
    }
  }
  reset() {
    for (const lane of this.readings) lane.frame = NaN
    for (let i = 0; i < this.events.length; i++) this.events[i].reset()
    for (let i = 0; i < this.followers.length; i++) this.followers[i].reset()
  }
  inherit(prior: ModulationMatrix, handoff?: RackHandoff) {
    for (const e of this.events) {
      const other = prior.events.find(
        (p) =>
          p.config.source === e.config.source &&
          p.config.trackId === e.config.trackId &&
          p.config.channel === e.config.channel &&
          p.config.cc === e.config.cc,
      )
      if (other) e.inherit(other)
    }
    for (const f of this.followers) {
      const other = prior.followers.find((p) => p.input === f.input && p.param === f.param)
      if (other && handoff) handoff.add(other, f)
      else if (other) f.inherit(other)
    }
  }
}
