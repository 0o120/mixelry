import { copyClips } from './alternates'
import { clipSelection, moveClip } from './domain'
import { arrangeRows } from './folders'
import type { TempoMap } from './engine/time'
import type { Clip, Song } from './model'

/** Resolve the complete transfer against the visible arrangement, before
 * mutating any track. A locked or incompatible row blocks the whole move. */
export function clipTransfer(song: Song, ids: string[], trackId: string, map: TempoMap, copy = false) {
  const entries = clipSelection(song, ids)
  const rows = arrangeRows(song, 96).items.map(({ t }) => t)
  const positions = new Map(rows.map((t, i) => [t.id, i]))
  const anchor = positions.get(trackId)
  const fresh = copy ? copyClips(entries.map((o) => o.clip)) : undefined
  const selected = fresh?.map((c) => c.id) ?? ids
  function transfer(s: Song, amount: number, dest = trackId) {
    const target = positions.get(dest)
    if (target === undefined || anchor === undefined || entries.length !== ids.length) return false
    const shift = target - anchor
    if (!amount && !shift) return false
    const destinations = new Map<string, string>()
    for (const { track, clip } of entries) {
      if (track.locked || clip.start + amount < 0 || clip.start + amount + clip.length > 1e12) return false
      if (!shift) continue
      const from = positions.get(track.id)
      if (from === undefined) return false
      const to = rows[from + shift]
      if (!to || to.kind !== track.kind || to.locked || to.frozen) return false
      destinations.set(track.id, to.id)
    }
    const tracks = new Map(s.tracks.map((t) => [t.id, t]))
    const current = clipSelection(s, ids)
    if (
      current.length !== ids.length ||
      current.some((r, i) => r.track.locked || r.track.id !== entries[i].track.id)
    )
      return false
    for (const [key, destination] of destinations) {
      const t = tracks.get(destination)
      if (!t || t.locked || t.frozen || t.kind !== tracks.get(key)?.kind) return false
    }
    if (shift && !fresh) {
      const removing = new Set(ids)
      for (const key of destinations.keys()) {
        const source = tracks.get(key)!
        source.clips = source.clips.filter((c) => !removing.has(c.id))
      }
    }
    for (const [i, { clip, track }] of current.entries()) {
      // Copy identity is stable across preview frames. Never mutate a prior
      // preview's frozen anchors when a musical move rescales a waveform.
      // The monitor and committed source can have different asset IDs.
      // Copy the current source, reusing only the reserved new identities.
      const copy = fresh?.[i]
      const next: Clip = copy ? { ...clip, id: copy.id } : clip
      if (copy) {
        delete next.group
        if (next.kind === 'audio' && copy.kind === 'audio' && copy.take) next.take = { ...copy.take }
      }
      if (amount) {
        if (fresh && next.kind === 'audio' && next.warp) next.warp = next.warp.map((p) => ({ ...p }))
        moveClip(next, clip.start + amount, map)
      }
      if (shift || fresh) tracks.get(destinations.get(track.id) ?? track.id)!.clips.push(next)
    }
    return true
  }
  function adjacent(dir: number) {
    return anchor === undefined ? undefined : rows[anchor + dir]?.id
  }
  const descendants = fresh
    ? new Map(entries.map((v, i) => [v.clip.id, fresh[i].id]))
    : new Map<string, string>()
  return { transfer, selected, adjacent, descendants }
}
