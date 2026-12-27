export { contour, pitchToMidi } from './musical/pitchDetection'
import { RATE, PPQ, type Job } from '../model'
import type { Region } from './read'
import { median } from './align'
import { analysisChannel, analysisSignal, limits } from './musical/audio'
import { detectOnsets, tempoCandidates } from './musical/rhythm'
import { tonalKey, type KeyEstimate } from './musical/key'
export { detectOnsets, tempoCandidates, tonalKey }

export type MusicOptions = {
  start?: number
  end?: number
  sensitivity?: number
  minHz?: number
  maxHz?: number
  channel?: number
}

export type Onset = { frame: number; strength: number }
export type Candidate = {
  bpm: number
  score: number
  beat: number
  phase: number
  accent: number
  matches: number
  rmsFrames: number
  firstBpm: number
  lastBpm: number
  grid?: number[]
}
export type Rhythm = {
  onsets: Onset[]
  tempos: Candidate[]
  key: string
  keyScore: number
  keys: KeyEstimate[]
  chroma: number[]
  start: number
  stop: number
  channel: number
}
export type Pitch = { frame: number; hz: number; midi: number; cents: number; confidence: number; db: number }
export type PitchNote = {
  start: number
  end: number
  midi: number
  cents: number
  confidence: number
  velocity: number
}
export type Contour = { points: Pitch[]; notes: PitchNote[]; start: number; stop: number; channel: number }

export async function rhythm(region: Region, job: Job = {}, options: MusicOptions = {}): Promise<Rhythm> {
  const { start, stop } = limits(region, 120, options)
  const channel = analysisChannel(region, start, stop, options.channel)
  const signal = await analysisSignal(
    region,
    start,
    stop,
    { ...job, progress: (f) => job.progress?.(f * 0.2) },
    channel,
  )
  job.progress?.(0.2)
  const onsets = detectOnsets(signal, RATE, options.sensitivity).map((e) => ({
    ...e,
    frame: e.frame + start,
  }))
  job.signal?.throwIfAborted()
  job.progress?.(0.5)
  const tempos = tempoCandidates(onsets)
  job.progress?.(0.72)
  const key = tonalKey(signal, job)
  job.progress?.(1)
  return { onsets, tempos, ...key, start, stop, channel }
}
export function groove(onsets: Onset[], first: number, bpm: number, divisions = 4) {
  const step = (RATE * 60) / bpm / divisions
  const slots: number[][] = Array.from({ length: 4 * divisions }, () => [])
  for (const hit of onsets) {
    const raw = (hit.frame - first) / step,
      k = Math.round(raw)
    if (k >= 0 && Math.abs(k - raw) < 0.4) slots[k % slots.length].push(((raw - k) * PPQ) / divisions)
  }
  return slots.map(median)
}
