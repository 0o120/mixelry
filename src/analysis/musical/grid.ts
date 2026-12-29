import { clamp, id, mapSource } from '../../domain'
import { TempoMap } from '../../engine/time'
import { PPQ, RATE, type Asset, type AudioClip, type MidiClip, type Song } from '../../model'
import { median } from '../align'
import type { Candidate, Onset } from '../music'

export function beatGrid(first: number, bpm: number, stop: number, suggestion?: Candidate): number[] {
  if (!Number.isFinite(bpm) || bpm < 20 || bpm > 400) throw new Error('Choose a tempo from 20 to 400 BPM.')
  if (!Number.isSafeInteger(first) || !Number.isSafeInteger(stop) || first < 0 || first >= stop) return []
  // Display BPM to hundredths, but accumulate the fitted sample period.
  const period = suggestion?.bpm === bpm && !suggestion.grid ? suggestion.beat : (RATE * 60) / bpm
  const result: number[] = []
  const detected = suggestion?.grid
  for (let i = 0; i < 4096; i++) {
    const reference = detected?.[i]
    const position =
      reference === undefined
        ? result.length && detected?.length
          ? result[result.length - 1] + period
          : first + period * i
        : first + reference - detected![0]
    const frame = Math.round(position)
    if (frame >= stop) break
    if (!i || frame > result[result.length - 1]) result.push(frame)
  }
  return result
}

export function moveGridPoint(grid: number[], index: number, frame: number, start: number, stop: number) {
  if (index < 0 || index >= grid.length || !Number.isFinite(frame)) return grid
  const next = [...grid]
  const from = index > 0 ? grid[index - 1] + 1 : start
  const end = index + 1 < grid.length ? grid[index + 1] - 1 : stop - 1
  next[index] = clamp(Math.round(frame), from, end)
  return next
}

export function closest(grid: number[], frame: number) {
  if (!grid.length) return -1
  let a = 0,
    b = grid.length - 1
  while (b - a > 1) {
    const i = (a + b) >>> 1
    if (grid[i] <= frame) a = i
    else b = i
  }
  return Math.abs(grid[a] - frame) <= Math.abs(grid[b] - frame) ? a : b
}

export function snapGrid(grid: number[], onsets: Onset[], bpm: number) {
  const frames = onsets.map((p) => p.frame)
  const radius = ((RATE * 60) / bpm) * 0.18
  return grid.map((frame, i) => {
    const index = closest(frames, frame)
    if (index < 0 || Math.abs(frames[index] - frame) > radius) return frame
    const left = i ? (frame + grid[i - 1]) / 2 : -1
    const right = i + 1 < grid.length ? (grid[i + 1] + frame) / 2 : Infinity
    return frames[index] > left && frames[index] < right ? frames[index] : frame
  })
}

export function markGrid(song: Song, clip: AudioClip, grid: number[]) {
  const existing = new Set(song.markers.map((m) => m.frame + '-' + m.name))
  for (const [i, point] of grid.entries()) {
    const frame = clip.start + point
    const name = 'Beat ' + (i + 1)
    if (!existing.has(frame + '-' + name)) song.markers.push({ id: id(), frame, name })
  }
  song.markers.sort((a, b) => a.frame - b.frame)
}

/** Match the beat positions to consecutive project quarter notes. Anchor
 * the first beat in place. Preserve the untouched tail duration and remap
 * existing warp points through the same monotone time transform. */
export function warpGrid(
  clip: AudioClip,
  asset: Asset,
  map: TempoMap,
  grid: number[],
  strength: number,
): AudioClip {
  if (clip.reverse) throw new Error('Return the clip to forward playback before setting beat anchors.')
  if (grid.length < 2) throw new Error('Set at least two beats to warp this clip.')
  const scale = clamp(strength / 100, 0, 1)
  if (!scale) return clip
  const first = grid[0]
  const tick = map.frameToTick(clip.start + first)
  const points = [{ at: 0, target: 0 }]
  for (const [i, at] of grid.entries()) {
    if (i === 0 && at === 0) continue
    const straight = map.tickToFrame(tick + PPQ * i) - clip.start
    const target = Math.round(at + (straight - at) * scale)
    const previous = points[points.length - 1]
    if (!Number.isSafeInteger(at) || !(at > previous.at && at < clip.length && target > previous.target))
      throw new Error('Beat anchors need positive spacing within the source clip.')
    points.push({ at, target })
  }
  const last = points[points.length - 1]
  const length = clip.length + last.target - last.at
  points.push({ at: clip.length, target: length })
  const transform = (frame: number) => {
    let i = 1
    while (i < points.length - 1 && frame > points[i].at) i++
    const a = points[i - 1],
      b = points[i]
    return a.target + ((frame - a.at) * (b.target - a.target)) / (b.at - a.at)
  }
  const pins = new Set([...points.map((p) => p.at), ...(clip.warp ?? []).map((p) => p.frame)])
  const warp = [...pins]
    .sort((a, b) => a - b)
    .map((frame) => ({
      frame: transform(frame),
      source: clamp(mapSource(clip, asset.rate, frame), 0, asset.frames),
    }))
  for (let i = 1; i < warp.length; i++) {
    const prior = warp[i - 1],
      next = warp[i]
    const ratio = (((next.source - prior.source) / (next.frame - prior.frame)) * RATE) / asset.rate
    if (!Number.isFinite(ratio) || ratio < 1 / 16 || ratio > 16)
      throw new Error('Two anchors are too close. Move one or reduce the warp amount.')
  }
  const next = structuredClone(clip)
  if (next.hits)
    next.hits = [...new Set(next.hits.map((frame) => Math.min(length - 1, Math.round(transform(frame)))))]
  for (const lane of next.automation ?? [])
    for (const point of lane.points) point.frame = Math.round(transform(point.frame))
  next.fadeIn = Math.round(transform(clamp(clip.fadeIn, 0, clip.length)))
  next.fadeOut = length - Math.round(transform(clamp(clip.length - clip.fadeOut, 0, clip.length)))
  next.length = length
  next.warp = warp
  if (next.startTick !== undefined) next.lengthTicks = map.frameToTick(next.start + length) - next.startTick
  return next
}

export type GrooveStep = { ticks: number; velocity: number; hits: number }

export function groovePattern(onsets: Onset[], grid: number[], bpm: number, divisions = 4): GrooveStep[] {
  if (!Number.isInteger(divisions) || divisions < 1 || divisions > 16)
    throw new Error('Invalid groove division.')
  const slots: { offset: number[]; strong: number[] }[] = Array.from({ length: 4 * divisions }, () => ({
    offset: [],
    strong: [],
  }))
  if (grid.length)
    for (const hit of onsets) {
      let i = closest(grid, hit.frame)
      if (grid[i] > hit.frame && i > 0) i--
      const beat = i + 1 < grid.length ? grid[i + 1] - grid[i] : (RATE * 60) / bpm
      const raw = (i + (hit.frame - grid[i]) / beat) * divisions
      const step = Math.round(raw)
      const residual = raw - step
      if (step < 0 || Math.abs(residual) > 0.42) continue
      const slot = slots[step % slots.length]
      slot.offset.push((residual * PPQ) / divisions)
      slot.strong.push(clamp(Math.round(hit.strength * 127), 1, 127))
    }
  return slots.map((slot) => ({
    ticks: median(slot.offset),
    velocity: Math.round(median(slot.strong)),
    hits: slot.offset.length,
  }))
}

export function applyGroove(
  destination: MidiClip,
  pattern: GrooveStep[],
  strength: number,
  swing: number,
  velocity: number,
) {
  if (!pattern.length || !destination.notes.length) throw new Error('Choose a MIDI part containing notes.')
  const step = (PPQ * 4) / pattern.length
  for (const note of destination.notes) {
    const number = Math.round(note.tick / step)
    const slot = pattern[number % pattern.length]
    const target = number * step + slot.ticks + (number % 2 ? (step * swing) / 100 : 0)
    note.tick = clamp(
      note.tick + ((target - note.tick) * strength) / 100,
      0,
      Math.max(0, destination.lengthTicks - note.duration),
    )
    if (slot.hits && velocity > 0)
      note.velocity = clamp(
        Math.round(note.velocity + ((slot.velocity - note.velocity) * velocity) / 100),
        1,
        127,
      )
  }
  destination.notes.sort((a, b) => a.tick - b.tick || a.pitch - b.pitch)
}
