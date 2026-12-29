import type { Controller, MidiClip, MidiInput, Note, Song, Track } from '../model'
import { PPQ } from '../model'
import { realizeNoteChains } from '../groove/realize'
import { realizeHarmony } from '../harmony/resolve'
import { realizeTechniques } from '../articulations/resolve'
import { validateGrooves } from '../groove/state'
import { bound } from './math'

export const GENERATED_EVENTS = 262144
export const GENERATED_CLIPS = 32768
const MAX_WORK = 16000000
type Budget = { events: number; clips: number; operations: number }
export type Generator = NonNullable<MidiInput['generator']>

function validate(input: MidiInput) {
  const valid = (value: number | undefined, min: number, max: number, integer = false) =>
    value === undefined ||
    (Number.isFinite(value) && value >= min && value <= max && (!integer || Number.isInteger(value)))
  if (
    !input ||
    !input.trackId ||
    !Number.isInteger(input.transpose) ||
    !Number.isFinite(input.velocity) ||
    !valid(input.transpose, -127, 127) ||
    !valid(input.velocity, 0, 2) ||
    !valid(input.channel, 0, 15, true)
  ) {
    throw new Error('Invalid MIDI source, transposition, velocity multiplier or channel.')
  }
  const g = input.generator
  if (
    g &&
    (!['up', 'down', 'bounce', 'echo', 'chord'].includes(g.mode) ||
      !valid(g.stepTicks, 1, PPQ * 256) ||
      !valid(g.gate, 0.001, 1) ||
      !valid(g.octaves, 1, 4, true) ||
      !valid(g.repeats, 1, 16, true) ||
      !valid(g.decay, 0, 1) ||
      (g.intervals !== undefined &&
        (!Array.isArray(g.intervals) ||
          g.intervals.length > 16 ||
          g.intervals.some((i) => !Number.isInteger(i) || Math.abs(i) > 127))))
  ) {
    throw new Error('Invalid MIDI generator settings.')
  }
}

/** Directed MIDI routes are separate from the audio graph. The fader or
 * mute state of a source need not leak into a downstream instrument. */
export function midiOrder(song: Song) {
  const byId = new Map(song.tracks.map((t) => [t.id, t]))
  const targets = new Map<string, Track[]>()
  const order: Track[] = []
  if (song.master.midiInput) throw new Error('The master cannot receive note events.')
  for (const track of song.tracks) {
    const input = track.midiInput
    if (!input) {
      order.push(track)
      continue
    }
    validate(input)
    const source = byId.get(input.trackId)
    if (track.kind !== 'instrument' || source?.kind !== 'instrument')
      throw new Error('MIDI routing requires two available instrument tracks.')
    const list = targets.get(source.id) ?? []
    list.push(track)
    targets.set(source.id, list)
  }
  for (let i = 0; i < order.length; i++) {
    const downstream = targets.get(order[i].id)
    if (downstream) for (const t of downstream) order.push(t)
  }
  if (order.length !== song.tracks.length) throw new Error('MIDI feedback would create a routing cycle.')
  return { byId, order, targets }
}
export function validateMidiRoutes(song: Song): void {
  if (song.grooves || song.tracks.some((t) => t.clips.some((c) => c.kind === 'midi' && c.noteChain)))
    validateGrooves(song)
  if (song.master.midiInput || song.tracks.some((t) => t.midiInput)) midiOrder(song)
}

export function arpIndex(index: number, size: number, mode: Generator['mode']) {
  if (size <= 1) return 0
  if (mode === 'down') return size - 1 - (index % size)
  if (mode === 'bounce') {
    const t = index % (2 * size - 2)
    return t < size ? t : 2 * size - 2 - t
  }
  return index % size
}
export function velocityFor(value: number, scale: number) {
  if (scale <= 0 || value <= 0) return 0
  return Math.round(bound(value * scale, 1, 127))
}

function limit(budget: Budget, cost: number) {
  budget.operations += cost
  if (budget.operations > MAX_WORK || budget.events > GENERATED_EVENTS || budget.clips > GENERATED_CLIPS) {
    throw new Error(
      'This MIDI route expands too many events. Shorten the pattern, simplify the generator or print an earlier link.',
    )
  }
}

function generate(c: MidiClip, input: MidiInput, label: string, budget: Budget): MidiClip {
  const channel = input.channel,
    g = input.generator
  const controllers: Controller[] = []
  const notes: Note[] = []
  const source: Note[] = []
  const arp = g?.mode === 'up' || g?.mode === 'down' || g?.mode === 'bounce'
  for (const e of c.controllers) {
    if (channel !== undefined && e.channel !== channel) continue
    if (arp && e.cc === 64) continue
    const cc = e.cc >= 128 && e.cc <= 255 ? e.cc + input.transpose : e.cc
    if (e.cc >= 128 && (cc < 128 || cc > 255)) continue
    controllers.push({ ...e, cc })
    budget.events++
    limit(budget, 1)
  }
  const note = (n: Note, tick: number, duration: number, pitch: number, velocity: number, keepId = false) => {
    const clipped = Math.min(duration, c.lengthTicks - tick)
    if (pitch < 0 || pitch > 127 || clipped <= 0 || velocity < 1) return
    budget.events++
    limit(budget, 1)
    notes.push({
      ...n,
      id: keepId ? n.id : 'event-' + notes.length + '-' + n.id.slice(-96),
      tick,
      duration: clipped,
      pitch,
      velocity,
    })
  }
  for (const n of c.notes) {
    if ((channel !== undefined && channel !== (n.channel ?? 0)) || n.tick >= c.lengthTicks) continue
    const pitch = n.pitch + input.transpose
    const velocity = velocityFor(n.velocity, input.velocity)
    if (pitch < 0 || pitch > 127 || !velocity) continue
    if (arp) {
      source.push({ ...n, velocity, pitch })
      limit(budget, 1)
      continue
    }
    note(n, n.tick, n.duration, pitch, velocity, !g)
    if (g?.mode === 'chord') {
      for (const interval of new Set(g.intervals ?? [4, 7])) {
        if (interval) note(n, n.tick, n.duration, pitch + interval, velocity)
      }
    } else if (g?.mode === 'echo') {
      const step = g.stepTicks ?? PPQ / 4
      for (let j = 1; j <= (g.repeats ?? 3); j++) {
        const tick = n.tick + step * j
        if (tick >= c.lengthTicks) break
        const level = Math.round(velocity * (g.decay ?? 0.65) ** j)
        if (!level) break
        note(n, tick, n.duration, pitch, level)
      }
    }
  }
  if (arp && g && source.length) {
    source.sort((a, b) => a.tick - b.tick || a.pitch - b.pitch)
    const step = g.stepTicks ?? PPQ / 4,
      gate = g.gate ?? 0.8,
      octaves = g.octaves ?? 1
    let active: Note[] = []
    let cursor = 0,
      index = 0,
      first = source[0].tick
    while (cursor < source.length || active.length) {
      let tick = first + step * index
      if (
        cursor < source.length &&
        source[cursor].tick < tick &&
        active.every((note) => note.tick + note.duration < source[cursor].tick)
      ) {
        tick = first = source[cursor].tick
        index = 0
      }
      if (tick >= c.lengthTicks) break
      active = active.filter((n) => n.tick + n.duration > tick)
      let added = false
      while (cursor < source.length && source[cursor].tick <= tick) {
        const item = source[cursor++]
        if (item.tick + item.duration > tick) {
          active.push(item)
          added = true
        }
      }
      if (!active.length) {
        if (cursor >= source.length) break
        first = source[cursor].tick
        index = 0
        continue
      }
      limit(budget, active.length)
      if (added) active.sort((a, b) => a.pitch - b.pitch)
      const rank = arpIndex(index, active.length * octaves, g.mode)
      const selected = active[rank % active.length]
      const pitch = selected.pitch + 12 * Math.floor(rank / active.length)
      const duration = Math.min(step * gate, selected.tick + selected.duration - tick)
      note(selected, tick, duration, pitch, selected.velocity)
      index++
    }
  }
  notes.sort((a, b) => a.tick - b.tick || a.pitch - b.pitch)
  controllers.sort((a, b) => a.tick - b.tick)
  return { ...c, id: label, notes, controllers }
}

function realize(song: Song) {
  const order = midiOrder(song)
  const generated = new Map<string, MidiClip[]>()
  const budget: Budget = { clips: 0, events: 0, operations: 0 }
  const ids = new Set(song.tracks.flatMap((track) => track.clips.map((clip) => clip.id)))
  for (const t of order.order) {
    const input = t.midiInput
    if (!input) continue
    const parent = order.byId.get(input.trackId)!
    const items: MidiClip[] = []
    const local = parent.clips.filter((clip): clip is MidiClip => clip.kind === 'midi' && !clip.muted)
    for (const clip of [...local, ...(generated.get(parent.id) ?? [])]) {
      budget.clips++
      limit(budget, 1)
      let label = 'link-' + budget.clips + '-' + clip.id.slice(-96)
      while (ids.has(label)) label += '-'
      ids.add(label)
      const next = generate(clip, input, label, budget)
      if (next.notes.length || next.controllers.length) items.push(next)
    }
    generated.set(
      t.id,
      items.sort((a, b) => a.start - b.start),
    )
  }
  return generated
}

/** Incoming clips only. Preserve the destination's existing local clips. */
export function routedClips(song: Song, trackId: string): MidiClip[] {
  return realize(realizeHarmony(realizeNoteChains(song))).get(trackId) ?? []
}
/** Resolve all links once for SMF writing, offline rendering or inspection.
 * The input session and original MIDI performances remain unchanged. */
export function expandMidiRoutes(song: Song, mode: 'software' | 'plain' | 'bake' = 'software'): Song {
  song = realizeHarmony(realizeNoteChains(song))
  if (song.tracks.some((track) => track.midiInput)) {
    const generated = realize(song)
    song = {
      ...song,
      tracks: song.tracks.map((track) => {
        const input = generated.get(track.id)
        if (!input) return track
        const { midiInput: _route, ...rest } = track
        return { ...rest, clips: [...track.clips, ...input].sort((a, b) => a.start - b.start) }
      }),
    }
  }
  return mode === 'plain' ? song : realizeTechniques(song, mode)
}
