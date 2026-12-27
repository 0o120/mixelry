import { findClip, musicalTick, sliceClip } from './domain'
import { TempoMap } from './engine/time'
import type { AudioClip, Project, Song } from './model'

export type EditEdge = 'slide' | 'left' | 'right'
/** A slide moves the entire middle clip and rolls both adjacent edges.
 * Neighbors are trimmed against original source bounds. An invalid edge
 * rejects the whole compound edit, including any earlier group members. */
export function slide(s: Song, ids: string[], delta: number, edge: EditEdge, assets: Project['assets']) {
  if (!Number.isSafeInteger(delta) || !ids.length)
    throw Error('Select one middle clip and enter a whole number of frames.')
  if (!delta) return
  const map = new TempoMap(s.tempo)
  const touched = new Set<string>()
  const replacements = new Map<string, AudioClip>()
  function check(c: AudioClip) {
    if (c.picture || c.take || c.muted)
      throw Error('Use active dry clips without linked picture or take lanes.')
    if (touched.has(c.id)) throw Error('Select one center per edit group. Adjacent operations overlap.')
    touched.add(c.id)
  }
  function trim(c: AudioClip, start: number, end: number) {
    const n = sliceClip(c, { start, end }, map, assets)
    if (n.kind !== 'audio') throw Error('Use adjacent audio clips.')
    replacements.set(c.id, n)
  }
  for (const key of ids) {
    const item = findClip(s, key)
    if (item?.clip.kind !== 'audio' || item.track.locked)
      throw Error('Select an audio clip on an unlocked track.')
    const { track, clip } = item
    check(clip)
    const start = clip.start,
      end = start + clip.length
    if (edge !== 'right') {
      const earlier = track.clips.filter((c) => !c.muted && c.start + c.length === start)
      const left = earlier[0]
      if (earlier.length !== 1 || left.kind !== 'audio')
        throw Error('The left edge needs one touching audio clip.')
      check(left)
      trim(left, left.start, start + delta)
    }
    if (edge !== 'left') {
      const later = track.clips.filter((c) => !c.muted && c.start === end)
      const right = later[0]
      if (later.length !== 1 || right.kind !== 'audio')
        throw Error('The right edge needs one touching audio clip.')
      check(right)
      trim(right, end + delta, right.start + right.length)
    }
    if (edge === 'slide') {
      const next = { ...clip, start: start + delta }
      if (next.startTick !== undefined) {
        next.startTick = musicalTick(map, next.start)
        next.lengthTicks = musicalTick(map, next.start + next.length) - next.startTick
      }
      replacements.set(key, next)
    } else if (edge === 'left') trim(clip, start + delta, end)
    else trim(clip, start, end + delta)
  }
  for (const t of s.tracks)
    if (t.clips.some((c) => replacements.has(c.id))) t.clips = t.clips.map((c) => replacements.get(c.id) ?? c)
}
