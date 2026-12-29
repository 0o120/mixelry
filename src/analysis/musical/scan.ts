import { nativeChannel, stereoClip } from '../../channels'
import { type Job, RATE } from '../../model'
import type { MusicOptions, Onset } from '../music'
import { views, type Region } from '../read'
import { analysisChannel, limits } from './audio'
import { detectOnsets } from './rhythm'
import { combineChannels, HOP, spectralPulse } from './tempogram'

export type Side = { channel: number; events: Onset[] }
export type Section = { start: number; end: number; curve: Float32Array }
const CONTEXT = RATE * 0.18
const KEY_FRAME = 8192

/** Keep the original sample resolution for slicing and evaluate tempo
 * on both channels of a mapped pair. Decode each source block only once.
 * Neighbouring sections get context for the attack and spectral filters,
 * but only own events from their half-open interval. */
export async function scanRhythm(region: Region, options: MusicOptions, job: Job) {
  const { start, stop } = limits(region, Infinity, options)
  const { pcm, clip } = region
  const preferred = analysisChannel(region, start, stop, options.channel)
  const n = pcm.stream?.channels ?? pcm.channels.length
  const sides = stereoClip(clip, n) ? [0, 1] : [0]
  const selected = sides.filter(
    (s) => options.channel === undefined || nativeChannel(clip, s, n) === preferred,
  )
  const tracks: Side[] = selected.map((s) => ({ channel: nativeChannel(clip, s, n), events: [] }))
  const reference = tracks.findIndex((t) => t.channel === preferred)
  const frames = stop - start
  const sections: Section[] = []
  const count = Math.max(1, Math.round(frames / (24 * RATE)))
  // Align cuts to both the 3 ms attack hop and the 10 ms analysis hop.
  const cut = (i: number) => (i === count ? stop : start + 1440 * Math.round((frames * i) / (count * 1440)))
  const ticks = Math.ceil(frames / HOP)
  const envelope = new Float32Array(ticks <= 2 ** 18 ? ticks : 0)
  // A long key analysis needs at most 480 original 8192-sample windows.
  // Sample those across the entire interval without joining partial FFTs.
  const key = new Float32Array(Math.min(frames, 480 * KEY_FRAME))
  let keyAt = 0
  for (let i = 0; i < count; i++) {
    job.signal?.throwIfAborted()
    const a = cut(i),
      b = cut(i + 1)
    const lo = Math.max(start, a - CONTEXT),
      hi = Math.min(stop, b + CONTEXT)
    const planes = await views(region, lo, hi - lo, RATE, selected)
    if (key.length === frames) key.set(planes[reference].subarray(a - lo, b - lo), a - start)
    else {
      while (keyAt < 480) {
        const pos = start + Math.round((keyAt * (frames - KEY_FRAME)) / 479)
        if (pos >= b) break
        key.set(planes[reference].subarray(pos - lo, pos - lo + KEY_FRAME), keyAt * KEY_FRAME)
        keyAt++
      }
    }
    const parts = planes.map((signal, side) => {
      job.signal?.throwIfAborted()
      const list = tracks[side].events
      for (const hit of detectOnsets(signal, RATE, options.sensitivity)) {
        const frame = lo + hit.frame
        if (frame < a || frame >= b) continue
        const prev = list.at(-1)
        if (prev && frame - prev.frame < RATE * 0.025) prev.strength = Math.max(prev.strength, hit.strength)
        else list.push({ frame, strength: hit.strength })
      }
      return spectralPulse(signal, a - lo, Math.ceil((b - a) / HOP))
    })
    const pulse = combineChannels(parts)
    sections.push({ start: a, end: b, curve: pulse.curve })
    if (envelope.length) envelope.set(pulse.envelope, (a - start) / HOP)
    job.progress?.((0.8 * (i + 1)) / count)
  }
  return { tracks, sections, start, stop, envelope, key, preferred }
}
