import { id, midiClip, newTrack } from '../domain'
import { MeterMap, TempoMap } from '../engine/time'
import { RATE, type MidiClip, type Song, type Track } from '../model'
import type { Input, Passage } from './history'

const GAP = 2 * RATE
type Key = {
  track: string
  source: Input
  frame: number
  gate: number
  ring: number
  pitch: number
  channel: number
  velocity: number
  releaseVelocity?: number
  on: number
  off: number
}
type Control = {
  track: string
  source: Input
  frame: number
  channel: number
  cc: number
  value: number
  order: number
}
type Channel = { held: Map<number, Key>; sustain: Set<Key>; down: boolean; track: string; channel: number }
export type Take = {
  passage: Passage
  keys: Key[]
  controls: Control[]
  first: number
  end: number
  closed: number
  released: number
}
export type DraftPart = { track: string; name: string; clip: MidiClip; missing: boolean }
export type Draft = {
  parts: DraftPart[]
  start: number
  end: number
  wraps: number
  notes: number
  controls: number
  sources: Input[]
  truncated: boolean
  playing: boolean
  closed: number
  released: number
}
export type Placement = 'original' | 'cursor'

/** Compile the event stream only on opening the review. Key-up timing and
 * sounding time differ when CC64 is down. Keep the original gate for the
 * MIDI clip, using the sounding interval for phrase and bar boundaries. */
export function performanceTake(passage: Passage): Take | undefined {
  const channels = new Map<string, Channel>()
  const keys: Key[] = [],
    controls: Control[] = []
  let order = 0,
    closed = 0,
    released = 0
  function release(ch: Channel, frame: number) {
    for (const n of ch.sustain) n.ring = Math.max(n.gate, frame)
    ch.sustain.clear()
    ch.down = false
  }
  function finish(ch: Channel, n: Key, frame: number, velocity?: number) {
    n.gate = n.ring = Math.max(n.frame + 1, frame)
    n.off = ++order
    if (velocity !== undefined) n.releaseVelocity = velocity
    if (ch.down) ch.sustain.add(n)
  }
  for (const e of passage.events) {
    const { track, source, frame, message: m, voice } = e
    const lane = m.channel + ':' + track
    let ch = channels.get(lane)
    if (!ch) {
      ch = { held: new Map(), sustain: new Set(), down: false, track, channel: m.channel }
      channels.set(lane, ch)
    }
    if (m.kind === 'note') {
      if (voice === undefined) continue
      if (m.velocity) {
        const n: Key = {
          track,
          source,
          frame,
          channel: m.channel,
          pitch: m.pitch,
          velocity: m.velocity,
          gate: frame + 1,
          ring: frame + 1,
          on: ++order,
          off: 0,
        }
        keys.push(n)
        ch.held.set(voice, n)
      } else {
        const n = ch.held.get(voice)
        if (!n) continue
        finish(ch, n, frame, m.releaseVelocity)
        ch.held.delete(voice)
      }
    } else {
      controls.push({ track, source, frame, cc: m.cc, channel: m.channel, value: m.value, order: ++order })
      if (m.cc === 64) {
        if (m.value >= 64) ch.down = true
        else release(ch, frame)
      } else if (m.cc === 121) release(ch, frame)
      else if (m.cc === 120 || m.cc === 123) {
        for (const n of ch.held.values()) finish(ch, n, frame)
        ch.held.clear()
        if (m.cc === 120) release(ch, frame)
      }
    }
  }
  if (!keys.length) return
  for (const ch of channels.values()) {
    for (const n of ch.held.values()) {
      finish(ch, n, passage.end)
      closed++
    }
    if (ch.down) {
      release(ch, passage.end)
      controls.push({
        track: ch.track,
        source: 'device',
        frame: passage.end,
        cc: 64,
        channel: ch.channel,
        value: 0,
        order: ++order,
      })
      released++
    }
  }
  let first = keys[0].frame,
    end = first
  for (const n of keys) {
    if (n.frame - end >= GAP) first = n.frame
    end = Math.max(end, n.ring)
  }
  // Keep post-release expression in the gesture, without stretching the
  // draft to an unrelated later control change or idle playhead.
  const tail = end + GAP
  for (const e of controls) if (e.frame < tail) end = Math.max(end, e.frame)
  return { passage, keys, controls, first, end, closed, released }
}

function folded(frame: number, p: Passage) {
  const loop = p.loop
  if (!loop || frame < loop.end || loop.end <= loop.start) return frame
  return loop.start + ((frame - loop.end) % (loop.end - loop.start))
}

/** Trailing bars follow the project meter at the performance's end.
 * Preserve the fraction of a measure over meter changes. */
function barStart(map: TempoMap, meter: MeterMap, end: number, count: number) {
  const tick = map.frameToTick(end)
  const { bar } = meter.position(tick)
  if (bar <= count) return 0
  const at = meter.tickAt(bar),
    to = meter.tickAt(bar + 1)
  const first = meter.tickAt(bar - count),
    next = meter.tickAt(bar - count + 1)
  return map.tickToFrame(first + ((next - first) * (tick - at)) / (to - at))
}

function prepareControls(take: Take, from: number, tracks: Set<string>) {
  const prior = new Map<string, Map<number, Control>>()
  const out: Control[] = []
  for (const e of take.controls) {
    if (e.frame > take.end || !tracks.has(e.track)) continue
    if (e.frame >= from) {
      out.push(e)
      continue
    }
    const key = e.channel + ':' + e.track
    let ch = prior.get(key)
    if (!ch) {
      ch = new Map()
      prior.set(key, ch)
    }
    if (e.cc === 121) {
      const program = ch.get(-2)
      ch.clear()
      if (program) ch.set(-2, program)
    } else if (e.cc !== 120 && e.cc !== 123) ch.set(e.cc, e)
  }
  const chased: Control[] = []
  for (const lane of prior.values()) for (const e of lane.values()) chased.push({ ...e, frame: from })
  const list = chased.sort((a, b) => a.order - b.order).concat(out)
  // A pedal may have gone down after the last note, with its eventual up
  // outside the selected tail. Never leave an external receiver latched.
  const pedals = new Map<string, Control>()
  for (const e of list) {
    const key = e.channel + ':' + e.track
    if (e.cc === 64 || e.cc === 66) {
      const id = e.cc + ':' + key
      if (e.value >= 64) pedals.set(id, e)
      else pedals.delete(id)
    } else if (e.cc === 121) {
      pedals.delete('64:' + key)
      pedals.delete('66:' + key)
    }
  }
  for (const e of pedals.values())
    list.push({ ...e, frame: take.end, value: 0, order: 100_000 + list.length })
  return list
}

/** Zero bars chooses the last uninterrupted phrase. Convert unrolled
 * frame times into destination ticks at both ends of every note, leaving
 * the song's existing tempo and meter untouched. */
export function preparePhrase(
  take: Take,
  song: Song,
  bars: number,
  placement: Placement,
  cursor: number,
): Draft {
  if (!Number.isInteger(bars) || bars < 0 || bars > 64)
    throw Error('Choose one to 64 bars or the last phrase.')
  const { passage, end } = take
  const map = new TempoMap(song.tempo)
  const from = bars
    ? Math.max(passage.events[0].frame, barStart(map, new MeterMap(song.meters), end, bars))
    : take.first
  const keys = take.keys.filter((n) => n.frame < end && n.ring > from)
  if (!keys.length) throw Error('No notes in this range. Choose a longer range or the last phrase.')
  const first = placement === 'cursor' ? cursor : passage.playing ? folded(from, passage) : passage.origin
  const stop = first + end - from
  if (!Number.isSafeInteger(first) || first < 0 || stop > 1e12 || stop <= first)
    throw Error('Move the playhead to an earlier position and retry.')
  const startTick = map.frameToTick(first)
  const tick = (frame: number) => map.frameToTick(first + frame - from) - startTick
  const len = tick(end)
  const parts = new Map<string, DraftPart>()
  const sources = new Set<Input>()
  const tracks = new Map(song.tracks.map((t) => [t.id, t]))
  for (const note of keys) {
    let part = parts.get(note.track)
    if (!part) {
      const owner = tracks.get(note.track)
      const missing = !owner || owner.kind !== 'instrument' || !!owner.locked || !!owner.frozen
      const clip = midiClip(song, first, 'Recovered phrase')
      clip.length = stop - first
      clip.startTick = startTick
      clip.lengthTicks = len
      part = { track: note.track, name: owner?.name ?? 'Missing instrument', clip, missing }
      parts.set(note.track, part)
    }
    const begin = Math.max(from, note.frame)
    const release = Math.max(begin + 1, Math.min(note.gate, end))
    const at = tick(begin)
    part.clip.notes.push({
      id: id(),
      tick: at,
      duration: Math.max(1e-6, tick(release) - at),
      pitch: note.pitch,
      channel: note.channel,
      velocity: note.velocity,
      smfOn: note.on,
      smfOff: note.off,
      ...(note.releaseVelocity !== undefined ? { releaseVelocity: note.releaseVelocity } : {}),
    })
    sources.add(note.source)
  }
  const controls = prepareControls(take, from, new Set(parts.keys()))
  for (const e of controls) {
    parts.get(e.track)!.clip.controllers.push({
      cc: e.cc,
      channel: e.channel,
      value: e.value,
      tick: tick(e.frame),
      smfOrder: e.order,
    })
    sources.add(e.source)
  }
  const loop = passage.loop
  const passes = (frame: number) =>
    !loop || frame < loop.end || loop.end <= loop.start
      ? 0
      : 1 + Math.floor((frame - loop.end) / (loop.end - loop.start))
  return {
    parts: [...parts.values()],
    start: first,
    end: stop,
    wraps: passes(end) - passes(from),
    notes: keys.length,
    controls: controls.length,
    sources: [...sources],
    truncated: passage.truncated,
    playing: passage.playing,
    closed: take.closed,
    released: take.released,
  }
}

export function phrasePlans(song: Song, draft: Draft, fresh: boolean) {
  if (!fresh && draft.parts.some((p) => p.missing))
    throw Error('Choose new instrument tracks or unlock the original destinations.')
  const tracks = song.tracks.slice()
  const targets: Track[] = []
  for (const p of draft.parts) {
    if (fresh) {
      const track = newTrack('instrument', 'Recovered · ' + p.name.slice(0, 120), tracks.length)
      const source = song.tracks.find((t) => t.id === p.track)?.instrument
      if (source) {
        const instrument = structuredClone(source)
        function detach(inst: typeof instrument) {
          delete inst.outputs
          for (const layer of inst.layers ?? []) detach(layer)
        }
        detach(instrument)
        track.instrument = instrument
      }
      track.clips.push(p.clip)
      tracks.push(track)
      targets.push(track)
    } else {
      const index = tracks.findIndex((t) => t.id === p.track)
      const track = tracks[index]
      if (!track || track.kind !== 'instrument' || track.locked || track.frozen)
        throw Error('The instrument destination changed.')
      const edited = { ...track, clips: [...track.clips, p.clip] }
      tracks[index] = edited
      targets.push(edited)
    }
  }
  const mix: Song = { ...song, tracks }
  const additions = new Map(targets.map((t) => [t.id, t.clips.at(-1)!]))
  const solo: Song = {
    ...mix,
    tracks: tracks.map((t) => {
      const clip = additions.get(t.id)
      return { ...t, muted: false, solo: false, clips: clip ? [clip] : [] }
    }),
  }
  return { mix, solo, targets }
}
