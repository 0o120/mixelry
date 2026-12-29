import { clamp, mapSource } from '../../domain'
import { checkStretchGeometry } from '../../storage/stretch'
import { chordIndex } from '../../harmony/resolve'
import { qualities, type ChordChange } from '../../harmony/state'
import type { TempoMap } from '../../engine/time'
import { RATE, type Asset, type AudioClip, type Project } from '../../model'
import { scales } from '../../notes'
import type { Contour, Pitch, PitchNote } from '../music'
import { median } from '../align'
import { pitchOf } from './pitchDetection'
import { keyProfile } from './key'
import { autoTune, corrections, type Adjustments, type TuningSettings } from './tuning'
import {
  checkNotes,
  MAX_BLOCKS,
  validateVocalEdit,
  type VocalBlock,
  type VocalEdit,
  type VocalPlan,
  type Geometry,
} from './vocal-state'
import type { TimingAnchor } from './retime'

export const defaults: TuningSettings = { strength: 100, flatten: 0, transitionMs: 20, formants: true }
export type Edge = 'start' | 'move' | 'end'
const minimum = Math.round(0.04 * RATE)
export function editLimit(c: AudioClip, asset: Asset | undefined, data: Contour, retime: boolean) {
  if (!asset) return 'Relink the original in Projects before editing.'
  if (asset.channels > 8) return 'For sources over eight channels, bounce the selected pair before tuning.'
  if (retime && (asset.rate < 8000 || asset.rate > 192000))
    return 'Timing edits need an 8–192 kHz source. Bounce to a supported rate first.'
  if (c.warp && c.warp.length > 16384)
    return 'Bounce this very dense time map before editing individual notes.'
  try {
    checkStretchGeometry(c, asset)
  } catch {
    return 'Trim or bounce this source to a forward, increasing time map before editing.'
  }
  const at = (x: number) => mapSource(c, asset.rate, c.reverse ? c.length - x : x)
  const a = at(data.start),
    b = at(data.stop)
  const first = Math.max(0, Math.floor(Math.min(a, b)) - 512)
  const end = Math.min(asset.frames, Math.ceil(Math.max(a, b)) + 512)
  if ((end - first) * asset.channels * 4 > 96 * 1024 ** 2)
    return 'This scan exceeds the 96 MiB native editing limit. Choose a shorter selection and track again.'
  return ''
}
const block = (n: PitchNote): VocalBlock => ({ ...n, outStart: n.start, outEnd: n.end })
export function beginPlan(data: Contour, range = 0): VocalPlan {
  return {
    notes: data.notes.map(block),
    settings: { ...defaults },
    range,
    root: 0,
    scale: 'Chromatic',
    confidence: 85,
  }
}

export function noteKey(notes: PitchNote[]) {
  const chroma = new Float64Array(12)
  let duration = 0
  for (const n of notes) {
    const weight = Math.min(0.95, (n.end - n.start) / RATE) * n.confidence ** 2
    chroma[n.midi % 12] += weight
    duration += weight
  }
  const rank = keyProfile(chroma, Math.min(1, duration / 0.5))
  return rank.keys.length ? rank : { ...rank, key: 'Uncertain', keyScore: 0 }
}
export function chordFor(song: readonly ChordChange[], map: TempoMap, offset: number, n: VocalBlock) {
  const index = chordIndex(song, map.frameToTick(offset + n.outStart) + 1e-8)
  return song[index]
}
function closest(note: VocalBlock, chord: ChordChange) {
  const raw = pitchOf(note)
  let best = 128
  for (const interval of qualities[chord.quality]) {
    const base = (chord.root + interval) % 12
    const pitch = base + 12 * clamp(Math.round((raw - base) / 12), 0, Math.floor((127 - base) / 12))
    if (best === 128 || Math.abs(pitch - raw) < Math.abs(best - raw)) best = pitch
  }
  return best
}

export function planTune(
  data: Contour,
  plan: VocalPlan,
  offset: number,
  map: TempoMap,
  lane?: readonly ChordChange[],
  preset?: 'natural' | 'hard',
): VocalPlan {
  const candidates = autoTune(
    { ...data, notes: plan.notes },
    plan.root,
    plan.scale,
    plan.confidence / 100,
    plan.custom,
  )
  const settings =
    preset === 'natural'
      ? { strength: 70, flatten: 12, transitionMs: 36, formants: true }
      : preset === 'hard'
        ? { strength: 100, flatten: 100, transitionMs: 4, formants: true }
        : plan.settings
  const notes = plan.notes.map((n, i) => {
    if (n.protect) return n
    if (!Object.hasOwn(candidates, i)) {
      if (!n.automatic) return n
      const untouched = { ...n }
      delete untouched.target
      delete untouched.automatic
      return untouched
    }
    const chord = lane && chordFor(lane, map, offset, n)
    const target = chord && chord.quality !== 'none' ? closest(n, chord) : n.midi + candidates[i]
    if (preset) {
      const next = { ...n, target: n.target ?? target, automatic: n.target === undefined || !!n.automatic }
      delete next.vibrato
      return next
    }
    return { ...n, target, automatic: true }
  })
  return { ...plan, settings, notes }
}

export function pitchTarget(n: VocalBlock, settings: TuningSettings) {
  const dry = pitchOf(n)
  return n.target === undefined || n.protect ? dry : dry + ((n.target - dry) * settings.strength) / 100
}
export function adjustNote(
  plan: VocalPlan,
  index: number,
  values: Partial<Pick<VocalBlock, 'target' | 'vibrato' | 'formant'>>,
) {
  const before = plan.notes[index]
  if (!before || before.protect) return plan
  const next = { ...before, ...values }
  delete next.automatic
  if ('target' in values && values.target === undefined) {
    delete next.formant
    delete next.vibrato
    delete next.target
  } else {
    next.target = clamp(
      next.target ?? pitchOf(before),
      Math.max(0, next.midi - 23),
      Math.min(127, next.midi + 23),
    )
  }
  const notes = plan.notes.slice()
  notes[index] = next
  return { ...plan, notes }
}
export function clearNotes(plan: VocalPlan) {
  return {
    ...plan,
    notes: plan.notes.map((n) => {
      const next = { ...n, outStart: n.start, outEnd: n.end }
      delete next.target
      delete next.formant
      delete next.vibrato
      delete next.automatic
      return next
    }),
  }
}

type Pin = TimingAnchor & { fixed: boolean; noteLeft: boolean }
function pins(plan: VocalPlan, data: Contour) {
  const list: Pin[] = [{ source: data.start, frame: data.start, fixed: true, noteLeft: false }]
  function push(source: number, frame: number, fixed: boolean, noteLeft: boolean) {
    const last = list.at(-1)!
    if (source !== last.source) list.push({ source, frame, fixed, noteLeft })
    else {
      if (last.frame !== frame) throw Error('Shared note edges must stay together.')
      last.fixed ||= fixed
    }
  }
  for (const n of plan.notes) {
    push(n.start, n.outStart, !!n.protect, false)
    push(n.end, n.outEnd, !!n.protect, true)
  }
  push(data.stop, data.stop, true, false)
  return list
}

export function motion(data: Contour, plan: VocalPlan) {
  const list = pins(plan, data)
  if (list.every((p) => p.frame === p.source)) return
  return list.map(({ source, frame }) => ({ source, frame }))
}

/** The same border serves consecutive notes. Keep the output ordered,
 * clamp every neighboring stretch, and never consume a protected note. */
export function timingLimits(data: Contour, plan: VocalPlan, index: number, edge: Edge) {
  const list = pins(plan, data),
    n = plan.notes[index]
  const first = list.findIndex((p) => p.source === (edge === 'end' ? n.end : n.start))
  const last = edge === 'move' ? first + 1 : first
  if (list[first].fixed || list[last].fixed) return { low: 0, high: 0 }
  const [a, b, c, d] = [list[first - 1], list[first], list[last], list[last + 1]]
  const minSpace = (x: Pin, y: Pin) =>
    Math.max(Math.ceil((y.source - x.source) / 4), y.noteLeft ? Math.min(minimum, y.source - x.source) : 1)
  const low = Math.max(a.frame + minSpace(a, b) - b.frame, d.frame - 4 * (d.source - c.source) - c.frame)
  const high = Math.min(a.frame + 4 * (b.source - a.source) - b.frame, d.frame - minSpace(c, d) - c.frame)
  return { low, high }
}

export function moveNote(data: Contour, plan: VocalPlan, index: number, edge: Edge, delta: number) {
  const { low, high } = timingLimits(data, plan, index, edge)
  const n = plan.notes[index]
  const amount = clamp(Math.round(delta), low, high)
  if (!amount) return plan
  const move = (frame: number) =>
    (frame === n.start && edge !== 'end') || (frame === n.end && edge !== 'start') ? amount : 0
  const notes = plan.notes.map((note) => {
    const a = move(note.start),
      b = move(note.end)
    if (!a && !b) return note
    return { ...note, outStart: note.outStart + a, outEnd: note.outEnd + b }
  })
  return { ...plan, notes }
}

export function resetNote(data: Contour, plan: VocalPlan, index: number, protect = false) {
  const n = plan.notes[index]
  if (!n) return plan
  const boundaries = pins(plan, data)
  const reset = new Set<number>()
  for (const key of [n.start, n.end]) {
    const at = boundaries.findIndex((p) => p.source === key)
    for (const step of [-1, 1]) {
      for (
        let i = at;
        i >= 0 && i < boundaries.length && boundaries[i].source !== boundaries[i].frame;
        i += step
      )
        reset.add(boundaries[i].source)
    }
  }
  const notes = plan.notes.map((note, i) => {
    if (i === index) {
      const result = { ...note, outStart: note.start, outEnd: note.end, protect }
      delete result.target
      delete result.formant
      delete result.vibrato
      delete result.automatic
      return result
    }
    if (!reset.has(note.start) && !reset.has(note.end)) return note
    return {
      ...note,
      outStart: reset.has(note.start) ? note.start : note.outStart,
      outEnd: reset.has(note.end) ? note.end : note.outEnd,
    }
  })
  return { ...plan, notes }
}
function sample(
  data: Contour,
  base: VocalBlock,
  start: number,
  end: number,
  outStart: number,
  outEnd: number,
): VocalBlock {
  const points = data.points.filter((p) => p.frame >= start && p.frame < end)
  if (points.length < 2) throw Error('Each side needs at least two reliable pitch readings.')
  const central = median(points.map(pitchOf)),
    midi = Math.round(central)
  if (midi < 0 || midi > 127) throw Error('The measured center is outside the note range.')
  return {
    ...base,
    start,
    end,
    outStart,
    outEnd,
    midi,
    cents: 100 * (central - midi),
    confidence: median(points.map((p) => p.confidence)),
    velocity: Math.round(clamp(128 + 1.5 * median(points.map((p) => p.db)), 16, 127)),
    ...(base.target !== undefined ? { target: clamp(base.target, midi - 23, midi + 23) } : {}),
  }
}

export function splitNote(data: Contour, plan: VocalPlan, index: number, output: number) {
  const note = plan.notes[index]
  if (note.protect) throw Error('Unprotect this note before splitting.')
  if (plan.notes.length >= MAX_BLOCKS) throw Error('Choose a shorter passage before splitting more notes.')
  const at = Math.round(output)
  const source = Math.round(
    note.start + ((at - note.outStart) * (note.end - note.start)) / (note.outEnd - note.outStart),
  )
  if (Math.min(source - note.start, note.end - source, at - note.outStart, note.outEnd - at) < minimum)
    throw Error('Place the split at least 40 ms from each note edge.')
  const notes = plan.notes.slice()
  notes.splice(
    index,
    1,
    sample(data, note, note.start, source, note.outStart, at),
    sample(data, note, source, note.end, at, note.outEnd),
  )
  checkNotes(notes, data.start, data.stop)
  return { ...plan, notes }
}
export function canMerge(a?: VocalBlock, b?: VocalBlock) {
  return !!(
    a &&
    b &&
    !a.protect &&
    !b.protect &&
    b.start - a.end <= RATE * 0.02 &&
    Math.abs(pitchOf(a) - pitchOf(b)) <= 1.25
  )
}
export function mergeNote(data: Contour, plan: VocalPlan, index: number) {
  const a = plan.notes[index],
    b = plan.notes[index + 1]
  if (!canMerge(a, b))
    throw Error('Merge requires adjacent unprotected notes within 125 cents and a 20 ms gap.')
  const notes = plan.notes.slice()
  notes.splice(index, 2, sample(data, a, a.start, b.end, a.outStart, b.outEnd))
  checkNotes(notes, data.start, data.stop)
  return { ...plan, notes }
}

export function changesFor(data: Contour, plan: VocalPlan) {
  if (!plan.notes.length) return { pitch: [], timing: undefined, count: 0 }
  checkNotes(plan.notes, data.start, data.stop)
  const edits: Adjustments = {}
  plan.notes.forEach((n, i) => {
    if (n.target !== undefined && !n.protect) edits[i] = n.target - n.midi
  })
  const pitch = corrections({ ...data, notes: plan.notes }, edits, plan.settings, plan.notes)
  const changed = new Set(pitch.map((p) => p.start))
  for (const n of plan.notes) if (n.start !== n.outStart || n.end !== n.outEnd) changed.add(n.start)
  return { pitch, timing: motion(data, plan), count: changed.size }
}

export function editedContour(data: Contour, plan: VocalPlan): Contour {
  const points: Pitch[] = [],
    notes: PitchNote[] = []
  let i = 0
  for (const n of plan.notes) {
    const center = pitchTarget(n, plan.settings),
      midi = clamp(Math.round(center), 0, 127)
    notes.push({
      start: n.outStart,
      end: n.outEnd,
      midi,
      cents: 100 * (center - midi),
      confidence: n.confidence,
      velocity: n.velocity,
    })
    const factor =
      n.target === undefined || n.protect
        ? 1
        : 1 + (((n.vibrato ?? 100 - plan.settings.flatten) - 100) * plan.settings.strength) / 10000
    while (i < data.points.length && data.points[i].frame < n.start) i++
    while (i < data.points.length && data.points[i].frame < n.end) {
      const p = data.points[i++]
      const frame = Math.min(
        n.outEnd - 1,
        Math.round(n.outStart + ((p.frame - n.start) * (n.outEnd - n.outStart)) / (n.end - n.start)),
      )
      const value = center + (pitchOf(p) - pitchOf(n)) * factor
      points.push({ ...p, frame, midi, cents: 100 * (value - midi), hz: 440 * 2 ** ((value - 69) / 12) })
    }
  }
  return { ...data, points, notes }
}

export function geometry(c: AudioClip): Geometry {
  const { length, offset, speed, reverse, channel, channelRight, warp } = c
  return { length, offset, speed, reverse, channel, channelRight, warp }
}
/** Snap points describe attacks in clip-local playback time, independent
 * of native sample direction. Keep the exact dry positions so two rounds
 * of integer conversion never accumulate an offset on restore. */
export function timingHits(edit: VocalEdit, hits: number[], inverse = false) {
  const points: TimingAnchor[] = [{ source: 0, frame: 0 }]
  function put(input: number, output: number) {
    const source = inverse ? output : input,
      frame = inverse ? input : output
    if (points.at(-1)!.source !== source) points.push({ source, frame })
  }
  for (const n of edit.notes) {
    put(n.start, n.outStart)
    put(n.end, n.outEnd)
  }
  put(edit.geometry.length, edit.geometry.length)
  let i = 1
  return hits.map((t) => {
    while (i < points.length - 1 && points[i].source < t) i++
    const a = points[i - 1],
      b = points[i]
    return Math.round(a.frame + ((t - a.source) * (b.frame - a.frame)) / (b.source - a.source))
  })
}
export function reopen(c: AudioClip, assets: Project['assets']): AudioClip | undefined {
  const edit = c.vocalEdit
  if (!edit || c.assetId !== edit.renderedId) return
  try {
    validateVocalEdit(edit, assets)
  } catch {
    return
  }
  const g = edit.geometry
  if (
    c.length !== g.length ||
    c.offset !== g.offset ||
    c.speed !== g.speed ||
    !!c.reverse !== !!g.reverse ||
    c.channel !== g.channel ||
    c.channelRight !== g.channelRight ||
    JSON.stringify(c.warp) !== JSON.stringify(g.warp)
  )
    return
  const original = { ...c, assetId: edit.sourceId, offset: g.offset + edit.nativeBase }
  delete original.vocalEdit
  delete original.stretchSource
  if (c.warp) original.warp = c.warp.map((p) => ({ ...p, source: p.source + edit.nativeBase }))
  if (c.hits) {
    const same =
      edit.originalHits?.length === c.hits.length &&
      timingHits(edit, edit.originalHits).every((n, i) => n === c.hits![i])
    original.hits = same ? edit.originalHits!.slice() : timingHits(edit, c.hits, true)
  }
  return original
}
export function storeEdit(
  rendered: AudioClip,
  source: AudioClip,
  nativeBase: number,
  data: Contour,
  plan: VocalPlan,
): VocalEdit {
  const local = (f: number) => f - data.start
  return {
    version: 1,
    sourceId: source.assetId,
    renderedId: rendered.assetId,
    nativeBase,
    geometry: structuredClone(geometry(rendered)),
    reference: data.channel,
    ...(rendered.hits?.length && plan.notes.some((n) => n.start !== n.outStart || n.end !== n.outEnd)
      ? { originalHits: rendered.hits.slice() }
      : {}),
    ...plan,
    notes: plan.notes.map((n) => ({
      ...n,
      start: local(n.start),
      end: local(n.end),
      outStart: local(n.outStart),
      outEnd: local(n.outEnd),
    })),
  }
}
export function resumePlan(edit: VocalEdit): VocalPlan {
  return {
    notes: edit.notes,
    settings: edit.settings,
    range: edit.range,
    confidence: edit.confidence,
    root: edit.root,
    useChords: edit.useChords,
    custom: edit.custom,
    scale: Object.hasOwn(scales, edit.scale) ? edit.scale : 'Chromatic',
  }
}
