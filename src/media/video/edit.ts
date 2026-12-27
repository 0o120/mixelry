import { replaceClip } from '../../clip-replace'
import { clamp, findClip, id, moveClip, sliceClip } from '../../domain'
import { RATE, type AudioClip, type Song } from '../../model'
import type { Studio } from '../../studio'
import { controls, interpolate, linkedLength, pictures, sliceStyle, startOf, type Item } from './items'
import { defaultPicture, type PictureClip, type PictureControls, type PictureStyle } from './types'

function standalone(song: Song, key: string) {
  return song.picture?.find((p) => p.id === key)
}
function linked(song: Song, key: string) {
  const item = findClip(song, key)
  if (item?.track.locked) throw new Error('Unlock the audio track to edit its linked picture.')
  if (item?.clip.kind === 'audio' && item.clip.picture) return item.clip
}
export function changeStyle(song: Song, key: string, fn: (style: PictureStyle) => void) {
  const style = standalone(song, key) ?? linked(song, key)?.picture
  if (style) fn(style)
}

export function atKey(style: PictureStyle, frame: number, patch: Partial<PictureControls>) {
  if (!style.keys?.length) Object.assign(style, patch)
  else putKey(style, frame, patch)
}
export function putKey(style: PictureStyle, frame: number, patch: Partial<PictureControls> = {}) {
  const key = { ...interpolate(style, frame), ...patch, frame }
  style.keys = [...(style.keys ?? []).filter((point) => point.frame !== frame), key].sort(
    (a, b) => a.frame - b.frame,
  )
}
export function insertTitle(u: Studio) {
  const key = id()
  const layer = clamp(
    pictures(u.song).reduce((n, item) => Math.max(n, item.layer + 1), 0),
    0,
    1024,
  )
  const start = u.cursor()
  u.edit('Add title', (s) => {
    const picture = (s.picture ??= [])
    picture.push({
      ...defaultPicture,
      kind: 'title',
      id: key,
      layer,
      name: 'Title',
      text: 'Title',
      start,
      offset: 0,
      length: RATE * 3,
      color: '#ffffff',
      size: 0.08,
    })
  })
  return key
}

function slicedAudio(c: AudioClip, start: number, end: number, u: Studio, fresh: boolean) {
  const part = sliceClip(c, { start, end }, u.map, u.project.assets, fresh)
  if (part.kind !== 'audio' || !c.picture) throw new Error('Missing linked sound.')
  part.picture = sliceStyle(c.picture, start - c.start, end - c.start, c.length)
  return part
}

function slice(item: PictureClip, from: number, to: number, fresh: boolean) {
  const trimmed = { ...item, ...sliceStyle(item, from, to, item.length) }
  if (!item.keys?.length) delete trimmed.keys
  trimmed.id = fresh ? id() : item.id
  trimmed.start = item.start + from
  trimmed.length = to - from
  if (trimmed.kind === 'video') trimmed.offset += from
  return trimmed
}

export function cutPicture(u: Studio, item: Item, operation: 'split' | 'in' | 'out') {
  const point = Math.round(u.cursor()) - startOf(item)
  if (point <= 0 || point >= item.length) {
    u.alert('Place the playhead inside the picture to trim or split.')
    return item.id
  }
  if (item.audio && point >= item.audio.length) {
    if (operation === 'out') resizePicture(u, item, point)
    else u.alert('This point is beyond the linked audio. Detach the picture before cutting here.')
    return item.id
  }
  const keepLeft = operation !== 'in',
    keepRight = operation !== 'out'
  let selected = item.id
  u.edit(operation === 'split' ? 'Split picture' : 'Trim picture', (s) => {
    if (item.audio) {
      const { owner } = item
      const track = s.tracks.find((t) => t.id === owner)
      const c = linked(s, item.id)
      if (!track || !c) throw new Error('Linked audio clip is missing.')
      const parts: AudioClip[] = []
      if (keepLeft) parts.push(slicedAudio(c, c.start, c.start + point, u, false))
      if (keepRight) parts.push(slicedAudio(c, c.start + point, c.start + c.length, u, keepLeft))
      selected = parts[parts.length - 1].id
      track.clips.splice(track.clips.indexOf(c), 1, ...parts)
    } else {
      const c = standalone(s, item.id)
      if (!c || !s.picture) throw new Error('Picture is missing.')
      const parts: PictureClip[] = []
      if (keepLeft) parts.push(slice(c, 0, point, false))
      if (keepRight) parts.push(slice(c, point, c.length, keepLeft))
      selected = parts[parts.length - 1].id
      s.picture.splice(s.picture.indexOf(c), 1, ...parts)
    }
  })
  if (item.owner) u.select(item.owner, selected)
  return selected
}

export function shiftPicture(u: Studio, item: Item, start: number) {
  const position = Math.round(clamp(start - item.sync, Math.max(0, -item.sync), 1e12 - item.length))
  u.edit('Move picture', (s) => {
    const c = linked(s, item.id)
    if (c) moveClip(c, position, u.map)
    else {
      const p = standalone(s, item.id)
      if (p) p.start = position
    }
  })
}

export function resizePicture(u: Studio, item: Item, length: number) {
  u.edit('Resize picture', (s) => {
    const c = linked(s, item.id)
    if (c) {
      const source = u.project.assets[c.assetId]
      const limit = Math.round((((source.frames - c.offset) / c.speed) * RATE) / source.rate)
      if (c.reverse || c.warp?.length)
        throw new Error('Use the trim tools to shorten this reversed or warped picture.')
      const available = Number(source.metadata?.pictureDuration)
      const visualLimit = Math.round((available - (c.offset * RATE) / source.rate) / c.speed)
      if (length > visualLimit) throw new Error('Duration exceeds the picture source.')
      if (c.picture && length >= c.length && item.length > c.length) {
        const original = { ...c.picture, durationOffset: undefined }
        const cropped = length < item.length ? sliceStyle(original, 0, length, item.length) : original
        c.picture = { ...cropped, durationOffset: length - c.length }
        return
      }
      if (length > limit) throw new Error('Duration exceeds the linked recording.')
      const next = slicedAudio(c, c.start, c.start + length, u, false)
      if (length > item.length && c.picture) next.picture = { ...c.picture, durationOffset: undefined }
      replaceClip(c, next)
    } else {
      const p = standalone(s, item.id)
      if (!p) return
      if (
        p.kind === 'video' &&
        p.offset + length > Number(u.project.assets[p.assetId].metadata?.pictureDuration)
      )
        throw new Error('Duration exceeds the picture source.')
      if (length < p.length) Object.assign(p, sliceStyle(p, 0, length, p.length))
      p.length = length
    }
  })
}

export function removePicture(u: Studio, item: Item) {
  u.edit('Remove picture', (s) => {
    const c = linked(s, item.id)
    if (c) delete c.picture
    else if (s.picture) s.picture = s.picture.filter((p) => p.id !== item.id)
  })
}

export function duplicatePicture(u: Studio, item: Item) {
  const key = id()
  const length = Math.max(item.length, item.audio?.length ?? 0)
  u.edit('Duplicate picture', (s) => {
    if (item.audio && item.owner) {
      const track = s.tracks.find((t) => t.id === item.owner)
      if (!track || track.locked) throw new Error('Unlock the source track before duplicating.')
      const clip = structuredClone(item.audio)
      clip.id = key
      moveClip(clip, item.start + length, u.map)
      track.clips.push(clip)
    } else {
      const original = u.song.picture?.find((p) => p.id === item.id)
      if (!original) throw new Error('Picture source is missing.')
      const copy = structuredClone(original)
      copy.id = key
      copy.start += copy.length
      s.picture!.push(copy)
    }
  })
  if (item.owner) u.select(item.owner, key)
  u.seekVisible(startOf(item) + length)
  return key
}

export function detachPicture(u: Studio, item: Item) {
  const key = id()
  if (!item.audio) return item.id
  if (item.audio.reverse || item.audio.speed !== 1 || item.audio.warp?.length) {
    u.alert('Return the source to its original speed and direction before detaching.')
    return item.id
  }
  u.edit('Detach picture from audio', (s) => {
    const c = linked(s, item.id)
    if (!c?.picture) throw new Error('No linked picture.')
    const source = u.project.assets[c.assetId]
    const picture = (s.picture ??= [])
    const detached: PictureClip = {
      ...c.picture,
      ...controls(c.picture),
      id: key,
      name: c.name,
      start: c.start,
      length: linkedLength(c),
      kind: 'video',
      assetId: c.assetId,
      offset: Math.round((c.offset * RATE) / source.rate),
    }
    delete detached.durationOffset
    picture.push(detached)
    delete c.picture
  })
  return key
}
