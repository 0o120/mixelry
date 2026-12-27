import type { InputMessage } from '../controller'
import { TempoMap } from '../engine/time'
import type { MidiClip, Song } from '../model'
import type { Destination } from '../scenes'
import { check, integer } from './validate'

export const MIDI_BATCH = 512
export const MIDI_CONTEXT_POINTS = 16_384
export const MIDI_EVENT_LIMIT = 262_144

/** Absolute project frame, loop pass, opcode, then only numeric MIDI fields.
 * Never clone the originating event, device or project into a recording. */
export type MidiEntry =
  | [number, number | null, 0, number, number, number, number | null]
  | [number, number | null, 1, number, number, number]
  | [number, number | null, 2]
export type MidiClock = Pick<Song, 'tempo' | 'meters' | 'keys' | 'loop' | 'loopEnabled'>
export type MidiStart = {
  trackId: string
  start: number
  target?: Destination
  clock: MidiClock
}
export type MidiPacket = {
  id: string
  projectId: string
  initial?: MidiStart
  previous?: string
  entries: MidiEntry[]
  frame: number
  pass?: number
  sealed: boolean
}
export type MidiTakeInfo = {
  id: string
  projectId: string
  trackId: string
  start: number
  time: number
  events: number
  frame: number
  pass?: number
  target?: Destination
  active: boolean
  damaged?: boolean
  stamp: string
}

export function captureClock(song: MidiClock): MidiClock {
  check(
    song.tempo.length + song.meters.length + (song.keys?.length ?? 0) <= MIDI_CONTEXT_POINTS,
    'MIDI clock size',
  )
  return {
    tempo: song.tempo.map(({ tick, bpm, ramp, endBpm }) => ({ tick, bpm, ramp, endBpm })),
    meters: song.meters.map(({ tick, beats, unit, smfClocks, smfThirtySeconds }) => ({
      tick,
      beats,
      unit,
      smfClocks,
      smfThirtySeconds,
    })),
    keys: song.keys?.map(({ tick, fifths, minor }) => ({ tick, fifths, minor })),
    loop: { start: song.loop.start, end: song.loop.end },
    loopEnabled: song.loopEnabled,
  }
}

export function midiEntry(m: InputMessage, frame: number, pass?: number): MidiEntry {
  return m.kind === 'note'
    ? [frame, pass ?? null, 0, m.channel, m.pitch, m.velocity, m.releaseVelocity ?? null]
    : [frame, pass ?? null, 1, m.channel, m.cc, m.value]
}

export function checkEntries(entries: MidiEntry[]) {
  check(Array.isArray(entries) && entries.length <= MIDI_BATCH, 'MIDI batch size')
  for (const e of entries) {
    check(Array.isArray(e) && integer(e[0]) && (e[1] === null || integer(e[1])), 'MIDI event position')
    if (e[2] === 2) {
      check(e.length === 3, 'MIDI release')
    } else {
      check(integer(e[3], 0, 15), 'MIDI channel')
      if (e[2] === 0) {
        check(
          e.length === 7 &&
            integer(e[4], 0, 127) &&
            integer(e[5], 0, 127) &&
            (e[6] === null || integer(e[6], 0, 127)),
          'MIDI note',
        )
      } else {
        check(
          e[2] === 1 &&
            e.length === 6 &&
            integer(e[4], -3, 255) &&
            (e[4] === -1 ? integer(e[5], -8192, 8191) : integer(e[5], 0, 127)),
          'MIDI control',
        )
      }
    }
  }
}

/** Preserve absolute performance time when restoring to a different tempo
 * map. Evaluate both ends of every note through the maps, including ramps. */
export function projectMidiClip(clip: MidiClip, clock: MidiClock, target: Song['tempo']): MidiClip {
  if (
    clock.tempo.length === target.length &&
    clock.tempo.every(
      (p, i) =>
        p.tick === target[i].tick &&
        p.bpm === target[i].bpm &&
        !!p.ramp === !!target[i].ramp &&
        p.endBpm === target[i].endBpm,
    )
  )
    return clip
  const source = new TempoMap(clock.tempo)
  const dest = new TempoMap(target)
  const startTick = dest.frameToTick(clip.start)
  const local = (t: number) =>
    Math.max(0, dest.frameToTick(source.exactFrame(clip.startTick + t)) - startTick)
  const lengthTicks = local(clip.lengthTicks)
  check(lengthTicks > 0 && Number.isFinite(lengthTicks), 'MIDI take duration')
  return {
    ...clip,
    startTick,
    lengthTicks,
    controllers: clip.controllers.map((c) => ({ ...c, tick: local(c.tick) })),
    notes: clip.notes.map((n) => {
      const tick = local(n.tick),
        duration = local(n.tick + n.duration) - tick
      check(duration > 0 && Number.isFinite(duration), 'MIDI take note duration')
      return { ...n, tick, duration }
    }),
  }
}
