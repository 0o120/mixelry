import { PPQ, type MidiInput, type Song } from '../model'
import { arpIndex, midiOrder, velocityFor } from './midi-route'
import type { TempoMap } from './time'

export const LIVE_MIDI_CAPACITY = 4096
const NOTE = 0,
  CONTROL = 1,
  ARP_STEP = 2,
  ARP_OFF = 3
const NOTES = 128 * 16

type Job = {
  time: number
  order: number
  target: number
  type: number
  a: number
  b: number
  channel: number
  generation: number
}
type Sink = (id: string, key: number, value: number, channel: number) => void

/** A retrigger can arrive before its previous key-up. Pair each release
 * with the repeat count of the corresponding press, including zero-level
 * repeats skipped by velocity decay. All storage is reserved at prepare. */
class EchoKeys {
  readonly epoch = new Uint32Array(16).fill(1)
  private readonly head = new Uint16Array(NOTES)
  private readonly tail = new Uint16Array(NOTES)
  private readonly next = new Uint16Array(LIVE_MIDI_CAPACITY + 1)
  private readonly count = new Uint8Array(LIVE_MIDI_CAPACITY + 1)
  private free = 0
  private fresh = 1
  push(key: number, count: number) {
    const id = this.free || this.fresh
    if (id > LIVE_MIDI_CAPACITY) return false
    if (this.free) this.free = this.next[id]
    else this.fresh++
    this.count[id] = count
    this.next[id] = 0
    if (this.tail[key]) this.next[this.tail[key]] = id
    else this.head[key] = id
    this.tail[key] = id
    return true
  }
  pop(key: number) {
    const id = this.head[key]
    if (!id) return 0
    this.head[key] = this.next[id]
    if (!this.head[key]) this.tail[key] = 0
    this.next[id] = this.free
    this.free = id
    return this.count[id]
  }
  release(channel: number) {
    this.epoch[channel] = (this.epoch[channel] + 1) >>> 0 || 1
    for (let key = channel; key < NOTES; key += 16) while (this.head[key]) this.pop(key)
  }
  reset() {
    this.epoch.fill(1)
    this.head.fill(0)
    this.tail.fill(0)
    this.free = 0
    this.fresh = 1
  }
  inherit(other: EchoKeys) {
    this.epoch.set(other.epoch)
    this.head.set(other.head)
    this.tail.set(other.tail)
    this.next.set(other.next)
    this.count.set(other.count)
    this.free = other.free
    this.fresh = other.fresh
  }
}

class Link {
  readonly id: string
  readonly input?: MidiInput
  readonly targets: number[] = []
  readonly keys?: Uint8Array
  readonly presses?: Uint16Array
  readonly echoes?: EchoKeys
  readonly offsets?: number[]
  generation = 1
  held = 0
  index = 0
  sounding = -1
  constructor(id: string, input?: MidiInput) {
    this.id = id
    this.input = input
    const g = input?.generator
    if (g?.mode === 'chord') this.offsets = [...new Set(g.intervals ?? [4, 7])].filter((n) => n)
    else if (g?.mode === 'echo') this.echoes = new EchoKeys()
    else if (g) {
      this.keys = new Uint8Array(NOTES)
      this.presses = new Uint16Array(NOTES)
    }
  }
  reset() {
    this.generation++
    this.keys?.fill(0)
    this.presses?.fill(0)
    this.echoes?.reset()
    this.held = this.index = 0
    this.sounding = -1
  }
  release(channel: number) {
    this.echoes?.release(channel)
    if (!this.keys || !this.presses) return
    for (let i = channel; i < NOTES; i += 16) {
      if (!this.keys[i]) continue
      this.keys[i] = this.presses[i] = 0
      this.held--
    }
    if (this.sounding >= 0 && (this.sounding & 15) === channel) this.sounding = -1
    if (!this.held) this.generation++
  }
  inherit(other: Link) {
    this.generation = other.generation
    this.held = other.held
    this.index = other.index
    this.sounding = other.sounding
    if (other.keys) this.keys?.set(other.keys)
    if (other.presses) this.presses?.set(other.presses)
    if (other.echoes) this.echoes?.inherit(other.echoes)
  }
}

function earlier(a: Job, b: Job) {
  return a.time < b.time || (a.time === b.time && a.order < b.order)
}

/** A fixed-capacity, stable min-heap of live events. The engine splits its
 * render span at the next event. Stop, panic and overflow release held
 * voices. Programmed MIDI clips are expanded separately, before playback. */
export class LiveMidi {
  readonly signature: string
  private readonly links: Link[]
  private readonly index = new Map<string, number>()
  private readonly noteSink: Sink
  private readonly controlSink: Sink
  private readonly panic: () => void
  private readonly tempo: TempoMap
  private readonly jobs: Job[] = Array.from({ length: LIVE_MIDI_CAPACITY }, () => ({
    time: 0,
    order: 0,
    target: 0,
    type: 0,
    a: 0,
    b: 0,
    channel: 0,
    generation: 0,
  }))
  private counter = 0
  private size = 0
  private clock = 0
  private overloaded = false
  faults = 0
  constructor(song: Song, tempo: TempoMap, note: Sink, control: Sink, panic: () => void) {
    this.noteSink = note
    this.controlSink = control
    this.panic = panic
    this.tempo = tempo
    const { order } = midiOrder(song)
    this.links = order.map((t, i) => {
      this.index.set(t.id, i)
      return new Link(t.id, t.midiInput)
    })
    this.signature = JSON.stringify(order.map((track) => [track.id, track.midiInput]))
    for (let i = 0; i < this.links.length; i++) {
      const input = this.links[i].input
      if (input) this.links[this.index.get(input.trackId)!].targets.push(i)
    }
  }
  reset() {
    this.size = this.clock = this.counter = 0
    this.overloaded = false
    for (let i = 0; i < this.links.length; i++) this.links[i].reset()
  }
  inherit(other: LiveMidi) {
    if (this.signature !== other.signature) return
    this.size = other.size
    this.clock = other.clock
    this.counter = other.counter
    for (let i = 0; i < this.links.length; i++) this.links[i].inherit(other.links[i])
    for (let i = 0; i < this.size; i++) Object.assign(this.jobs[i], other.jobs[i])
  }
  get pending() {
    return this.size > 0
  }
  private add(
    time: number,
    target: number,
    type: number,
    a: number,
    b: number,
    channel: number,
    generation = 0,
  ) {
    if (this.size >= this.jobs.length) {
      this.overloaded = true
      return
    }
    let i = this.size++
    const slot = this.jobs[i]
    slot.time = time
    slot.order = this.counter++
    slot.target = target
    slot.type = type
    slot.a = a
    slot.b = b
    slot.channel = channel
    slot.generation = generation
    while (i) {
      const parent = (i - 1) >>> 1
      if (!earlier(slot, this.jobs[parent])) break
      this.jobs[i] = this.jobs[parent]
      i = parent
    }
    this.jobs[i] = slot
  }
  private pop() {
    const current = this.jobs[0],
      last = this.jobs[--this.size]
    let i = 0
    while (i * 2 + 1 < this.size) {
      let child = i * 2 + 1
      if (child + 1 < this.size && earlier(this.jobs[child + 1], this.jobs[child])) child++
      if (!earlier(this.jobs[child], last)) break
      this.jobs[i] = this.jobs[child]
      i = child
    }
    this.jobs[i] = last
    this.jobs[this.size] = current
    return current
  }
  note(id: string, pitch: number, velocity: number, channel: number) {
    const target = this.index.get(id)
    if (target !== undefined) this.add(this.clock, target, NOTE, pitch, velocity, channel)
  }
  control(id: string, cc: number, value: number, channel: number) {
    const target = this.index.get(id)
    if (target !== undefined) this.add(this.clock, target, CONTROL, cc, value, channel)
  }
  private route(time: number, target: number, pitch: number, velocity: number, channel: number) {
    const link = this.links[target],
      input = link.input!
    if (input.channel != null && input.channel !== channel) return
    pitch += input.transpose
    if (pitch < 0 || pitch > 127 || input.velocity <= 0) return
    velocity = velocityFor(velocity, input.velocity)
    const g = input.generator
    const key = pitch * 16 + channel
    if (!g || g.mode === 'chord' || g.mode === 'echo') {
      this.add(time, target, NOTE, pitch, velocity, channel)
      if (link.offsets) {
        for (let i = 0; i < link.offsets.length; i++) {
          const transposed = pitch + link.offsets[i]
          if (transposed >= 0 && transposed <= 127)
            this.add(time, target, NOTE, transposed, velocity, channel)
        }
      }
      if (g?.mode === 'echo') {
        const echoes = link.echoes!
        const count = velocity > 0 ? (g.repeats ?? 3) : echoes.pop(key)
        let made = 0
        for (let j = 1; j <= count; j++) {
          const level = velocity ? Math.round(velocity * (g.decay ?? 0.65) ** j) : 0
          if (velocity && !level) break
          made++
          this.add(
            time + j * (g.stepTicks ?? PPQ / 4),
            target,
            NOTE,
            pitch,
            level,
            channel,
            echoes.epoch[channel],
          )
        }
        if (velocity && !echoes.push(key, made)) this.overloaded = true
      }
      return
    }
    const keys = link.keys!
    if (velocity) {
      if (link.presses![key] >= LIVE_MIDI_CAPACITY) {
        this.overloaded = true
        return
      }
      link.presses![key]++
      if (!keys[key] && ++link.held === 1) {
        link.generation++
        link.index = 0
        this.add(time, target, ARP_STEP, 0, 0, channel, link.generation)
      }
      keys[key] = velocity
    } else if (keys[key] && --link.presses![key] === 0) {
      keys[key] = 0
      if (--link.held === 0) {
        link.generation++
        if (link.sounding >= 0) this.add(time, target, NOTE, link.sounding >>> 4, 0, link.sounding & 15)
        link.sounding = -1
      }
    }
  }
  private dispatch(
    time: number,
    target: number,
    type: number,
    a: number,
    b: number,
    channel: number,
    generation: number,
  ) {
    const link = this.links[target]
    if (type === NOTE) {
      if (generation && generation !== (link.echoes?.epoch[channel] ?? link.generation)) return
      this.noteSink(link.id, a, b, channel)
      for (let i = 0; i < link.targets.length; i++) this.route(time, link.targets[i], a, b, channel)
    } else if (type === CONTROL) {
      this.controlSink(link.id, a, b, channel)
      if (a === 120 || a === 123) link.release(channel)
      for (let i = 0; i < link.targets.length; i++) {
        const next = link.targets[i],
          input = this.links[next].input!
        if (input.channel != null && input.channel !== channel) continue
        const mode = input.generator?.mode
        if (a === 64 && (mode === 'up' || mode === 'down' || mode === 'bounce')) continue
        const cc = a >= 128 ? a + input.transpose : a
        if (a >= 128 && (cc < 128 || cc > 255)) continue
        this.add(time, next, CONTROL, cc, b, channel)
      }
    } else if (generation === link.generation && link.held) {
      if (type === ARP_OFF) {
        if (link.sounding >= 0) this.add(time, target, NOTE, link.sounding >>> 4, 0, link.sounding & 15)
        link.sounding = -1
        return
      }
      const g = link.input!.generator!,
        keys = link.keys!
      const step = g.stepTicks ?? PPQ / 4
      const rank = arpIndex(link.index++, link.held * (g.octaves ?? 1), g.mode)
      let slot = rank % link.held
      for (let i = 0; i < NOTES; i++) {
        if (!keys[i] || slot-- > 0) continue
        const pitch = (i >>> 4) + Math.floor(rank / link.held) * 12
        if (pitch <= 127) {
          link.sounding = pitch * 16 + (i & 15)
          this.add(time, target, NOTE, pitch, keys[i], i & 15)
          this.add(time + (g.gate ?? 0.8) * step, target, ARP_OFF, 0, 0, 0, generation)
        }
        break
      }
      this.add(time + step, target, ARP_STEP, 0, 0, 0, generation)
    }
  }
  /** Return at most 'size' frames before the next exact tick boundary. */
  span(frame: number, step: number, size: number) {
    let handled = 0
    while (this.overloaded || (this.size && this.jobs[0].time <= this.clock + 1e-8)) {
      if (this.overloaded || handled++ >= LIVE_MIDI_CAPACITY) {
        this.faults++
        this.reset()
        this.panic()
        return size
      }
      const e = this.pop()
      this.dispatch(e.time, e.target, e.type, e.a, e.b, e.channel, e.generation)
    }
    if (!this.size) {
      this.clock = 0
      return size
    }
    const tick = this.tempo.frameToTick(frame)
    const distance = this.tempo.exactFrame(tick + this.jobs[0].time - this.clock) - frame
    const count = Math.min(size, Math.max(1, Math.ceil(distance / step - 1e-8)))
    this.clock += this.tempo.frameToTick(frame + count * step) - tick
    return count
  }
}
