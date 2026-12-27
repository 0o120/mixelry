import { clamp, mapSource } from './domain'
import { RATE, type AudioClip, type Asset } from './model'

export type HandleSide = 'before' | 'after'
export type NewAudio = {
  side: HandleSide
  startNative: number
  endNative: number
  frames: number
}
export type RetainedAudio = {
  phase: number
  total: number
  reuse: { start: number; end: number }
  additions: NewAudio[]
}

const aligned = (x: number) => (Math.abs(x - Math.round(x)) < 1e-7 ? Math.round(x) : x)

/** Project → prior print → original. An extension has contiguous native
 * sample coordinates. Preserve the overlap exactly, including prior hidden
 * material, rather than recalculating its spectral phase from a new origin. */
export function handlePlan(
  clip: AudioClip,
  view: AudioClip,
  original: Asset,
  render: Asset,
): RetainedAudio | undefined {
  const r = clip.stretchSource
  if (
    !r ||
    r.rendered !== render.id ||
    r.assetId !== original.id ||
    original.rate !== render.rate ||
    clip.speed !== 1 ||
    clip.warp?.length
  )
    return
  const rate = render.rate
  const low = clip.reverse ? clip.start + clip.length - view.start - view.length : view.start - clip.start
  const start = aligned(clip.offset + (low * rate) / RATE)
  const frame = Math.floor(start)
  const phase = start - frame
  const total = Math.max(1, Math.round(phase + (view.length * rate) / RATE))
  const end = frame + total
  const reuse = { start: Math.max(0, frame), end: Math.min(render.frames, end) }
  if (reuse.end <= reuse.start) return
  const base = { ...clip, offset: r.offset, speed: r.speed, length: r.length, warp: r.warp }
  const at = (c: AudioClip, frame: number) => clamp(Math.round(mapSource(c, rate, frame)), 0, original.frames)
  const additions: NewAudio[] = []
  function include(side: HandleSide, from: number, to: number, frames: number) {
    if (frames <= 0) return
    // A sub-sample drag can uncover fewer than one native input sample.
    // Select the nearest adjoining sample, retaining the inside endpoint.
    const before = side === 'before'
    const count = clamp(to - from, Math.ceil(frames / 16), frames * 16)
    if (before) {
      from = Math.max(0, to - count)
      if (from === to) to = Math.min(to + 1, original.frames)
    } else {
      to = Math.min(original.frames, from + count)
      if (from === to) from = Math.max(0, from - 1)
    }
    additions.push({ side, startNative: from, endNative: to, frames })
  }
  include('before', at(view, 0), at(base, 0), -frame)
  include('after', at(base, base.length), at(view, view.length), end - render.frames)
  if (additions.reduce((sum, v) => sum + v.frames, reuse.end - reuse.start) !== total)
    throw Error('Invalid extension coverage.')
  return { phase, total, reuse, additions }
}

/** The DSP accepts up to 16×. A fractional source cut near absolute
 * zero can round outwards by part of one native frame, e.g. 1.4 frames
 * before an existing interval become a 22-frame output handle. */
export function handleAudioLength(addition: NewAudio) {
  const count = addition.endNative - addition.startNative
  const supported = Math.min(addition.frames, count * 16)
  if (supported < 1 || addition.frames - supported > 32)
    throw Error('The trim exceeds the original audio range.')
  return supported
}
