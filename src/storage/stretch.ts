import { RATE, type Asset, type AudioClip } from '../model'

type Mapping = Pick<AudioClip, 'length' | 'offset' | 'speed' | 'warp'>
type Original = Pick<Asset, 'frames' | 'rate' | 'channels'>
const MAX_FRAME = 1e12
const positive = (n: number, max = MAX_FRAME) => Number.isSafeInteger(n) && n > 0 && n <= max
const bounded = (n: number, max: number) => Number.isFinite(n) && n >= 0 && n <= max

/** Shared by edit preflight and project validation. Forward native coordinates
 * also describe a reversed clip. No DSP, worker or project imports are needed. */
export function checkStretchGeometry(source: Mapping, original: Original): void {
  if (
    !original ||
    !positive(original.frames) ||
    !positive(original.rate, 1_536_000) ||
    !positive(original.channels, 256)
  )
    throw Error('Relink the original audio before stretching this clip.')
  if (
    !source ||
    !positive(source.length) ||
    !bounded(source.offset, original.frames) ||
    !bounded(source.speed, 1024) ||
    !source.speed
  )
    throw Error('Check the clip duration, source offset and playback speed before stretching.')
  const { frames, rate } = original
  const scale = rate / RATE
  // Whole imports round to the nearest project frame, with a minimum of
  // one. A single project frame can span several native samples. Retuning
  // the duration preserves that original endpoint even at a lower speed.
  const imported = Math.max(1, Math.round((frames * RATE) / rate)) * scale
  const limit = Math.max(frames + Math.max(1, scale, scale * source.speed) * 0.500001, imported + 1e-6)
  let start = source.offset,
    end = start + (source.length * source.speed * rate) / RATE
  const points = source.warp
  const malformed = () =>
    new Error('Set forward warp anchors from the beginning to the end of the source clip.')
  if (points !== undefined && !Array.isArray(points)) throw malformed()
  if (points?.length) {
    if (points.length < 2) throw malformed()
    let frame = -1,
      native = -1
    for (const p of points) {
      if (
        !p ||
        !bounded(p.frame, MAX_FRAME) ||
        p.frame <= frame ||
        !bounded(p.source, Math.min(limit, MAX_FRAME)) ||
        p.source <= native
      )
        throw malformed()
      frame = p.frame
      native = p.source
    }
    if (points[0].frame !== 0 || Math.abs(frame - source.length) > Math.max(1e-6, source.length * 1e-12))
      throw malformed()
    start = points[0].source
    end = native
  }
  if (end > limit || Math.round(start) >= Math.min(frames, Math.round(end)))
    throw Error('Trim the clip to an available range of the original audio before stretching.')
}
