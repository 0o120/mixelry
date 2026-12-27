import { clamp, id, midiClip, newTrack } from '../../domain'
import { TempoMap } from '../../engine/time'
import { tune } from '../../engine/tuner'
import { RATE, type Song, type Job, type AudioClip } from '../../model'
import { median } from '../align'
import type { Region } from '../read'
import type { MusicOptions, Contour, Pitch, PitchNote } from '../music'
import { analysisChannel, analysisSignal, limits } from './audio'

const hop = RATE / 100
export const pitchOf = (point: Pick<Pitch, 'midi' | 'cents'>) => point.midi + point.cents / 100

function refine(data: Float32Array, frame: number, before: boolean, threshold: number) {
  const low = Math.max(0, Math.round(frame - RATE * 0.036))
  const stop = Math.min(data.length, Math.round(frame + RATE * 0.036))
  if (before) {
    for (let i = low; i < stop; i++) if (Math.abs(data[i]) >= threshold) return i
    return Math.max(0, frame - hop / 2)
  }
  for (let i = stop - 1; i >= low; i--) if (Math.abs(data[i]) >= threshold) return i + 1
  return Math.min(data.length, frame + hop / 2)
}

/** Segment continuous F0 rather than rounded note labels. A moving pitch
 * must leave a hysteresis band for several windows before a new note starts. */
function segments(data: Float32Array, points: Pitch[], offset: number): PitchNote[] {
  const notes: PitchNote[] = []
  for (let i = 0; i < points.length;) {
    const first = i
    let until = Math.min(points.length, i + 9)
    for (let j = i + 1; j < until; j++) {
      if (points[j].frame - points[j - 1].frame > hop * 2.5) {
        until = j
        break
      }
    }
    const center = median(points.slice(i, until).map(pitchOf))
    i++
    while (i < points.length && points[i].frame - points[i - 1].frame <= hop * 2.5) {
      if (Math.abs(pitchOf(points[i]) - center) > 0.78) {
        const following = points.slice(i, i + 3)
        if (Math.abs(median(following.map(pitchOf)) - center) > 0.78) break
      }
      i++
    }
    if (i - first < 5) continue
    const run = points.slice(first, i)
    const raw = median(run.map(pitchOf))
    const midi = Math.round(raw)
    const cents = 100 * (raw - midi)
    const db = median(run.map((p) => p.db))
    const confidence = median(run.map((p) => p.confidence))
    const threshold = Math.max(0.0001, 0.08 * 10 ** (db / 20))
    const a = run[0].frame,
      b = run[run.length - 1].frame
    let start = offset + refine(data, a - offset, true, threshold)
    let end = offset + refine(data, b - offset, false, threshold)
    if (first && a - points[first - 1].frame < hop * 5) start = Math.round((a + points[first - 1].frame) / 2)
    if (points[i] && points[i].frame - b < hop * 5) end = Math.round((b + points[i].frame) / 2)
    start = Math.max(start - offset < 12 ? offset : start, notes.at(-1)?.end ?? offset)
    if (offset + data.length - end < 12) end = offset + data.length
    if (end - start < hop * 4 || midi < 0 || midi > 127 || confidence < 0.78) continue
    const velocity = Math.round(clamp(128 + 1.5 * db, 16, 127))
    notes.push({ start, end, midi, cents, confidence, velocity })
  }
  return notes
}

export async function contour(region: Region, job: Job = {}, options: MusicOptions = {}): Promise<Contour> {
  const { start, stop } = limits(region, 90, options)
  const channel = analysisChannel(region, start, stop, options.channel)
  const signal = await analysisSignal(
    region,
    start,
    stop,
    { ...job, progress: (f) => job.progress?.(0.12 * f) },
    channel,
  )
  const minHz = clamp(options.minHz ?? 40, 25, 1000)
  const maxHz = clamp(options.maxHz ?? 1400, minHz * 1.25, 3000)
  const radius = Math.max(1200, Math.round((RATE * 1.35) / minHz))
  const points: Pitch[] = []
  let reference = 0
  for (let i = 0; i < signal.length; i++) reference = Math.max(reference, Math.abs(signal[i]))
  const gate = Math.max(10 ** (-70 / 20), reference * 0.001)
  for (let center = 0; center < signal.length; center += hop) {
    job.signal?.throwIfAborted()
    const a = Math.max(0, center - hop / 2),
      b = Math.min(signal.length, center + hop / 2)
    let power = 0
    for (let j = a; j < b; j++) power += signal[j] * signal[j]
    if (power / (b - a) > gate * gate) {
      const slice = signal.subarray(Math.max(0, center - radius), Math.min(signal.length, center + radius))
      const result = tune(slice, RATE, { minHz, maxHz })
      if (result && result.confidence >= 0.78) {
        const { midi, cents, hz, confidence, rmsDb } = result
        points.push({ frame: start + center, midi, cents, hz, confidence, db: rmsDb })
      }
    }
    if (center % (hop * 24) === 0) job.progress?.(0.12 + (0.85 * center) / signal.length)
  }
  const notes = segments(signal, points, start)
  job.progress?.(1)
  return { start, stop, channel, points, notes }
}

export function pitchToMidi(s: Song, c: AudioClip, notes: PitchNote[], curve?: Pitch[]) {
  if (!notes.length) throw new Error('No sustained monophonic notes found.')
  const track = newTrack('instrument', c.name + ' · pitch', s.tracks.length)
  const clip = midiClip(s, c.start, c.name)
  const map = new TempoMap(s.tempo)
  const ticks = (frame: number) => map.frameToTick(c.start + frame) - clip.startTick
  clip.length = c.length
  clip.lengthTicks = ticks(c.length)
  let point = 0
  for (const note of notes) {
    const tick = Math.max(0, ticks(note.start))
    const duration = Math.min(clip.lengthTicks - tick, Math.max(1, ticks(note.end) - tick))
    if (duration <= 0) continue
    clip.notes.push({ id: id(), tick, duration, velocity: note.velocity, pitch: note.midi, channel: 0 })
    if (curve?.length) {
      let prior: number | undefined
      while (point < curve.length && curve[point].frame < note.start) point++
      while (point < curve.length && curve[point].frame < note.end) {
        const p = curve[point++]
        const bend = Math.round(clamp((pitchOf(p) - note.midi) * 4096, -8192, 8191))
        if (prior !== undefined && Math.abs(bend - prior) < 20) continue
        clip.controllers.push({ channel: 0, cc: -1, tick: Math.max(tick, ticks(p.frame)), value: bend })
        prior = bend
      }
      clip.controllers.push({ channel: 0, cc: -1, tick: tick + duration, value: 0 })
    }
  }
  track.clips.push(clip)
  track.muted = true
  s.tracks.push(track)
  return track
}
