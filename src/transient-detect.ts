import { analysisSignal } from './analysis/musical/audio'
import { detectOnsets } from './analysis/musical/rhythm'
import { clipFade, envelope, gain } from './engine/math'
import { TempoMap } from './engine/time'
import { RATE, type AudioClip, type Job, type Range, type Sources, type Tempo } from './model'
import type { Detection } from './transient-guide'

export type DetectionInput = {
  tracks: { id: string; clips: AudioClip[] }[]
  sources: Sources
  range: Range
  sensitivity: number
  tempo: Tempo[]
}
export type Reply = { fraction: number } | { error: string } | { hits: Detection[] }

/** Analyze the current comp as a continuous dry signal, including its
 * overlapping fades. Sliced pieces must not invent an onset per cut. */
export async function detectKit(data: DetectionInput, job: Job = {}) {
  const { tracks, range, sources, sensitivity } = data
  if (range.end - range.start > 120 * RATE)
    throw Error('Select up to 120 seconds of the kit for each analysis pass.')
  if (range.end <= range.start || !tracks.length)
    throw Error('Choose a guide microphone and a nonempty interval.')
  const map = new TempoMap(data.tempo)
  const hits: Detection[] = []
  const summed = new Float32Array(range.end - range.start)
  for (const [index, track] of tracks.entries()) {
    summed.fill(0)
    for (const clip of track.clips) {
      job.signal?.throwIfAborted()
      const start = Math.max(0, range.start - clip.start),
        end = Math.min(clip.length, range.end - clip.start)
      if (start >= end) continue
      const pcm = sources[clip.assetId]
      if (!pcm) throw Error('A guide recording must be relinked before analysis.')
      const samples = await analysisSignal(
        { pcm, clip },
        start,
        end,
        job.signal ? { signal: job.signal } : {},
      )
      const env = clip.automation && envelope(clip.automation, 'gainDb', map, clip.gainDb, clip.start)
      const level = gain(clip.gainDb)
      const offset = clip.start + start - range.start
      for (let i = 0; i < samples.length; i++) {
        const pos = start + i
        summed[offset + i] += samples[i] * clipFade(clip, pos) * (env ? env.amplitude(pos) : level)
      }
      job.progress?.((index + (0.8 * (offset + samples.length)) / summed.length) / tracks.length)
    }
    job.signal?.throwIfAborted()
    for (const hit of detectOnsets(summed, RATE, sensitivity))
      hits.push({ ...hit, track: track.id, frame: range.start + hit.frame })
    job.progress?.((index + 1) / tracks.length)
  }
  return hits
}
