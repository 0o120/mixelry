import {
  PPQ,
  RATE,
  type Controller,
  type Meter,
  type MidiClip,
  type Note,
  type Song,
  type Tempo,
} from './model'
import { clamp, id, newTrack, songTemplate } from './domain'
import { TempoMap } from './engine/time'
import { makeInstrument } from './engine/instruments'
import { expandMidiRoutes } from './engine/midi-route'
import { validMidiDivision, validMidiOffset } from './storage/validate'

const MAX_BYTES = 32 * 1024 ** 2
const MAX_EVENTS = 2_000_000
const MAX_PROJECT_TICK = 1e10
const MAX_FRAME = 1e12
const MAX_DELTA = 0x0fffffff
const utf8 = new TextEncoder()
const text = new TextDecoder()
function check(test: unknown, reason: string): asserts test {
  if (!test) throw Error('Cannot read MIDI. ' + reason)
}
function writeCheck(test: unknown, reason: string): asserts test {
  if (!test) throw Error('Cannot write MIDI. ' + reason)
}
function data(n: number) {
  return clamp(Math.round(n), 0, 127)
}
function exact(tick: number) {
  const whole = Math.round(tick)
  return Math.abs(tick - whole) < 1e-9 ? whole : tick
}
export function clearSmfNoteTiming(note: Note) {
  delete note.smfOn
  delete note.smfOff
  delete note.smfZero
  delete note.smfOffAsOn
}

export function controllerData(status: number, a: number, b: number): Omit<Controller, 'tick'> {
  const channel = status & 15
  switch (status >> 4) {
    case 10:
      return { channel, cc: 128 + a, value: b }
    case 11:
      return { channel, cc: a, value: b }
    case 12:
      return { channel, cc: -2, value: a }
    case 13:
      return { channel, cc: -3, value: a }
    case 14:
      return { channel, cc: -1, value: (b << 7) + a - 8192 }
    default:
      throw Error('Unsupported MIDI controller message.')
  }
}
export function controllerBytes(c: Controller): number[] {
  const ch = c.channel & 15
  if (c.cc === -1) {
    const v = clamp(Math.round(c.value) + 8192, 0, 16383)
    return [0xe0 | ch, v & 127, v >> 7]
  }
  if (c.cc === -2) return [0xc0 | ch, data(c.value)]
  if (c.cc === -3) return [0xd0 | ch, data(c.value)]
  if (c.cc >= 128 && c.cc <= 255) return [0xa0 | ch, c.cc - 128, data(c.value)]
  if (c.cc >= 0 && c.cc <= 127) return [0xb0 | ch, c.cc, data(c.value)]
  return []
}

export function describeMidiDivision(division: number) {
  if (!validMidiDivision(division)) throw Error('Invalid MIDI time division.')
  if (division < 0x8000) return division + ' PPQ'
  const format = 256 - (division >> 8)
  return (
    (format === 29 ? '29.97 fps drop-frame' : format + ' fps') + ' · ' + (division & 255) + ' ticks per frame'
  )
}

/** SMF delta ticks for a timecode clock count uniform real intervals.
 * Drop-frame skips timecode labels. The sampling frequency is 30000/1001. */
function framesPerTick(division: number) {
  if (division < 0x8000) return 0
  const code = 256 - (division >> 8)
  return (RATE * (code === 29 ? 1001 : 1)) / ((code === 29 ? 30000 : code) * (division & 255))
}

type RawTrack = { name: string; notes: Note[]; controllers: Controller[]; end: number }
type Timed<T> = { track: number; value: T }
type Key = NonNullable<Song['keys']>[number]
function setPoint<T>(series: Map<number, Timed<T>>, pulse: number, track: number, value: T) {
  const prior = series.get(pulse)
  if (!prior || track <= prior.track) series.set(pulse, { track, value })
}
function sorted<T>(series: Map<number, Timed<T>>) {
  return [...series].sort(([a], [b]) => a - b)
}

/** Resolve all tracks after reading the complete conductor map. For an
 * SMPTE source the tempo only determines the labels on the musical grid.
 * Retain fractional ticks until the engine maps to a final audio frame. */
function timing(division: number, periods: Map<number, Timed<number>>) {
  if (!periods.has(0)) setPoint(periods, 0, 0, 500000)
  const step = framesPerTick(division)
  const tempo: Tempo[] = []
  const origins: number[] = [],
    slopes: number[] = []
  let tick = 0,
    prior = 0,
    factor = 0
  for (const [pulse, { value: period }] of sorted(periods)) {
    tick = step ? tick + (pulse - prior) * factor : (pulse * PPQ) / division
    factor = (PPQ * step * 1e6) / (RATE * period)
    prior = pulse
    origins.push(pulse)
    slopes.push(factor)
    tempo.push({ tick: exact(tick), bpm: 60000000 / period })
  }
  function toTick(pulse: number) {
    if (!step) return exact((pulse * PPQ) / division)
    let low = 0,
      high = origins.length
    while (low + 1 < high) {
      const mid = (low + high) >>> 1
      if (origins[mid] <= pulse) low = mid
      else high = mid
    }
    return exact(tempo[low].tick + (pulse - origins[low]) * slopes[low])
  }
  return { step, tempo, toTick }
}

/** Only noncanonical ties need an explicit order. Preserve, for example,
 * pressure immediately following an attack and a new attack before the
 * previous release. Untagged edits use controls, releases, then attacks. */
class TiedEvents {
  private events: number[] = []
  private noncanonical = false
  private base = MAX_EVENTS + 1
  add(kind: 0 | 1 | 2, index: number) {
    const code = kind * this.base + index
    if (this.events.length && this.events[this.events.length - 1] > code) this.noncanonical = true
    this.events.push(code)
  }
  flush(notes: Note[], controllers: Controller[]) {
    if (this.noncanonical)
      for (let i = 0; i < this.events.length; i++) {
        const code = this.events[i],
          index = code % this.base
        switch (Math.floor(code / this.base)) {
          case 0:
            controllers[index].smfOrder = i
            break
          case 1:
            notes[index].smfOff = i
            break
          case 2:
            notes[index].smfOn = i
            break
        }
      }
    this.events.length = 0
    this.noncanonical = false
  }
}

/** Channel indices in the engine and file are zero-based. One FIFO per
 * track, channel and key prevents repeated attacks from losing releases.
 * System-exclusive payloads are skipped and never executed. */
export function readMidi(bytes: Uint8Array): Song {
  check(bytes.byteLength <= MAX_BYTES, 'This file exceeds 32 MiB.')
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let i = 0,
    limit = bytes.length,
    events = 0
  function take(n: number) {
    check(i + n <= limit, 'Truncated event or track.')
    const index = i
    i += n
    return index
  }
  function byte() {
    return bytes[take(1)]
  }
  function word() {
    return view.getUint16(take(2))
  }
  function size() {
    return view.getUint32(take(4))
  }
  function read(n: number) {
    const p = take(n)
    return bytes.subarray(p, p + n)
  }
  function variable() {
    let v = 0
    for (let j = 0; j < 4; j++) {
      const b = byte()
      v = v * 128 + (b & 127)
      if (b < 128) return v
    }
    throw Error('Invalid MIDI variable length value.')
  }
  check(text.decode(read(4)) === 'MThd', 'Missing file header.')
  const header = size()
  check(header >= 6, 'Bad header length.')
  const kind = word(),
    total = word(),
    division = word()
  check(kind <= 1 && total > 0 && (kind === 1 || total === 1), 'Use a type 0 or type 1 song.')
  check(validMidiDivision(division), 'Use a positive PPQ or SMPTE −24, −25, −29 or −30 with ticks per frame.')
  take(header - 6)
  const song = songTemplate('Imported MIDI')
  const periods = new Map<number, Timed<number>>(),
    meters = new Map<number, Timed<Meter>>(),
    keys = new Map<number, Timed<Key>>()
  const markers: { pulse: number; name: string; cue: boolean }[] = []
  const tracks: RawTrack[] = []
  let offset: number[] | undefined,
    number = 0,
    end = 0
  while (i < bytes.length) {
    const type = text.decode(read(4)),
      length = size()
    check(length <= bytes.length - i, 'Track exceeds file size.')
    if (type !== 'MTrk') {
      take(length)
      continue
    }
    check(++number <= total, 'Unexpected additional track.')
    limit = i + length
    const notes: Note[] = [],
      controllers: Controller[] = []
    const held = new Map<number, { indices: number[]; next: number }>()
    const order = new TiedEvents()
    let running = 0,
      pulse = 0,
      name = '',
      ended = false
    while (i < limit) {
      check(++events <= MAX_EVENTS, 'More than two million events. Split the song first.')
      const delta = variable()
      if (delta) order.flush(notes, controllers)
      pulse += delta
      check(Number.isSafeInteger(pulse), 'Invalid event position.')
      let status = byte()
      if (status < 128) {
        check(running, 'Running status without a channel message.')
        status = running
        i--
      } else running = status < 0xf0 ? status : 0
      if (status === 0xff) {
        const type = byte(),
          body = read(variable())
        check(type < 128, 'Invalid meta event number.')
        if (type === 47) {
          check(body.length === 0, 'Invalid end of track.')
          ended = true
          while (i < limit) check(byte() === 0, 'Event after end of track.')
          break
        }
        if (type === 3 || type === 6 || type === 7) {
          const value = text.decode(body.subarray(0, 16384)).replaceAll('\0', '').slice(0, 4096)
          if (type === 3) {
            name = value
            if (number === 1 && value) song.name = value
          } else markers.push({ pulse, name: value || 'Marker', cue: type === 7 })
        }
        if (type === 81) {
          check(body.length >= 3, 'Invalid tempo event.')
          const us = body[0] * 65536 + body[1] * 256 + body[2]
          check(us >= 60000, 'Tempo is outside the supported range.')
          setPoint(periods, pulse, number, us)
        }
        if (type === 84 && number === 1) {
          const value = Array.from(body.subarray(0, 5))
          check(!pulse && !offset && validMidiOffset(value), 'Invalid SMPTE offset.')
          offset = value
        }
        if (type === 88) {
          check(body.length >= 4 && body[0] > 0 && body[1] <= 10, 'Invalid meter.')
          const meter: Meter = { tick: 0, beats: body[0], unit: 2 ** body[1] }
          if (body[2] !== 24) meter.smfClocks = body[2]
          if (body[3] !== 8) meter.smfThirtySeconds = body[3]
          setPoint(meters, pulse, number, meter)
        }
        if (type === 89) {
          const fifths = body[0] > 127 ? body[0] - 256 : body[0]
          check(body.length >= 2 && Math.abs(fifths) <= 7 && body[1] <= 1, 'Invalid key signature.')
          setPoint(keys, pulse, number, { tick: 0, fifths, minor: body[1] === 1 })
        }
        continue
      }
      if (status === 0xf0 || status === 0xf7) {
        take(variable())
        continue
      }
      check(status >= 128 && status < 240, 'Invalid status byte.')
      const channel = status & 15,
        family = status >> 4
      const a = byte(),
        b = family === 12 || family === 13 ? 0 : byte()
      check(a < 128 && b < 128, 'Invalid channel event.')
      const key = channel * 128 + a
      if (family === 9 && b > 0) {
        const index = notes.length
        notes.push({ id: id(), channel, tick: pulse, duration: -1, pitch: a, velocity: b })
        const group = held.get(key) ?? { indices: [], next: 0 }
        group.indices.push(index)
        held.set(key, group)
        order.add(2, index)
      } else if (family === 8 || family === 9) {
        const group = held.get(key)
        if (group) {
          const index = group.indices[group.next++],
            note = notes[index]
          if (group.next === group.indices.length) held.delete(key)
          note.duration = pulse - note.tick
          note.releaseVelocity = b
          if (family === 9) note.smfOffAsOn = true
          order.add(1, index)
        }
      } else {
        order.add(0, controllers.length)
        controllers.push({ tick: pulse, ...controllerData(status, a, b) })
      }
    }
    check(ended, 'Missing end of track marker.')
    order.flush(notes, controllers)
    limit = bytes.length
    end = Math.max(end, pulse)
    if (notes.length || controllers.length)
      tracks.push({ name: name || 'MIDI ' + number, notes, controllers, end: pulse })
  }
  check(number === total, 'Track count differs from the file header.')

  const { step, tempo, toTick } = timing(division, periods)
  const endTick = toTick(end)
  check(endTick <= MAX_PROJECT_TICK, 'The song is too long.')
  song.tempo = tempo
  if (!meters.has(0)) setPoint(meters, 0, 0, { tick: 0, beats: 4, unit: 4 })
  song.meters = sorted(meters).map(([pulse, { value }]) => ({ ...value, tick: toTick(pulse) }))
  if (keys.size) song.keys = sorted(keys).map(([pulse, { value }]) => ({ ...value, tick: toTick(pulse) }))
  const clock = new TempoMap(tempo)
  check(clock.exactFrame(endTick) <= MAX_FRAME, 'The song is too long.')
  song.markers = markers
    .sort((a, b) => a.pulse - b.pulse)
    .map((m) => ({
      id: id(),
      frame: step ? Math.round(m.pulse * step) : clock.tickToFrame(toTick(m.pulse)),
      name: m.name,
      ...(m.cue ? { smfCue: true } : {}),
    }))
  let latest = 0
  const smallest = (pulse: number) => Math.min(1, (toTick(pulse + 1) - toTick(pulse)) / 4)
  for (const track of tracks) {
    const { notes, controllers } = track
    const t = newTrack('instrument', track.name, song.tracks.length)
    t.instrument = makeInstrument(notes.length && notes.every((n) => n.channel === 9) ? 'drums' : 'dusk')
    let length = toTick(track.end)
    for (const n of notes) {
      const source = n.tick
      n.tick = toTick(source)
      if (n.duration === 0) {
        n.duration = smallest(source)
        n.smfZero = n.duration
      } else {
        const stop = n.duration < 0 ? Math.max(source + 1, track.end) : source + n.duration
        n.duration = exact(toTick(stop) - n.tick)
      }
      check(n.duration > 0, 'Invalid note duration.')
      length = Math.max(length, n.tick + n.duration)
    }
    for (const item of controllers) item.tick = toTick(item.tick)
    // Reuse the file's one map even with a dense conductor and many
    // channel tracks. All SMF tracks share time zero.
    const lengthTicks = length || smallest(0)
    const frames = Math.max(1, clock.tickToFrame(lengthTicks))
    check(lengthTicks <= MAX_PROJECT_TICK && frames <= MAX_FRAME, 'Invalid MIDI track duration.')
    latest = Math.max(latest, lengthTicks)
    t.clips.push({
      id: id(),
      kind: 'midi',
      name: t.name,
      startTick: 0,
      start: 0,
      lengthTicks,
      length: frames,
      fadeIn: 0,
      fadeOut: 0,
      gainDb: 0,
      notes,
      controllers,
    })
    song.tracks.push(t)
  }
  if (division !== PPQ || offset || endTick > latest) {
    song.smf = { division, ...(offset ? { offset } : {}), endTick }
  }
  return song
}

/** Clock-driven material keeps its wall-time offsets when inserted into
 * a project with a different tempo map. PPQ clips follow the host beats.
 * Never retime unrelated clips or thaw a previously frozen destination. */
export function placeMidi(s: Song, source: Song, start: number) {
  check(Number.isSafeInteger(start) && start >= 0 && start <= MAX_FRAME, 'Invalid MIDI insertion position.')
  const empty = !s.tracks.length
  const from = new TempoMap(source.tempo)
  if (empty) {
    const lead = new TempoMap([{ tick: 0, bpm: source.tempo[0].bpm }]).frameToTick(start)
    s.tempo = source.tempo.map((n, i) => ({ ...n, tick: i ? n.tick + lead : 0 }))
    s.meters = source.meters.map((n, i) => ({ ...n, tick: i ? n.tick + lead : 0 }))
    if (source.keys) s.keys = source.keys.map((n) => ({ ...n, tick: n.tick + lead }))
    else delete s.keys
    if (source.smf) {
      s.smf = { ...source.smf }
      if (s.smf.endTick !== undefined) s.smf.endTick += lead
    } else delete s.smf
    s.name = source.name
  }
  const map = new TempoMap(s.tempo)
  const at = map.frameToTick(start)
  const absolute = (source.smf?.division ?? PPQ) >= 0x8000
  const respace = absolute && !empty
  const translate = (tick: number) =>
    respace ? exact(map.frameToTick(start + from.exactFrame(tick))) : tick + at
  const trackIds = new Set(s.tracks.map((t) => t.id))
  const clipIds = new Set(s.tracks.flatMap((t) => t.clips.map((c) => c.id)))
  const markerIds = new Set(s.markers.map((m) => m.id))
  const unique = (set: Set<string>, key: string) => {
    const out = set.has(key) ? id() : key
    set.add(out)
    return out
  }
  for (const track of source.tracks) {
    const clips = track.clips.map((item) => {
      const clipId = unique(clipIds, item.id)
      if (item.kind !== 'midi') return { ...item, id: clipId, start: item.start + start }
      const origin = item.startTick
      const startTick = translate(origin)
      const endTick = translate(origin + item.lengthTicks)
      const first = map.tickToFrame(startTick),
        last = map.tickToFrame(endTick)
      check(
        last <= MAX_FRAME && endTick > startTick,
        'The inserted performance exceeds the project duration.',
      )
      const c: MidiClip = {
        ...item,
        id: clipId,
        startTick,
        lengthTicks: respace ? endTick - startTick : item.lengthTicks,
        start: first,
        length: Math.max(1, last - first),
      }
      if (respace) {
        const local = (tick: number) => exact(translate(origin + tick) - startTick)
        c.controllers = item.controllers.map((event) => ({ ...event, tick: local(event.tick) }))
        c.notes = item.notes.map((note) => {
          const tick = local(note.tick)
          const duration = exact(local(note.tick + note.duration) - tick)
          check(duration > 0, 'A converted MIDI note is too short at this position.')
          const placed = { ...note, tick, duration }
          if (note.smfZero === note.duration) placed.smfZero = duration
          else delete placed.smfZero
          return placed
        })
      }
      return c
    })
    s.tracks.push({ ...track, id: unique(trackIds, track.id), clips })
  }
  function placeMarker(frame: number) {
    const result = absolute ? start + frame : map.tickToFrame(at + from.frameToTick(frame))
    check(result <= MAX_FRAME, 'A marker exceeds the project duration.')
    return result
  }
  for (const m of source.markers)
    s.markers.push({
      ...m,
      id: unique(markerIds, m.id),
      frame: placeMarker(m.frame),
      ...(m.end !== undefined ? { end: placeMarker(m.end) } : {}),
    })
  s.markers.sort((a, b) => a.frame - b.frame)
}

type FileEvent = { tick: number; order: number; data: number[] }
type Written = { events: number; bytes: number }
function variable(n: number) {
  writeCheck(Number.isSafeInteger(n) && n >= 0 && n <= MAX_DELTA, 'Invalid variable-length quantity.')
  const parts = [n & 127]
  while (n >= 128) {
    n >>>= 7
    parts.unshift((n & 127) | 128)
  }
  return parts
}
function metadata(type: number, body: number[]) {
  return [255, type, ...variable(body.length), ...body]
}
function textEvent(type: number, name: string) {
  return metadata(type, [...utf8.encode(name.slice(0, 4096))])
}

/** Reuse a contiguous byte buffer per SMF track. Put inert empty text
 * events between very distant pulses instead of emitting a 5-byte VLQ. */
function sequence(name: string, events: FileEvent[], end: number, budget: Written) {
  let body = new Uint8Array(256),
    length = 8,
    tick = 0
  function append(data: number[]) {
    const next = length + data.length
    writeCheck(
      next + budget.bytes <= MAX_BYTES,
      'The file exceeds 32 MiB. Split the song into smaller sections.',
    )
    if (next > body.length) {
      const larger = new Uint8Array(Math.min(MAX_BYTES, Math.max(body.length * 2, next)))
      larger.set(body)
      body = larger
    }
    body.set(data, length)
    length = next
  }
  function count() {
    writeCheck(++budget.events <= MAX_EVENTS, 'More than two million events. Split the song first.')
  }
  function emit(at: number, message: number[]) {
    writeCheck(Number.isSafeInteger(at) && at >= tick, 'Invalid event time.')
    while (at - tick > MAX_DELTA) {
      count()
      append([255, 255, 255, 127, 255, 1, 0])
      tick += MAX_DELTA
    }
    count()
    append(variable(at - tick))
    append(message)
    tick = at
  }
  emit(0, textEvent(3, name))
  for (const event of events.sort((a, b) => a.tick - b.tick || a.order - b.order))
    if (event.data.length) emit(event.tick, event.data)
  emit(Math.max(end, tick), [255, 47, 0])
  body.set([77, 84, 114, 107])
  new DataView(body.buffer).setUint32(4, length - 8)
  budget.bytes += length
  return body.slice(0, length)
}

function ranked(order: number | undefined, fallback: number) {
  return order === undefined ? fallback : 3 + order
}

/** Leave fractional project ticks intact for external live scheduling.
 * A file writer supplies its one and only destination quantizer. */
export function noteEvents(c: MidiClip, quantize?: (tick: number) => number) {
  const out: FileEvent[] = []
  const stamp = quantize ?? ((tick: number) => tick)
  for (const e of c.controllers) {
    if (e.tick > c.lengthTicks) continue
    const bytes = controllerBytes(e)
    if (quantize)
      writeCheck(
        bytes.length &&
          Number.isInteger(e.channel) &&
          e.channel >= 0 &&
          e.channel <= 15 &&
          Number.isFinite(e.value),
        'Unsupported controller or channel.',
      )
    out.push({ tick: stamp(c.startTick + e.tick), order: ranked(e.smfOrder, 0), data: bytes })
  }
  for (const n of c.notes) {
    if (n.tick >= c.lengthTicks) continue
    const channel = n.channel ?? 0
    if (quantize)
      writeCheck(
        Number.isInteger(channel) &&
          channel >= 0 &&
          channel <= 15 &&
          Number.isInteger(n.pitch) &&
          n.pitch >= 0 &&
          n.pitch <= 127 &&
          Number.isFinite(n.duration) &&
          n.duration > 0 &&
          Number.isFinite(n.velocity),
        'Invalid MIDI note.',
      )
    const on = stamp(c.startTick + n.tick)
    const last = stamp(c.startTick + Math.min(c.lengthTicks, n.tick + n.duration))
    const pulse = n.smfZero === n.duration
    const off = pulse ? on : quantize ? Math.max(on + 1, last) : last
    const release = data(n.releaseVelocity ?? 0)
    const status = n.smfOffAsOn && !release ? 0x90 : 0x80
    const down = ranked(n.smfOn, 2)
    const up = pulse ? Math.max(down + 1, ranked(n.smfOff, 1)) : ranked(n.smfOff, 1)
    out.push({ tick: on, order: down, data: [0x90 | channel, n.pitch, Math.max(1, data(n.velocity))] })
    out.push({ tick: off, order: up, data: [status | channel, n.pitch, release] })
  }
  return out
}

export function writeMidi(source: Song, kind: 0 | 1 = 1, division = source.smf?.division ?? PPQ) {
  writeCheck(kind === 0 || kind === 1, 'Choose type 0 or type 1.')
  writeCheck(validMidiDivision(division), 'Invalid MIDI time division.')
  const s = expandMidiRoutes(source, 'plain')
  const conductor: FileEvent[] = [],
    map = new TempoMap(s.tempo)
  const step = framesPerTick(division)
  const stamp = (tick: number) => {
    writeCheck(
      Number.isFinite(tick) && tick >= 0 && tick <= MAX_PROJECT_TICK,
      'Invalid project tick or duration.',
    )
    const frame = map.exactFrame(tick)
    writeCheck(frame <= MAX_FRAME, 'The song is too long.')
    return Math.round(step ? frame / step : (tick * division) / PPQ)
  }
  const projectTick = (pulse: number) => (step ? map.frameToTick(pulse * step) : (pulse * PPQ) / division)
  const meta = (pulse: number, code: number, body: number[]) => {
    writeCheck(conductor.length < MAX_EVENTS, 'The conductor track has too many events.')
    conductor.push({ tick: pulse, order: -1, data: metadata(code, body) })
  }
  const tempo = (pulse: number, us: number) => {
    writeCheck(us >= 60000 && us <= 0xffffff, 'MIDI tempo must fit a three-byte microsecond period.')
    meta(pulse, 81, [us >> 16, (us >> 8) & 255, us & 255])
  }
  if (s.smf?.offset) {
    writeCheck(validMidiOffset(s.smf.offset), 'Invalid SMPTE offset.')
    meta(0, 84, s.smf.offset)
  }
  for (let i = 0; i < s.tempo.length; i++) {
    const node = s.tempo[i],
      next = s.tempo[i + 1]
    const start = stamp(node.tick)
    if (!node.ramp || !next || (node.endBpm ?? next.bpm) === node.bpm) {
      tempo(start, Math.round(60000000 / node.bpm))
      continue
    }
    // Average each interval's integrated wall time and carry rounding
    // residue forward. Left-endpoint BPM sampling accumulates phase error.
    const stop = stamp(next.tick)
    if (stop <= start) continue
    // The interpolation error of a twice-differentiable function over h
    // ticks is at most max(abs(f'')) h² / 8. Aim for a quarter frame
    // between knots where the file's integer time grid permits it.
    const span = next.tick - node.tick,
      endpoint = node.endBpm ?? next.bpm
    const curvature =
      (((RATE * 60) / PPQ) * Math.abs(endpoint - node.bpm)) / span / Math.min(node.bpm, endpoint) ** 2
    const interval = Math.min(PPQ / 32, Math.sqrt(2 / curvature))
    const count = Math.min(stop - start, Math.max(1, Math.ceil(span / interval)))
    writeCheck(
      count <= 250000 && count + conductor.length <= MAX_EVENTS,
      'Shorten the tempo ramp before MIDI export.',
    )
    let carry = 0
    for (let k = 0; k < count; k++) {
      const a = start + Math.round(((stop - start) * k) / count)
      const b = start + Math.round(((stop - start) * (k + 1)) / count)
      const first = projectTick(a),
        last = projectTick(b)
      const quarters = (last - first) / PPQ
      const elapsed = ((map.exactFrame(last) - map.exactFrame(first)) * 1e6) / RATE
      const period = Math.round((elapsed + carry) / quarters)
      tempo(a, period)
      carry += elapsed - period * quarters
    }
  }
  for (const m of s.meters) {
    writeCheck(
      Number.isInteger(Math.log2(m.unit)) && m.unit >= 1 && m.unit <= 1024 && m.beats <= 255 && m.beats >= 1,
      'MIDI meter needs a power-of-two denominator and 255 beats or fewer.',
    )
    meta(stamp(m.tick), 88, [m.beats, Math.log2(m.unit), m.smfClocks ?? 24, m.smfThirtySeconds ?? 8])
  }
  for (const k of s.keys ?? []) meta(stamp(k.tick), 89, [k.fifths & 255, k.minor ? 1 : 0])
  for (const marker of s.markers)
    conductor.push({
      tick: step ? Math.round(marker.frame / step) : stamp(map.frameToTick(marker.frame)),
      order: -1,
      data: textEvent(marker.smfCue ? 7 : 6, marker.name),
    })
  const tracks: Uint8Array<ArrayBuffer>[] = []
  const budget: Written = { events: 0, bytes: 14 }
  let fullEnd = stamp(s.smf?.endTick ?? 0)
  for (const t of s.tracks) {
    const events: FileEvent[] = []
    let end = 0,
      used = false
    for (const c of t.clips)
      if (c.kind === 'midi' && !c.muted) {
        used = true
        writeCheck(
          conductor.length + budget.events + events.length + c.notes.length * 2 + c.controllers.length <=
            MAX_EVENTS,
          'Too many events. Split the song first.',
        )
        for (const item of noteEvents(c, stamp)) events.push(item)
        end = Math.max(end, stamp(c.startTick + c.lengthTicks))
      }
    if (!used) continue
    fullEnd = Math.max(fullEnd, end)
    if (kind === 1) tracks.push(sequence(t.name, events, end, budget))
    else for (const item of events) conductor.push(item)
  }
  tracks.unshift(sequence(s.name, conductor, fullEnd, budget))
  writeCheck(tracks.length <= 65535, 'Too many MIDI tracks.')
  const header = Uint8Array.of(
    77,
    84,
    104,
    100,
    0,
    0,
    0,
    6,
    0,
    kind,
    tracks.length >> 8,
    tracks.length & 255,
    division >> 8,
    division & 255,
  )
  return new Blob([header, ...tracks], { type: 'audio/midi' })
}
