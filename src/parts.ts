import { clamp } from './domain'
import type { MidiClip, Note, Track, Song } from './model'

export type Part = { track: Track; clip: MidiClip }
const OWNER = Symbol('roll-part')
type RollNote = Note & { [OWNER]?: string }

/** Note IDs are clip-local. A view key includes the owning part to avoid
 * collisions when an independent copy retained its original event IDs. */
export const noteKey = (clipId: string, noteId: string) => clipId + '/' + noteId
export function pianoParts(song: Song, selection: string[], primary?: string): Part[] {
  const keys = new Set(selection)
  const selected = new Map<string, Part>()
  for (const track of song.tracks)
    if (track.kind === 'instrument')
      for (const clip of track.clips) {
        if (clip.kind === 'midi' && keys.has(clip.id)) selected.set(clip.id, { track, clip })
      }
  const result: Part[] = []
  const linked = new Set<string>()
  for (const id of primary ? [primary, ...selection.filter((k) => k !== primary)] : selection) {
    const part = selected.get(id)
    if (!part) continue
    selected.delete(id)
    const group = part.clip.group
    if (group && linked.has(group)) continue
    if (group) linked.add(group)
    result.push(part)
  }
  return result
}
export function composePart(parts: Part[]) {
  if (!parts.length) throw Error('Select at least one instrument part.')
  const first = parts[0].clip
  let startTick = Infinity,
    endTick = -Infinity,
    start = Infinity,
    end = 0
  const table = new Map<string, Part>()
  for (const part of parts) {
    const c = part.clip
    table.set(c.id, part)
    startTick = Math.min(startTick, c.startTick)
    start = Math.min(start, c.start)
    endTick = Math.max(endTick, c.startTick + c.lengthTicks)
    end = Math.max(end, c.start + c.length)
  }
  const notes: RollNote[] = []
  for (const { clip: c } of parts) {
    const offset = c.startTick - startTick
    for (const n of c.notes)
      notes.push({ ...n, id: noteKey(c.id, n.id), tick: n.tick + offset, [OWNER]: c.id })
  }
  const offset = first.startTick - startTick
  const combined: MidiClip = {
    ...first,
    start,
    length: end - start,
    startTick,
    lengthTicks: endTick - startTick,
    notes,
    controllers: first.controllers.map((v) => ({ ...v, tick: v.tick + offset })),
  }
  return { combined, table, offset }
}

function equalEvents<T extends object>(a: T[], b: T[]) {
  return (
    a.length === b.length &&
    a.every((row, i) => {
      const other = b[i]
      const keys = Object.keys(row) as (keyof T)[]
      return keys.length === Object.keys(other).length && keys.every((k) => row[k] === other[k])
    })
  )
}

/** Restore events to their exact local ticks. The symbol carrying ownership
 * is removed before any event enters project state. Unchanged parts are not
 * replaced, avoiding spurious linked edits and redundant revisions. */
export function distributePart(view: ReturnType<typeof composePart>) {
  const { combined, table, offset } = view
  const split = new Map<string, Note[]>(),
    ids = new Map<string, string>()
  const prior = new Map<string, Note>()
  for (const [key, part] of table) {
    split.set(key, [])
    for (const n of part.clip.notes) prior.set(noteKey(key, n.id), n)
  }
  for (const raw of combined.notes as RollNote[]) {
    const { [OWNER]: owner = combined.id, ...n } = raw
    const part = table.get(owner)
    if (!part) throw Error('A selected note no longer belongs to an available part.')
    const c = part.clip,
      begin = c.startTick - combined.startTick
    const before = prior.get(n.id)
    if (before) n.id = before.id
    else ids.set(n.id, noteKey(c.id, n.id))
    if (before && before.tick + begin === n.tick) n.tick = before.tick
    else {
      const local = n.tick - begin
      if (!before && (local < -1e-7 || local >= c.lengthTicks))
        throw Error('The target part ends here. Extend it or choose a different part.')
      n.tick = clamp(local, 0, Math.max(0, c.lengthTicks - Math.min(c.lengthTicks, n.duration)))
    }
    if (!before || n.tick !== before.tick || n.duration !== before.duration)
      n.duration = Math.min(n.duration, c.lengthTicks - n.tick)
    if (!(n.duration > 0)) throw Error('Keep each note inside its part.')
    split.get(owner)!.push(n)
  }
  for (const [key, part] of table) {
    const next = split.get(key)!
    if (equalEvents(part.clip.notes, next)) continue
    if (part.track.locked) throw Error('Unlock ' + part.track.name + ' to edit this selection.')
    part.clip.notes = next
  }
  const active = table.get(combined.id)!
  const current = active.clip.controllers
  const controllers = combined.controllers.map((v, i) => {
    const before = current[i]
    if (before && v.tick === before.tick + offset) return { ...v, tick: before.tick }
    if (v.tick < offset || v.tick >= offset + active.clip.lengthTicks)
      throw Error('Draw controllers inside the selected writing part.')
    return { ...v, tick: v.tick - offset }
  })
  if (!equalEvents(current, controllers)) {
    if (active.track.locked) throw Error('Unlock ' + active.track.name + ' to edit its controllers.')
    active.clip.controllers = controllers
  }
  return ids
}
export const partOf = (note: Note) => (note as RollNote)[OWNER]
