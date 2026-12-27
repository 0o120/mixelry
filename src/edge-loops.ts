import { findClip, id, moveClip, sliceClip } from './domain'
import type { Clip, Project, Song } from './model'
import type { TempoMap } from './engine/time'

export type EdgeLoop = {
  track: string
  source: string
  end: number
  link: string
  keys: string[]
  copies: Clip[]
}

/** Each pass is an ordinary clip referencing the same audio. A final
 * partial pass is sliced on the requested boundary and can be edited. */
export function loopParts(
  c: Clip,
  end: number,
  map: TempoMap,
  assets: Project['assets'],
  keys: string[],
  link?: string,
) {
  if (!Number.isSafeInteger(end) || end > 1e12 || end <= c.start + c.length)
    throw Error('Choose a later loop end.')
  // Reject excessive drags before allocating a full gesture’s ID list.
  const limit =
    c.startTick !== undefined && c.lengthTicks !== undefined
      ? map.tickToFrame(c.startTick + 10001 * c.lengthTicks)
      : c.start + 10001 * c.length
  if (end > limit) throw Error('Choose a shorter range for the repetitions.')
  const parts: Clip[] = []
  let next = c.start + c.length
  while (next < end) {
    const index = parts.length
    if (index >= 10000) throw Error('Choose a shorter range for the repetitions.')
    keys[index] ??= id()
    let copy: Clip = { ...c, id: keys[index] }
    if (link) copy.group = link
    else delete copy.group
    if (copy.kind === 'audio') {
      delete copy.take
      if (copy.warp) copy.warp = copy.warp.map((p) => ({ ...p }))
    }
    const tick =
      c.startTick !== undefined && c.lengthTicks !== undefined
        ? c.startTick + (index + 1) * c.lengthTicks
        : undefined
    moveClip(copy, next, map, tick)
    if (copy.start + copy.length > end) {
      copy = sliceClip(copy, { start: next, end }, map, assets, false, false)
      delete copy.group
    }
    if (copy.length < 1 || copy.start !== next) throw Error('Invalid loop boundary.')
    parts.push(copy)
    next += copy.length
  }
  return parts
}
export function planLoop(
  c: Clip,
  track: string,
  end: number,
  map: TempoMap,
  assets: Project['assets'],
  keys: string[] = [],
  link = c.group ?? id(),
): EdgeLoop {
  if (c.kind === 'audio' && c.picture) throw Error('Detach the linked picture before repeating audio.')
  const copies = loopParts(c, end, map, assets, keys, link)
  return { source: c.id, track, end, link, keys: keys.slice(0, copies.length), copies }
}

export function applyLoop(song: Song, loop: EdgeLoop, map: TempoMap, assets: Project['assets']) {
  const ref = findClip(song, loop.source)
  if (!ref || ref.track.locked || ref.track.id !== loop.track) throw Error('The loop source changed.')
  const { track, clip } = ref
  const parts = loopParts(clip, loop.end, map, assets, loop.keys, loop.link)
  if (parts.length !== loop.copies.length)
    throw Error('The repeat timing changed before the edit could finish.')
  if (parts.some((part) => part.group === loop.link)) {
    const i = track.clips.findIndex((v) => v.id === clip.id)
    track.clips[i] = { ...clip, group: loop.link }
  }
  for (const part of parts) track.clips.push(part)
}
export function singleLoopEnd(c: Clip, map: TempoMap) {
  const start = c.start + c.length
  return c.startTick !== undefined && c.lengthTicks !== undefined
    ? Math.max(start + 1, map.tickToFrame(c.startTick + c.lengthTicks * 2))
    : start + c.length
}
