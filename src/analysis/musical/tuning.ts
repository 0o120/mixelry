import { clamp, mapSource } from '../../domain'
import { nativeChannel, stereoClip } from '../../channels'
import { RATE, type AudioClip, type PCM, type Job } from '../../model'
import { snapPitch } from '../../notes'
import { processStretch } from '../../engine/stretch-core'
import { readWindow } from '../../media/stream'
import { median } from '../align'
import type { Region } from '../read'
import type { Contour } from '../music'
import { pitchOf } from './pitchDetection'
import { overlapAdd, type Period } from './psola'

export type TuningSettings = {
  strength: number
  flatten: number
  transitionMs: number
  formants: boolean
}
export type Adjustments = Record<number, number>
type Shift = { frame: number; semitones: number; hz: number }
export type Correction = { start: number; end: number; points: Shift[] }
export type Request = {
  source: Region
  selection: { start: number; end: number }
  corrections: Correction[]
  settings: TuningSettings
  channel?: number
}
export type Corrected = { pcm: PCM; from: number }

export function rebase(clip: AudioClip, key: string, from: number): AudioClip {
  const next = { ...clip, assetId: key, offset: clip.offset - from }
  delete next.stretchSource
  if (clip.warp) next.warp = clip.warp.map((point) => ({ ...point, source: point.source - from }))
  return next
}

export function autoTune(data: Contour, root: number, scale: string, confidence: number): Adjustments {
  const offsets: Adjustments = {}
  for (const [i, note] of data.notes.entries()) {
    if (note.confidence < confidence) continue
    const raw = pitchOf(note)
    const key = snapPitch(note.midi, root, scale)
    const neighbors = [key, snapPitch(note.midi - 1, root, scale), snapPitch(note.midi + 1, root, scale)]
    const closest = neighbors.reduce((a, b) => (Math.abs(b - raw) < Math.abs(a - raw) ? b : a))
    offsets[i] = closest - note.midi
  }
  return offsets
}

/** A constant correction shifts the note center and preserves expressive
 * deviations. Flatten optionally follows a short median of the measured F0. */
export function corrections(data: Contour, edits: Adjustments, settings: TuningSettings): Correction[] {
  if (!(settings.strength > 0)) return []
  const result: Correction[] = []
  let j = 0
  for (const [i, note] of data.notes.entries()) {
    if (!Object.hasOwn(edits, i)) continue
    const target = note.midi + edits[i]
    const center = pitchOf(note)
    const amount = (pitch: number) =>
      clamp(
        ((target - center + ((center - pitch) * settings.flatten) / 100) * settings.strength) / 100,
        -24,
        24,
      )
    const delta = amount(center)
    const centerHz = 440 * 2 ** ((center - 69) / 12)
    const points: Shift[] = [{ frame: note.start, semitones: delta, hz: centerHz }]
    {
      while (j < data.points.length && data.points[j].frame < note.start) j++
      const first = j
      while (j < data.points.length && data.points[j].frame < note.end) {
        const values: number[] = []
        for (
          let k = Math.max(first, j - 1);
          k <= j + 1 && k < data.points.length && data.points[k].frame < note.end;
          k++
        )
          values.push(pitchOf(data.points[k]))
        const raw = clamp(median(values), center - 1, center + 1)
        if (data.points[j].frame > note.start)
          points.push({
            frame: data.points[j].frame,
            semitones: amount(raw),
            hz: 440 * 2 ** ((raw - 69) / 12),
          })
        j++
      }
    }
    points.push({ frame: note.end, semitones: delta, hz: centerHz })
    if (points.some((p) => Math.abs(p.semitones) > 1e-4))
      result.push({ start: note.start, end: note.end, points })
  }
  return result
}

function sourceFrame(c: AudioClip, rate: number, frame: number) {
  return mapSource(c, rate, c.reverse ? c.length - frame : frame)
}

async function slice(pcm: PCM, from: number, to: number, job: Job) {
  const n = pcm.stream?.channels ?? pcm.channels.length
  const count = to - from
  if (n < 1 || n > 8 || count <= 0)
    throw new Error('Correction requires one to eight channels of source audio.')
  if (count * n * 4 > 96 * 1024 ** 2)
    throw new Error(
      'Choose a shorter time selection. Pitch correction accepts up to 96 MiB of source samples per pass.',
    )
  if (!pcm.stream) return pcm.channels.map((ch) => ch.slice(from, to))
  const result = Array.from({ length: n }, () => new Float32Array(count))
  const chunk = Math.floor((8 * 1024 ** 2) / (4 * n))
  for (let start = from; start < to; start += chunk) {
    job.signal?.throwIfAborted()
    const blocks = await readWindow(pcm.stream, start, Math.min(to, start + chunk))
    for (let c = 0; c < n; c++) result[c].set(blocks[c], start - from)
    job.progress?.((0.1 * (start - from)) / count)
  }
  return result
}

type Segment = { start: number; end: number; fade: number; points: Period[]; synchronous: boolean }

/** Convert the measured clip-time edits into source-native frames without
 * rewriting speed, reverse playback, warp curves or untouched material. */
export async function correctPitch(rawKernel: string, request: Request, job: Job = {}): Promise<Corrected> {
  const { source, selection, settings, corrections } = request
  if (!corrections.length) throw new Error('Choose a note or change the target pitch before rendering.')
  const { clip, pcm } = source
  job.signal?.throwIfAborted()
  if (!(
    Number.isSafeInteger(selection.start) &&
    Number.isSafeInteger(selection.end) &&
    selection.start >= 0 &&
    selection.start < selection.end &&
    selection.end <= clip.length
  ))
    throw new Error('Choose a correction interval within the clip.')
  if (!Number.isFinite(settings.transitionMs)) throw new Error('Choose a valid transition length.')
  let previous = selection.start
  for (const correction of corrections) {
    if (!(
      Number.isSafeInteger(correction.start) &&
      Number.isSafeInteger(correction.end) &&
      correction.start >= previous &&
      correction.end > correction.start &&
      correction.end <= selection.end &&
      correction.points.length >= 2 &&
      correction.points[0].frame === correction.start &&
      correction.points[correction.points.length - 1].frame === correction.end &&
      correction.points.every(
        (point, i) =>
          Number.isSafeInteger(point.frame) &&
          Number.isFinite(point.hz) &&
          point.hz > 0 &&
          Number.isFinite(point.semitones) &&
          Math.abs(point.semitones) <= 24 &&
          (!i || point.frame > correction.points[i - 1].frame),
      )
    ))
      throw new Error('Correction points must be finite, ordered and inside their note.')
    previous = correction.end
  }
  const { rate } = pcm
  const total = pcm.stream?.frames ?? pcm.channels[0]?.length
  const position = (frame: number) => sourceFrame(clip, rate, frame)
  const a = position(selection.start),
    b = position(selection.end)
  // Preserve an interpolation margin at cuts for mixed rates.
  const from = Math.max(0, Math.floor(Math.min(a, b)) - 512)
  const to = Math.min(total, Math.ceil(Math.max(a, b)) + 512)
  const channels = await slice(pcm, from, to, job)
  const left = nativeChannel(clip, 0, channels.length)
  const mapping = stereoClip(clip, channels.length) ? [left, nativeChannel(clip, 1, channels.length)] : [left]
  const targets = mapping.map((n) => channels[n])
  const reference = mapping.indexOf(request.channel ?? left)
  if (reference < 0 || targets.some((t) => !t))
    throw new Error('Choose a reference in the current channel mapping.')
  const length = to - from
  const local = (frame: number) => clamp(Math.round(position(frame)) - from, 0, length)
  const transition = (clamp(settings.transitionMs, 2, 150) * RATE) / 1000
  const edits: Segment[] = []
  for (const note of corrections) {
    const x = local(note.start),
      y = local(note.end)
    const start = Math.min(x, y),
      end = Math.max(x, y)
    if (end - start < 8) continue
    const fade = Math.max(
      1,
      Math.min(
        Math.round((transition * (end - start)) / (note.end - note.start)),
        Math.floor((end - start) / 3),
      ),
    )
    const points = note.points
      .map(({ frame, semitones, hz }) => {
        const half = RATE / hz / 2
        const period = Math.abs(position(frame + half) - position(frame - half))
        return { frame: local(frame), semitones, period }
      })
      .sort((a, b) => a.frame - b.frame)
    const synchronous = points.every(
      (p) => Math.abs(p.semitones) <= 12.5 && p.period >= 5 && p.period * 3 < end - start,
    )
    edits.push({ start, end, fade, points, synchronous })
  }
  if (!edits.length) throw new Error('The selected notes do not overlap the available source audio.')
  edits.sort((a, b) => a.start - b.start)
  const shifts = new Map<number, number>([
    [0, 0],
    [length, 0],
  ])
  for (const [index, edit] of edits.entries()) {
    if (edit.synchronous) continue
    const { start, end, fade, points } = edit
    const prior = edits[index - 1],
      next = edits[index + 1]
    if (!prior || prior.end < start) shifts.set(start, 0)
    shifts.set(start + fade, points[0].semitones)
    for (const point of points)
      if (point.frame > start + fade && point.frame < end - fade) shifts.set(point.frame, point.semitones)
    shifts.set(end - fade, points[points.length - 1].semitones)
    if (!next || next.start > end) shifts.set(end, 0)
  }
  const pitch = [...shifts].sort(([a], [b]) => a - b).map(([frame, semitones]) => ({ frame, semitones }))
  job.signal?.throwIfAborted()
  const result = edits.every((e) => e.synchronous)
    ? undefined
    : processStretch(
        rawKernel,
        { rate, channels: targets },
        {
          length,
          semitones: 0,
          formant: settings.formants ? 0 : undefined,
          quality: 'studio',
          pitch,
        },
        { signal: job.signal, progress: (fraction) => job.progress?.(0.1 + 0.8 * fraction) },
      )
  // The spectral processor has a finite window. Crossfade into an untouched
  // source copy and never admit its output outside the selected note ranges.
  for (const [index, edit] of edits.entries()) {
    job.signal?.throwIfAborted()
    const { start, end, fade } = edit
    const hasPrior = !edit.synchronous && !edits[index - 1]?.synchronous && edits[index - 1]?.end === start
    const hasNext = !edit.synchronous && !edits[index + 1]?.synchronous && edits[index + 1]?.start === end
    const direct = edit.synchronous
      ? overlapAdd(targets, reference, start, end, edit.points, rate, settings.formants)
      : undefined
    for (let i = start; i < end; i++) {
      const t = Math.min(1, hasPrior ? 1 : (i - start) / fade, hasNext ? 1 : (end - 1 - i) / fade)
      const blend = 0.5 - 0.5 * Math.cos(Math.PI * t)
      for (let c = 0; c < targets.length; c++) {
        const dry = targets[c][i]
        const wet = direct ? direct[c][i - start] : result!.channels[c][i]
        if (!Number.isFinite(wet)) throw new Error('The pitch processor returned a non-finite sample.')
        targets[c][i] = dry + blend * (wet - dry)
      }
    }
    job.progress?.((result ? 0.9 : 0.1) + ((result ? 0.1 : 0.9) * (index + 1)) / edits.length)
  }
  job.progress?.(1)
  return { pcm: { rate, channels }, from }
}
