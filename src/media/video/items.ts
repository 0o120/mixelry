import { sourceAt } from '../../engine/pages'
import { RATE, type Asset, type AudioClip, type Song } from '../../model'
import type { PictureClip, PictureControls, PictureStyle } from './types'

export type Item = PictureClip & { audio?: AudioClip; owner?: string; locked?: boolean }
export function linkedLength(clip: AudioClip) {
  return Math.max(0, clip.length + (clip.picture?.durationOffset ?? 0))
}
/** Duration from sound start through the last of sound or linked picture. */
export function linkedExtent(clip: AudioClip) {
  const n = linkedLength(clip)
  return n && clip.picture ? Math.max(clip.length, n + clip.picture.sync) : clip.length
}
export function pictures(song: Song): Item[] {
  const items: Item[] = [...(song.picture ?? [])]
  for (const track of song.tracks) {
    for (const clip of track.clips) {
      if (clip.kind !== 'audio' || !clip.picture) continue
      const length = linkedLength(clip)
      if (!length) continue
      items.push({
        ...clip.picture,
        id: clip.id,
        name: clip.name,
        start: clip.start,
        length,
        kind: 'video',
        assetId: clip.assetId,
        offset: 0,
        audio: clip,
        owner: track.id,
        locked: track.locked,
      })
    }
  }
  return items.sort((a, b) => a.layer - b.layer || startOf(a) - startOf(b))
}
export const startOf = (p: PictureClip) => p.start + p.sync
export const endOf = (p: PictureClip) => startOf(p) + p.length
export function pictureTime(item: Item, asset: Asset, frame: number) {
  const relative = frame - startOf(item)
  const local = item.audio
    ? sourceAt(item.audio, relative, asset.rate / RATE) / asset.rate
    : (item.offset + relative) / RATE
  return Math.max(0, Number(asset.metadata?.videoStart ?? 0)) + Math.max(0, local)
}
/** A frame belongs to the export only if its rounded 48 kHz presentation
 * sample is inside the half-open range. Avoid a sliver at fractional rates. */
export function pictureCount(samples: number, fps: number) {
  if (!Number.isSafeInteger(samples) || samples <= 0 || !Number.isFinite(fps) || fps <= 0) return 0
  const estimate = Math.max(1, Math.ceil(((samples - 0.5) * fps) / RATE))
  if (Math.round((estimate * RATE) / fps) < samples) return estimate + 1
  if (Math.round(((estimate - 1) * RATE) / fps) >= samples) return estimate - 1
  return estimate
}
export function timecode(frame: number, fps: number) {
  const index = Math.max(0, Math.floor((frame * fps) / RATE + (0.5 * fps) / RATE))
  const modulus = Math.max(1, Math.round(fps))
  const seconds = Math.floor(index / modulus)
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60, index % modulus]
    .map((v) => String(v).padStart(2, '0'))
    .join(':')
}
export function steppedFrame(frame: number, fps: number, direction: number) {
  const target = Math.round((frame * fps) / RATE) + direction
  return Math.max(0, Math.round((target * RATE) / fps))
}
export function controls(p: PictureControls): PictureControls {
  return {
    x: p.x,
    y: p.y,
    zoom: p.zoom,
    opacity: p.opacity,
    brightness: p.brightness,
    saturation: p.saturation,
  }
}
export function interpolate(style: PictureStyle, t: number): PictureControls {
  const keys = style.keys
  if (!keys?.length) return controls(style)
  let lo = -1,
    hi = keys.length
  while (hi - lo > 1) {
    const mid = (lo + hi) >>> 1
    if (keys[mid].frame <= t) lo = mid
    else hi = mid
  }
  const a = lo >= 0 ? keys[lo] : style
  const b = keys[hi]
  if (!b) return controls(a)
  const start = lo >= 0 ? keys[lo].frame : 0
  const r = Math.max(0, Math.min(1, (t - start) / (b.frame - start || 1)))
  return {
    x: a.x + (b.x - a.x) * r,
    y: a.y + (b.y - a.y) * r,
    zoom: a.zoom + (b.zoom - a.zoom) * r,
    opacity: a.opacity + (b.opacity - a.opacity) * r,
    brightness: a.brightness + (b.brightness - a.brightness) * r,
    saturation: a.saturation + (b.saturation - a.saturation) * r,
  }
}
function phase(style: PictureStyle, t: number, length: number, enter: boolean) {
  const width = enter ? style.fadeIn : style.fadeOut
  const from = enter ? t : length - t
  if (width <= 0 || from > width) return 1
  const values = style.transitionRange
  const low = enter ? (values?.inStart ?? 0) : (values?.outEnd ?? 0)
  const high = enter ? (values?.inEnd ?? 1) : (values?.outStart ?? 1)
  return low + (high - low) * Math.max(0, Math.min(1, from / width))
}
export function setFade(style: PictureStyle, enter: boolean, samples: number) {
  const range = style.transitionRange
  if (enter) {
    style.fadeIn = samples
    if (range) {
      range.inStart = 0
      range.inEnd = 1
    }
  } else {
    style.fadeOut = samples
    if (range) {
      range.outStart = 1
      range.outEnd = 0
    }
  }
}
export function transition(p: PictureClip, t: number) {
  if (p.muted || t < 0 || t >= p.length) return 0
  return Math.min(phase(p, t, p.length, true), phase(p, t, p.length, false))
}

export function sliceStyle(
  style: PictureStyle,
  from: number,
  to: number,
  originalLength: number,
): PictureStyle {
  const length = Math.max(0, originalLength + (style.durationOffset ?? 0))
  const end = to === originalLength ? length : Math.min(length, to)
  const span = Math.max(0, end - from)
  const durationOffset = span - (to - from)
  const trimmed: PictureStyle = {
    ...interpolate(style, from),
    layer: style.layer,
    fit: style.fit,
    sync: style.sync,
    transition: style.transition,
    fadeIn: Math.max(0, Math.min(span, style.fadeIn - from)),
    fadeOut: Math.max(0, Math.min(span, style.fadeOut - (length - end))),
    ...(durationOffset ? { durationOffset } : {}),
  }
  const inStart = trimmed.fadeIn ? phase(style, from, length, true) : 0
  const inEnd = trimmed.fadeIn ? phase(style, from + trimmed.fadeIn, length, true) : 1
  const outStart = trimmed.fadeOut ? phase(style, end - trimmed.fadeOut, length, false) : 1
  const outEnd = trimmed.fadeOut ? phase(style, end, length, false) : 0
  if (style.transitionRange || inStart !== 0 || inEnd !== 1 || outStart !== 1 || outEnd !== 0)
    trimmed.transitionRange = { inStart, inEnd, outStart, outEnd }
  if (style.muted !== undefined) trimmed.muted = style.muted
  if (style.keys?.length) {
    trimmed.keys = style.keys
      .filter((key) => key.frame > from && key.frame < end)
      .map((key) => ({ ...key, frame: key.frame - from }))
    if (span && style.keys.some((key) => key.frame >= end))
      trimmed.keys.push({ frame: span, ...interpolate(style, end) })
  }
  return trimmed
}
