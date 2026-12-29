import { MEASURE_GRID } from './timeline-grid'
import { visibleTrack, visibleClip } from './folders'
import { RATE, type Song, type AudioClip } from './model'
import { snap, clamp, musicalTick } from './domain'
import type { TempoMap } from './engine/time'
import type { Studio } from './studio'

/** Positive values are musical ticks. Negative values select fixed time
 * steps in milliseconds, except for grid, measure and event modes. */
export const additionalSteps = [
  [MEASURE_GRID, 'Measure'],
  [-1, '1 ms'],
  [-10, '10 ms'],
  [-50, '50 ms'],
  [-100, '100 ms'],
  [-1000, '1 s'],
  [-2, 'Events'],
  [-3, 'Hits'],
] as const
export function snapFrame(
  song: Song,
  map: TempoMap,
  frame: number,
  step: number,
  relativeTo?: number,
  skip?: string[],
) {
  const clipStart = relativeTo ?? 0
  if (step === -2 || step === -3) {
    const excluded = skip?.length ? new Set(skip) : undefined
    let best = Infinity,
      nearest = frame
    const consider = (point: number) => {
      const gap = Math.abs(frame - point)
      if (gap < best) {
        best = gap
        nearest = point
      }
    }
    if (step === -2) {
      consider(0)
      consider(song.loop.start)
      consider(song.loop.end)
      for (const m of song.markers) {
        consider(m.frame)
        if (m.end) consider(m.end)
      }
    }
    for (const t of song.tracks)
      for (const c of t.clips) {
        if (!visibleTrack(song, t) || !visibleClip(c) || excluded?.has(c.id)) continue
        if (step === -2) {
          consider(c.start)
          consider(c.start + c.length)
        }
        if (c.kind === 'audio' && c.hits) for (const p of c.hits) consider(c.start + p)
        if (c.kind === 'midi' && step === -3)
          for (const n of c.notes) consider(map.tickToFrame(c.startTick + n.tick))
      }
    return Math.max(0, Math.round(nearest))
  }
  if (step < 0) {
    const width = (-step * RATE) / 1000
    return Math.max(0, Math.round((frame - clipStart) / width) * width + clipStart)
  }
  if (step === 0 || relativeTo === undefined) return snap(frame, map, step)
  const anchor = musicalTick(map, clipStart)
  return Math.max(0, map.tickToFrame(anchor + Math.round((map.frameToTick(frame) - anchor) / step) * step))
}
export function detectGuides(u: Studio, c: AudioClip) {
  if (!u.writable()) return
  if (u.track?.locked) {
    u.warn('Unlock the track before setting transient snap points.')
    return
  }
  return u.work('Find transient snap points', async (job) => {
    const from = clamp(Math.round((u.range?.start ?? u.origin) - c.start), 0, c.length)
    const to = clamp(
      Math.round((u.range?.end ?? c.start + c.length) - c.start),
      from,
      Math.min(c.length, from + RATE * 120),
    )
    if (to - from < RATE * 0.05) throw Error('Choose at least 50 ms inside this clip.')
    const { analyze } = await import('./analysis/jobs')
    const result = await analyze(
      'rhythm',
      {
        region: { clip: c, pcm: u.sources[c.assetId] },
        options: { start: from, end: to, purpose: 'transients' },
      },
      job,
    )
    if (!result.onsets.length) throw Error('No distinct transients in this interval.')
    u.edit('Set transient grid', (s) => {
      const v = s.tracks
        .find((t) => !t.locked && t.clips.some((k) => k.id === c.id))
        ?.clips.find((k) => k.id === c.id)
      if (v?.kind !== 'audio' || v.assetId !== c.assetId || v.length !== c.length)
        throw Error('The clip changed during analysis. Find transients again.')
      const guides = result.onsets.map((o) => o.frame).filter((f) => f >= from && f < to)
      v.hits = Array.from(new Set([...(v.hits ?? []).filter((f) => f < from || f >= to), ...guides])).sort(
        (a, b) => a - b,
      )
    })
    u.snapStep = -3
    u.notify()
    u.alert('Snap to ' + result.onsets.length + ' detected transients · Shift-drag to move freely')
  })
}
