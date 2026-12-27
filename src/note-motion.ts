import { clamp, id } from './domain'
import { partOf, type Part } from './parts'
import { clearSmfNoteTiming } from './smf'
import type { MidiClip, Note } from './model'

/** Clamp one gesture for the complete selection. A note may not be
 * silently pushed past its own part even when editing several together. */
export function noteMotion(
  clip: MidiClip,
  ids: string[],
  rows: number[],
  owners: Map<string, Part> | undefined,
  copy = false,
) {
  const selected = new Set(ids)
  const used = clip.notes.filter((n) => selected.has(n.id))
  let left = -Infinity,
    right = Infinity,
    up = -Infinity,
    down = Infinity,
    shorten = -Infinity,
    extend = Infinity
  const copies = new Map<string, string>()
  for (const n of used) {
    const parent = owners?.get(partOf(n) ?? '')
    if (parent?.track.locked) throw Error('Unlock ' + parent.track.name + ' before moving these notes.')
    const start = parent ? parent.clip.startTick - clip.startTick : 0
    const end = start + (parent?.clip.lengthTicks ?? clip.lengthTicks)
    const remaining = Math.max(0, end - n.tick - n.duration)
    left = Math.max(left, start - n.tick)
    right = Math.min(right, remaining)
    shorten = Math.max(shorten, Math.min(n.duration, 1) - n.duration)
    extend = Math.min(extend, remaining)
    const row = rows.indexOf(n.pitch)
    if (row >= 0) {
      up = Math.max(up, -row)
      down = Math.min(down, rows.length - 1 - row)
    }
    if (copy) copies.set(n.id, id())
  }
  const result = ids.map((key) => copies.get(key) ?? key)
  function apply(draft: MidiClip, dx: number, dy: number, resize: boolean, pitch: (n: number) => number) {
    const amount = resize ? clamp(dx, shorten, extend) : clamp(dx, left, right)
    const y = resize ? 0 : clamp(dy, up, down)
    if (!amount && !y) return ids
    const fresh: Note[] = []
    for (const n of draft.notes) {
      if (!selected.has(n.id)) continue
      const row = rows.indexOf(n.pitch)
      const p = y && row !== -1 ? pitch(rows[row + y]) : n.pitch
      if (!amount && p === n.pitch) continue
      const v = copy ? { ...n, id: copies.get(n.id)! } : n
      if (resize) v.duration += amount
      else {
        v.tick += amount
        v.pitch = p
      }
      clearSmfNoteTiming(v)
      if (copy) fresh.push(v)
    }
    if (!copy) return ids
    for (const v of fresh) draft.notes.push(v)
    return fresh.length === used.length ? result : fresh.length ? fresh.map((v) => v.id) : ids
  }
  return apply
}

export function adjacentNote(clip: MidiClip, key: string | undefined, direction: number, pitches: number[]) {
  let candidate: Note | undefined
  const source = key ? clip.notes.find((n) => n.id === key) : undefined
  function cmp(a: Note, b: Note) {
    return a.tick - b.tick || a.pitch - b.pitch || a.id.localeCompare(b.id)
  }
  for (const n of clip.notes) {
    if (!pitches.includes(n.pitch)) continue
    if (source && cmp(n, source) * direction <= 0) continue
    if (!candidate || cmp(n, candidate) * direction < 0) candidate = n
  }
  return candidate
}
