import { clamp, id, midiClip } from './domain'
import { TempoMap } from './engine/time'
import type { Controller, Note, Range, Song } from './model'
import { expandMidiRoutes } from './engine/midi-route'
import { resolveTrack } from './articulations/resolve'
import { controllerData, noteEvents } from './smf'

export type InputMessage =
  | { kind: 'note'; pitch: number; velocity: number; channel: number; releaseVelocity?: number }
  | ({ kind: 'control' } & Omit<Controller, 'tick'>)
export function parseEvent(bytes: ArrayLike<number>): InputMessage | undefined {
  const status = bytes[0],
    family = status >> 4,
    channel = status & 15
  if (family < 8 || family > 14 || bytes.length < (family === 12 || family === 13 ? 2 : 3)) return
  const a = bytes[1],
    b = bytes[2] ?? 0
  if (
    !Number.isInteger(status) ||
    !Number.isInteger(a) ||
    !Number.isInteger(b) ||
    a < 0 ||
    a > 127 ||
    b < 0 ||
    b > 127
  )
    return
  if (family === 8 || family === 9)
    return {
      kind: 'note',
      pitch: a,
      velocity: family === 8 ? 0 : b,
      channel,
      ...(family === 8 ? { releaseVelocity: b } : {}),
    }
  return { kind: 'control', ...controllerData(status, a, b) }
}
/** Deliver each release to the track holding the oldest matching attack.
 * The current inspector may no longer point at that instrument. */
export class HeldNotes {
  private active = new Map<number, string[]>()
  clear() {
    this.active.clear()
  }
  press(channel: number, pitch: number, destination: string) {
    const key = channel * 128 + pitch
    const queue = this.active.get(key)
    if (queue) {
      if (queue.length >= 128) return false
      queue.push(destination)
    } else this.active.set(key, [destination])
    return true
  }
  release(channel: number, pitch: number) {
    const key = channel * 128 + pitch
    const queue = this.active.get(key)
    const destination = queue?.shift()
    if (!queue?.length) this.active.delete(key)
    return destination
  }
}

export type MappedAction =
  'play' | 'stop' | 'record' | 'loop' | 'panic' | 'gain' | 'pan' | 'mute' | 'solo' | 'bankLeft' | 'bankRight'
export type Assignment = { channel: number; cc: number; action: MappedAction }
export interface ControllerAdapter {
  api: 1
  name: string
  decode(
    message: InputMessage,
    bank: number,
  ): { action: MappedAction; index?: number; value: number } | undefined
  feedback(song: Song, bank: number): number[][]
}
export const studioEight: ControllerAdapter = {
  api: 1,
  name: 'Studio Eight',
  decode(m, bank) {
    if (m.kind !== 'control') return
    if (m.cc >= 16 && m.cc < 24) return { action: 'gain', index: bank + m.cc - 16, value: m.value }
    if (m.cc >= 24 && m.cc < 32) return { action: 'pan', index: bank + m.cc - 24, value: m.value }
    if (m.value < 64) return
    if (m.cc >= 40 && m.cc < 48) return { action: 'mute', index: bank + m.cc - 40, value: m.value }
    if (m.cc >= 48 && m.cc < 56) return { action: 'solo', index: bank + m.cc - 48, value: m.value }
    const action = (['play', 'stop', 'record', 'loop', 'bankLeft', 'bankRight', 'panic'] as const)[m.cc - 80]
    if (action) return { action, value: m.value }
  },
  feedback(song, bank) {
    return Array.from({ length: 8 }, (_, i) => {
      const t = song.tracks[i + bank]
      return [
        [0x90, 36 + i, t ? (t.muted ? 5 : t.solo ? 13 : 21) : 0],
        [0xb0, 16 + i, t ? Math.round(clamp((t.gainDb + 60) / 72, 0, 1) * 127) : 0],
      ]
    }).flat()
  },
}

type Held = { tick: number; pitch: number; velocity: number; channel: number; pass: number }
export type MidiTakeJournal = {
  readonly checkpoint: 'waiting' | 'pending' | 'ready' | 'unavailable'
  add: (message: InputMessage, frame: number, pass?: number) => void
  release: (frame: number, pass?: number) => void
  seal: (frame: number, pass?: number) => Promise<void>
  discard: () => Promise<void>
}
function exactTick(x: number) {
  const near = Math.round(x)
  return Math.abs(near - x) < 1e-8 ? near : x
}
/** Note-off closes the oldest outstanding attack on its own port/channel.
 * The pedal remains a separate event, preserving short key holds. */
export class MidiTake {
  private active = new Map<number, Held[]>()
  private notes: Note[] = []
  private controls: Controller[] = []
  private clock: TempoMap
  private last: number
  private first: number
  private lastFrame: number
  private loop?: Range
  private pass = 0
  constructor(
    readonly trackId: string,
    start: number,
    s: Song,
    readonly journal?: MidiTakeJournal,
  ) {
    this.clock = new TempoMap(s.tempo)
    this.last = this.first = start
    this.lastFrame = start
    if (s.loopEnabled) this.loop = { ...s.loop }
  }
  private close(n: Held, frame: number, releaseVelocity?: number) {
    const end = this.clock.frameToTick(frame)
    const part = (start: number, stop: number, off?: number) => {
      this.notes.push({
        id: id(),
        tick: start,
        pitch: n.pitch,
        velocity: n.velocity,
        channel: n.channel,
        ...(off !== undefined ? { releaseVelocity: off } : {}),
        duration: Math.max(1, exactTick(stop - start)),
      })
    }
    if (!this.loop || this.pass === n.pass) {
      part(n.tick, end, releaseVelocity)
      return
    }
    const lo = this.clock.frameToTick(this.loop.start),
      hi = this.clock.frameToTick(this.loop.end)
    // A single physical key covering a full loop must not become duplicate
    // overdubs of itself. Fold only intersecting parts of this one attack.
    if (this.pass - n.pass > 1 || end >= n.tick || n.tick <= lo) {
      part(Math.min(lo, n.tick), hi, releaseVelocity)
    } else {
      part(n.tick, hi, end <= lo ? releaseVelocity : undefined)
      if (end > lo) part(lo, end, releaseVelocity)
    }
  }
  private visit(frame: number, pass?: number) {
    if (this.loop) {
      const next =
        pass !== undefined && Number.isSafeInteger(pass) && pass >= 0
          ? Math.max(this.pass, pass)
          : this.pass + (frame + 500 < this.lastFrame ? 1 : 0)
      if (next > this.pass) {
        this.last = Math.max(this.last, this.loop.end)
        this.first = Math.min(this.first, this.loop.start)
        this.pass = next
      }
    }
    this.lastFrame = frame
    this.last = Math.max(this.last, frame)
    this.first = Math.min(frame, this.first)
  }
  add(m: InputMessage, frame: number, pass?: number) {
    this.journal?.add(m, frame, pass)
    this.visit(frame, pass)
    const tick = this.clock.frameToTick(frame)
    if (m.kind === 'control') {
      this.controls.push({ tick, cc: m.cc, channel: m.channel, value: m.value })
      if (m.cc === 120 || m.cc === 123)
        for (const [key, voices] of this.active) {
          if (key >> 7 !== m.channel) continue
          for (const v of voices) this.close(v, frame)
          this.active.delete(key)
        }
      return
    }
    const key = m.channel * 128 + m.pitch
    const held = this.active.get(key) ?? []
    if (m.velocity) {
      held.push({ tick, pitch: m.pitch, channel: m.channel, velocity: m.velocity, pass: this.pass })
      this.active.set(key, held)
    } else {
      const n = held.shift()
      if (n) this.close(n, frame, m.releaseVelocity)
      if (!held.length) this.active.delete(key)
    }
  }
  get count() {
    return this.notes.length + this.controls.length
  }
  release(frame: number, pass?: number) {
    this.journal?.release(frame, pass)
    this.releaseNotes(frame, pass)
  }
  private releaseNotes(frame: number, pass?: number) {
    this.visit(frame, pass)
    for (const voices of this.active.values()) for (const n of voices) this.close(n, frame)
    this.active.clear()
  }
  finish(s: Song, frame: number, pass?: number) {
    this.releaseNotes(frame, pass)
    if (!this.count) return
    const c = midiClip(s, this.first, 'MIDI take')
    c.notes = this.notes
      .map((n) => ({ ...n, tick: exactTick(n.tick - c.startTick) }))
      .sort((a, b) => a.tick - b.tick)
    c.controllers = this.controls
      .map((e) => ({ ...e, tick: exactTick(e.tick - c.startTick) }))
      .sort((a, b) => a.tick - b.tick)
    c.lengthTicks = Math.max(1, this.clock.frameToTick(this.last) - c.startTick)
    for (const n of c.notes) c.lengthTicks = Math.max(c.lengthTicks, n.tick + n.duration)
    c.length = Math.max(1, this.clock.tickToFrame(c.startTick + c.lengthTicks) - c.start)
    return c
  }
}

export type MidiOut = {
  frame: number
  order: number
  data: number[]
  switchKey?: boolean
  switchUntil?: number
}
export function outputEvents(s: Song, key: string, techniques = false): MidiOut[] {
  s = expandMidiRoutes(s, 'plain')
  const map = new TempoMap(s.tempo),
    out: MidiOut[] = []
  let t = s.tracks.find((t) => t.id === key)
  if (!t || t.muted) return out
  if (techniques) {
    const result = resolveTrack(t, 'external')
    t = result.track
    for (const cue of result.keys) {
      const at = map.tickToFrame(cue.start)
      const off = Math.max(at + 1, map.tickToFrame(cue.end))
      out.push(
        {
          frame: at,
          order: -1,
          data: [0x90 | cue.channel, cue.pitch, cue.velocity],
          switchKey: true,
          switchUntil: map.tickToFrame(cue.through),
        },
        { frame: off, order: -2, data: [0x80 | cue.channel, cue.pitch, 0], switchKey: true },
      )
    }
  }
  for (const c of t.clips)
    if (c.kind === 'midi' && !c.muted) {
      for (const e of noteEvents(c))
        out.push({ frame: map.tickToFrame(e.tick), data: e.data, order: e.order })
    }
  return out.sort((a, b) => a.frame - b.frame || a.order - b.order)
}
export function chase(events: MidiOut[], at: number) {
  const active = new Map<number, number[][]>(),
    controls = new Map<string, number[]>(),
    switches = new Map<number, number[]>()
  for (const { data, frame, switchKey, switchUntil } of events) {
    if (frame >= at) break
    const kind = data[0] >> 4,
      ch = data[0] & 15
    const key = ch * 128 + data[1]
    if (switchKey) {
      if (kind === 9 && data[2] && (switchUntil ?? Infinity) > at) switches.set(ch, data)
      continue
    }
    if (kind === 9 && data[2]) {
      const list = active.get(key) ?? []
      list.push(data)
      active.set(key, list)
    } else if (kind === 8 || kind === 9) active.get(key)?.shift()
    else controls.set(data[0] + ':' + ([10, 11].includes(kind) ? data[1] : 0), data)
  }
  const triggers = [...switches].flatMap(([channel, on]) => [on, [0x80 | channel, on[1], 0]])
  return [...controls.values(), ...triggers, ...[...active.values()].flat()]
}
