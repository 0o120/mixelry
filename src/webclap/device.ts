import type { ModulePlan } from './bundle'
import { Memory, eventStride, eventLimit, requireClap } from './memory'

export type Descriptor = {
  id: string
  name: string
  version: string
  vendor: string
  description: string
  features: string[]
}
export type Parameter = {
  id: number
  name: string
  group: string
  min: number
  max: number
  value: number
  initial: number
  readonly: boolean
  stepped: boolean
  automatable: boolean
  choices?: string[]
  formatted?: string
}
export type Controls = Record<number, number>
export type DeviceInfo = {
  plugin: Descriptor
  params: Parameter[]
  input: number
  output: number
  notes: 'clap' | 'midi' | undefined
  state: boolean
  latency: number
  tail?: number
}
export type NoteEvent = {
  frame: number
  on: boolean
  pitch: number
  channel: number
  velocity: number
  note: number
}
export type ParamEvent = { frame: number; param: number; value: number }
export type Event = NoteEvent | ParamEvent | { frame: number; midi: number[] }
export type Clock = { beats: number; tempo: number; step: number; seconds: number }
const maxParams = 256,
  maxPlugins = 128
export const blockSize = 512

/** All plug-in calls, including enumeration and destruction, are confined
 * to one cancellable worker. The UI receives plain bounded records. */
export class Library {
  readonly m: Memory
  readonly catalog: Descriptor[] = []
  private readonly factory: number
  private readonly ids: number[] = []
  private closed = false
  constructor(plan: ModulePlan) {
    const m = (this.m = new Memory(plan))
    requireClap(m.call(m.entry + 12, m.str('/mixelry/selected.wclap')), 'WebCLAP initialization failed.')
    const f = (this.factory = m.call(m.entry + 20, m.str('clap.plugin-factory')))
    requireClap(f > 0, 'No CLAP plug-in factory in this module.')
    const count = m.call(f, f)
    requireClap(count > 0 && count <= maxPlugins, 'Expected between 1 and 128 plug-ins.')
    for (let i = 0; i < count; i++) {
      const p = m.call(f + 4, f, i)
      requireClap(
        p > 0 && (m.u32(p) === 1 || (m.legacy && m.unversioned(p))),
        'Unsupported plug-in descriptor.',
      )
      const raw = m.u32(p + 12)
      const id = m.text(raw),
        name = m.text(m.u32(p + 16))
      requireClap(
        id && name && !this.catalog.some((v) => v.id === id),
        'Invalid or repeated plug-in identifier.',
      )
      const a = m.u32(p + 44),
        features: string[] = []
      for (let j = 0; a && j < 32; j++) {
        const s = m.u32(a + j * 4)
        if (!s) break
        features.push(m.text(s, 128))
      }
      this.catalog.push({
        id,
        name,
        vendor: m.text(m.u32(p + 20)),
        version: m.text(m.u32(p + 36)),
        description: m.text(m.u32(p + 40), 2048),
        features,
      })
      this.ids.push(raw)
    }
  }
  open(id: string) {
    const i = this.catalog.findIndex((p) => p.id === id)
    requireClap(!this.closed && i >= 0, 'Choose a plug-in from this bundle.')
    const m = this.m
    const p = m.call(this.factory + 8, this.factory, m.host, this.ids[i])
    requireClap(p > 0, 'The module could not create this plug-in.')
    requireClap(m.call(p + 8, p), 'Plug-in initialization failed.')
    return new Device(m, p, this.catalog[i])
  }
  close() {
    if (!this.closed) this.m.call(this.m.entry + 16)
    this.closed = true
  }
}

export class Device {
  readonly input: number
  readonly output: number
  readonly notes: DeviceInfo['notes']
  private readonly params: number
  private readonly state: number
  private readonly latency: number
  private readonly tail: number
  private readonly processPtr: number
  private readonly io: number
  private readonly planes: number
  private readonly clock: number
  private readonly controls: Parameter[] = []
  private readonly addresses = new Map<number, number>()
  private active = false
  private running = false
  private closed = false
  private rate = 0
  private nextFrame = 0
  constructor(
    private m: Memory,
    private p: number,
    readonly desc: Descriptor,
  ) {
    const extension = (s: string) => m.call(p + 40, p, m.str(s))
    const ports = extension('clap.audio-ports')
    requireClap(ports > 0, 'This device has no audio ports. Choose an audio effect or instrument.')
    const port = (input: number) => {
      const count = m.call(ports, p, input)
      if (!count && input) return 0
      requireClap(count > 0, 'This device produces no audio. Choose an effect or sound generator.')
      requireClap(count === 1, 'This device needs extra buses. Choose a single input and output pair.')
      requireClap(m.call(ports + 4, p, 0, input, m.scratch), 'Cannot read the main audio port.')
      const channels = m.u32(m.scratch + 264)
      requireClap(channels === 1 || channels === 2, 'Only mono and stereo plug-ins are supported.')
      return channels
    }
    this.input = port(1)
    this.output = port(0)
    const notes = extension('clap.note-ports')
    if (notes > 0 && m.call(notes, p, 1) > 0 && m.call(notes + 4, p, 0, 1, m.scratch)) {
      const supported = m.u32(m.scratch + 4),
        preferred = m.u32(m.scratch + 8)
      this.notes =
        preferred === 2 && supported & 2
          ? 'midi'
          : supported & 1
            ? 'clap'
            : supported & 2
              ? 'midi'
              : undefined
    }
    requireClap(this.input || this.notes, 'This instrument needs an unsupported note input.')
    this.params = extension('clap.params')
    this.latency = extension('clap.latency')
    this.tail = extension('clap.tail')
    this.state = extension('clap.state')
    this.processPtr = m.reserve(40)
    this.io = m.reserve(64)
    this.planes = m.reserve(blockSize * 4 * 4)
    this.clock = m.reserve(104)
    this.enumerateControls()
  }
  private enumerateControls() {
    if (!this.params) return
    const { m, params, p } = this
    const n = m.call(params, p)
    requireClap(n >= 0 && n <= maxParams, 'This device needs more than 256 controls.')
    const t = m.scratch
    for (let i = 0; i < n; i++) {
      m.bytes(t, 1320).fill(0)
      requireClap(m.call(params + 4, p, i, t), 'Cannot read the parameter list.')
      const id = m.u32(t),
        flags = m.u32(t + 4),
        cookie = m.u32(t + 8)
      requireClap(id !== 0xffffffff && !this.addresses.has(id), 'Invalid parameter ID.')
      this.addresses.set(id, cookie)
      if (flags & 4) continue
      const min = m.dbl(t + 1296),
        max = m.dbl(t + 1304),
        initial = m.dbl(t + 1312)
      requireClap(
        Number.isFinite(min) &&
          Number.isFinite(max) &&
          Number.isFinite(initial) &&
          min <= initial &&
          initial <= max &&
          Math.abs(min) <= 1e12 &&
          Math.abs(max) <= 1e12,
        'Invalid parameter limits.',
      )
      const info: Parameter = {
        id,
        min,
        max,
        initial,
        value: initial,
        name: m.text(t + 12) || 'Parameter ' + (i + 1),
        group: m.text(t + 268, 1024),
        readonly: !!(flags & 8) || min === max,
        stepped: !!(flags & 1),
        automatable: !!(flags & 32),
      }
      if (
        info.stepped &&
        Number.isInteger(min) &&
        Number.isInteger(max) &&
        max - min <= 31 &&
        (flags & (1 << 16) || max - min === 1)
      ) {
        const choices: string[] = []
        for (let v = min; v <= max; v++) choices.push(this.format(id, v) || String(v))
        info.choices = choices
      }
      this.controls.push(info)
    }
  }
  format(id: number, value: number) {
    const { m, p, params } = this
    const out = m.scratch + 1408
    m.bytes(out, 256).fill(0)
    if (!params || !m.u32(params + 12) || !m.call(params + 12, p, id, value, out, 256)) return ''
    return m.text(out)
  }
  get(id: number) {
    const { m, p, params } = this
    if (!params || !m.call(params + 8, p, id, m.scratch)) return
    const v = m.dbl(m.scratch)
    return Number.isFinite(v) ? v : undefined
  }
  private main() {
    const { m, p } = this
    m.audio = false
    if (m.takeCallback()) m.call(p + 44, p)
  }
  adjust(values: Controls) {
    const { m, p, params } = this
    m.count = 0
    for (const info of this.controls) {
      if (info.readonly || !Object.hasOwn(values, info.id)) continue
      const value = values[info.id]
      requireClap(
        Number.isFinite(value) && value >= info.min && value <= info.max,
        'Invalid value for ' + info.name + '.',
      )
      this.event({ frame: 0, param: info.id, value: info.stepped ? Math.trunc(value) : value }, 0)
    }
    if (m.count) {
      m.audio = this.active
      m.call(params + 20, p, m.inputs, m.outputs)
      m.count = 0
    }
    this.main()
  }
  configure(rate: number, values: Controls = {}, restore?: Uint8Array) {
    const { m, p } = this
    requireClap(
      !this.active && !this.closed && Number.isInteger(rate) && rate >= 8000 && rate <= 192000,
      'Choose a supported plug-in rate.',
    )
    if (restore) this.restore(restore)
    this.adjust(values)
    this.rate = rate
    requireClap(m.call(p + 16, p, rate, 1, blockSize), 'The plug-in declined this sample rate or block size.')
    this.active = true
    this.main()
    const latency = this.latency ? m.call(this.latency, p) >>> 0 : 0
    requireClap(latency <= rate * 2, 'Plug-in latency exceeds the two-second compensation limit.')
    const tail = this.tail ? m.call(this.tail, p) >>> 0 : undefined
    m.settle()
    const params = this.controls.map((info) => {
      const actual = this.get(info.id)
      const value = actual == null || actual < info.min || actual > info.max ? info.initial : actual
      return { ...info, value, formatted: this.format(info.id, value) }
    })
    return {
      plugin: this.desc,
      params,
      input: this.input,
      output: this.output,
      notes: this.notes,
      state: !!this.state,
      latency,
      tail,
    } satisfies DeviceInfo
  }
  save() {
    const { m, p, state } = this
    requireClap(state && !this.running, 'State export is unavailable.')
    m.beginState()
    requireClap(m.call(state, p, m.stream), 'Could not save the plug-in settings.')
    const data = m.endState()
    requireClap(data?.length, 'The plug-in saved an empty state.')
    return data
  }
  private restore(data: Uint8Array) {
    const { m, p, state } = this
    requireClap(
      state && data.length <= 1024 * 1024 && data.length > 0,
      'Invalid or incompatible plug-in state.',
    )
    m.beginState(data)
    requireClap(m.call(state + 4, p, m.stream), 'This device declined the saved settings.')
    m.endState()
    this.main()
  }
  start() {
    const { m, p } = this
    requireClap(this.active && !this.running, 'Initialize the plug-in before processing.')
    this.nextFrame = 0
    m.audio = true
    m.call(p + 32, p)
    requireClap(m.call(p + 24, p), 'The plug-in could not start processing.')
    this.running = true
  }
  private event(e: Event, time: number) {
    const { m } = this
    requireClap(m.count < eventLimit, 'Too many notes or parameter events in one block.')
    const at = m.events + m.count * eventStride
    if ('param' in e) {
      requireClap(this.addresses.has(e.param) && Number.isFinite(e.value), 'Unknown parameter event.')
      m.put(
        at,
        48,
        time,
        5 << 16,
        0,
        e.param,
        this.addresses.get(e.param)!,
        0xffffffff,
        0xffffffff,
        0xffffffff,
        0,
      )
      m.setDouble(at + 40, e.value)
    } else if ('midi' in e) {
      if (this.notes !== 'midi') return
      const [a, b = 0, c = 0] = e.midi
      m.put(at, 24, time, 10 << 16, 0, (a << 16) | (b << 24), c)
    } else if (this.notes === 'clap') {
      m.put(at, 40, time, (e.on ? 0 : 1) << 16, 0, e.note, e.channel << 16, e.pitch, 0)
      m.setDouble(at + 32, e.velocity)
    } else if (this.notes === 'midi') {
      const status = (e.on ? 144 : 128) + e.channel
      m.put(
        at,
        24,
        time,
        10 << 16,
        0,
        (status << 16) | (e.pitch << 24),
        e.on ? Math.max(1, Math.round(e.velocity * 127)) : Math.round(e.velocity * 127),
      )
    } else return
    m.count++
  }
  /** Deliver a bounded block, including sample-offset MIDI and parameter
   * events. Guest-provided pointers are never used for the returned PCM. */
  process(
    n: number,
    source: readonly Float32Array[],
    out: Float32Array[],
    offset: number,
    events: Event[] = [],
    index = 0,
    clock?: Clock,
  ) {
    const { m, p, processPtr: q, io, planes, clock: transport } = this
    requireClap(this.running && n > 0 && n <= blockSize, 'Invalid plug-in block.')
    m.audio = true
    const frame = this.nextFrame
    m.now = BigInt(Math.round((1e9 * frame) / this.rate))
    m.count = 0
    while (index < events.length && events[index].frame < frame + n) {
      const e = events[index++]
      if (e.frame >= frame) this.event(e, e.frame - frame)
    }
    m.set64(q, BigInt(frame))
    m.put(
      q + 8,
      n,
      clock ? transport : 0,
      this.input ? io : 0,
      io + 24,
      this.input ? 1 : 0,
      1,
      m.inputs,
      m.outputs,
    )
    if (clock) {
      m.put(transport, 104, 0, 9 << 16, 0, 23, 0)
      m.set64(transport + 24, BigInt(Math.round(clock.beats * 2147483648)))
      m.set64(transport + 32, BigInt(Math.round(clock.seconds * 2147483648)))
      m.setDouble(transport + 40, clock.tempo)
      m.setDouble(transport + 48, clock.step)
    }
    m.put(io, io + 48, 0, this.input, 0, 0, 0, io + 56, 0, this.output, 0, 0, 0)
    const step = blockSize * 4
    m.put(io + 48, planes, planes + step, planes + step * 2, planes + step * 3)
    for (let ch = 0; ch < this.input; ch++) {
      const buffer = m.floats(planes + step * ch, n)
      const a = source[ch] ?? source[0],
        b = source[1]
      const valid = a ? Math.max(0, Math.min(n, a.length - offset)) : 0
      if (valid < n) buffer.fill(0, valid)
      if (valid && this.input === 1 && b) {
        for (let i = 0; i < valid; i++) buffer[i] = (a[offset + i] + b[offset + i]) * 0.5
      } else if (valid) buffer.set(a.subarray(offset, offset + valid))
    }
    for (let ch = 0; ch < this.output; ch++) m.floats(planes + step * (2 + ch), n).fill(0)
    const result = m.call(p + 36, p, q)
    requireClap(result >= 1 && result <= 4, 'The plug-in reported an audio error.')
    m.checkChange()
    const constants = m.u32(io + 40)
    for (let ch = 0; ch < this.output; ch++) {
      const buffer = m.floats(planes + step * (2 + ch), n)
      if (constants & (1 << ch)) buffer.fill(buffer[0])
      for (let i = 0; i < n; i++) {
        if (!Number.isFinite(buffer[i]) || Math.abs(buffer[i]) > 16)
          throw Error('Unsafe audio level. Lower the plug-in output or change settings.')
      }
      out[ch].set(buffer, offset)
    }
    this.nextFrame += n
    this.main()
    return index
  }
  stop() {
    if (this.running) {
      this.m.audio = true
      this.m.call(this.p + 28, this.p)
      this.running = false
      this.main()
    }
  }
  close() {
    if (this.closed) return
    this.stop()
    this.m.audio = false
    if (this.active) this.m.call(this.p + 20, this.p)
    this.active = false
    this.m.call(this.p + 12, this.p)
    this.closed = true
  }
}
