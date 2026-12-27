import { clipSelection, id, moveClip, splitAt, update } from './domain'
import { visibleClip, visibleTrack } from './folders'
import { retainPasses } from './takes'
import type { TempoMap } from './engine/time'
import type { Project, Song } from './model'

/** A pure edit that can run on the temporary monitor immediately and
 * replay on real assets after an earlier stretch has finished. */
export type QueuedEdit = {
  label: string
  ids: string[]
  descendants: Map<string, string>
  apply: (s: Song, assets: Project['assets']) => boolean
}
export function splitIntent(song: Song, selected: string[], frame: number, preflight?: Project['assets']) {
  const ids: string[] = []
  const chosen = new Set(selected)
  const descendants = new Map<string, string>()
  const originals = new Map<string, string>()
  for (const t of song.tracks) {
    if (t.locked || (!chosen.size && !visibleTrack(song, t))) continue
    for (const c of t.clips) {
      if (
        (chosen.size && !chosen.has(c.id)) ||
        !visibleClip(c) ||
        c.start >= frame ||
        frame >= c.start + c.length
      )
        continue
      ids.push(c.id)
      descendants.set(c.id, id())
      if (c.kind === 'audio' && c.take?.index) originals.set(c.id, id())
    }
  }
  if (!ids.length) return
  const op: QueuedEdit = {
    label: 'Split clips',
    ids,
    descendants,
    apply: (s, active) => {
      if (originals.size)
        for (const track of s.tracks)
          if (track.clips.some((c) => originals.has(c.id))) retainPasses(track, originals)
      const added = splitAt(s, ids, frame, active, descendants)
      if (added.length !== ids.length) throw Error('Some of the clips could not be split.')
      return true
    },
  }
  // A pending print must support the proposed cuts on the monitor
  // immediately. Both passes use the same clip IDs when replayed.
  if (preflight)
    update(song, (d) => {
      op.apply(d, preflight)
    })
  return op
}
export function nudgeIntent(selected: string[], delta: number, map: TempoMap): QueuedEdit {
  return {
    label: 'Nudge clips',
    ids: selected,
    descendants: new Map(),
    apply: (s) => {
      const entries = clipSelection(s, selected)
      if (entries.length !== selected.length || entries.some((r) => r.track.locked)) return false
      for (const { clip } of entries) moveClip(clip, clip.start + delta, map)
      return true
    },
  }
}
