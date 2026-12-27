import type { Asset, Song } from '../../model'

/** Coordinates are relative to the output canvas, centered at 0.5. Time
 * fields are project frames, including keyframes relative to a clip's start. */
export type PictureControls = {
  x: number
  y: number
  zoom: number
  opacity: number
  brightness: number
  saturation: number
}
export type PictureKey = PictureControls & { frame: number }
export type PictureStyle = PictureControls & {
  layer: number
  fit: 'contain' | 'cover'
  transition: 'dissolve' | 'wipe' | 'slide'
  fadeIn: number
  fadeOut: number
  /** Visual duration minus linked sound duration, in project frames. */
  durationOffset?: number
  transitionRange?: { inStart: number; inEnd: number; outStart: number; outEnd: number }
  sync: number
  muted?: boolean
  keys?: PictureKey[]
}
export type PictureClip = PictureStyle & {
  id: string
  name: string
  start: number
  length: number
  offset: number
} & (
    | {
        kind: 'video' | 'still'
        assetId: string
      }
    | {
        kind: 'title'
        text: string
        size: number
        color: string
        background?: string
      }
  )

export const defaultPicture: PictureStyle = {
  layer: 0,
  fit: 'contain',
  transition: 'dissolve',
  fadeIn: 0,
  fadeOut: 0,
  sync: 0,
  x: 0.5,
  y: 0.5,
  zoom: 1,
  opacity: 1,
  brightness: 1,
  saturation: 1,
}

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error('Invalid picture, title or visual keyframe in the project.')
}

function scalar(n: number, min: number, max: number) {
  return Number.isFinite(n) && n >= min && n <= max
}
function integer(n: number, min = 0, max = 1e12) {
  return Number.isSafeInteger(n) && n >= min && n <= max
}
function controls(p: PictureControls) {
  check(p && scalar(p.x, -3, 4) && scalar(p.y, -3, 4))
  check(scalar(p.zoom, 0.01, 16) && scalar(p.opacity, 0, 1))
  check(scalar(p.brightness, 0, 4) && scalar(p.saturation, 0, 4))
}
function style(p: PictureStyle) {
  controls(p)
  check(integer(p.layer, 0, 1024) && (p.fit === 'contain' || p.fit === 'cover'))
  check(['dissolve', 'wipe', 'slide'].includes(p.transition))
  check(integer(p.fadeIn) && integer(p.fadeOut) && integer(p.sync, -1e12))
  check(p.durationOffset === undefined || integer(p.durationOffset, -1e12))
  if (p.transitionRange !== undefined) {
    const r = p.transitionRange
    check(
      !!r &&
        scalar(r.inStart, 0, 1) &&
        scalar(r.inEnd, r.inStart, 1) &&
        scalar(r.outStart, 0, 1) &&
        scalar(r.outEnd, 0, r.outStart),
    )
  }
  check(p.muted === undefined || typeof p.muted === 'boolean')
  if (p.keys !== undefined) {
    check(Array.isArray(p.keys) && p.keys.length <= 100000)
    let previous = -1
    for (const key of p.keys) {
      controls(key)
      check(integer(key.frame) && key.frame > previous)
      previous = key.frame
    }
  }
}

export function validatePictures(song: Song, assets: Record<string, Asset>) {
  const { pictureRate, picture } = song
  if (pictureRate !== undefined) check(scalar(pictureRate, 1, 240))
  const ids = new Set<string>()
  for (const t of song.tracks)
    for (const clip of t.clips) {
      ids.add(clip.id)
      const linked = 'picture' in clip ? clip.picture : undefined
      if (linked !== undefined) {
        check(clip.kind === 'audio' && assets[clip.assetId]?.metadata?.pictureKind === 'video')
        style(linked)
      }
    }
  if (picture === undefined) return
  check(Array.isArray(picture) && picture.length <= 100000)
  for (const clip of picture) {
    style(clip)
    check(typeof clip.id === 'string' && !!clip.id && clip.id.length < 256 && !ids.has(clip.id))
    ids.add(clip.id)
    check(typeof clip.name === 'string' && clip.name.length <= 4096)
    check(integer(clip.start) && integer(clip.length, 1) && integer(clip.offset))
    if (clip.kind === 'title') {
      check(typeof clip.text === 'string' && clip.text.length <= 4096)
      check(scalar(clip.size, 0.01, 0.5) && /^#[0-9a-f]{6}$/i.test(clip.color))
      if (clip.background !== undefined) check(/^#[0-9a-f]{6}$/i.test(clip.background))
    } else {
      check(clip.kind === 'video' || clip.kind === 'still')
      check(typeof clip.assetId === 'string' && Object.hasOwn(assets, clip.assetId))
      check(assets[clip.assetId]?.metadata?.pictureKind === clip.kind)
    }
  }
}
