import { targets, type Target } from '../automation'
import { clamp, id, lane, update } from '../domain'
import { envelopeSlice, replaceEnvelope } from '../envelope-edit'
import type { Lane, Point, Range, Song, Track } from '../model'
import { address, validSnapshots, type Snapshot, type Value } from './state'

export type Control = {
  track: Track
  target: Target
  key: string
  device?: string
  problem?: string
  lane?: Lane
}
export type Punch = Range & { enter: number; leave: number }
export type Review = { stored: Value; key: string; current?: Control; problem?: string }

export function controls(song: Song) {
  const result: Control[] = []
  for (const track of [...song.tracks, song.master]) {
    const lanes = new Map(track.automation.map((l) => [l.param, l]))
    for (const target of targets(track)) {
      const param = target.param,
        source = lanes.get(param)
      const effect = param.startsWith('fx:')
        ? track.effects.find((f) => param.startsWith('fx:' + f.id + ':'))
        : undefined
      const device = effect?.type ?? (param.startsWith('instrument:') ? track.instrument?.type : undefined)
      const key = address({ track: track.id, param })
      const problem = track.frozen
        ? 'Frozen track'
        : track.locked
          ? 'Locked track'
          : effect?.locked
            ? 'Locked effect'
            : source?.disabled
              ? 'Read off'
              : undefined
      result.push({ key, track, target, device, lane: source, problem })
    }
  }
  return result
}

/** Capture the automation base. Live modulation, VCA and macro offsets
 * are still applied by the mixer, so baking them here would double them. */
export function controlAt(c: Control, frame: number) {
  const points = c.lane?.points
  return points?.length ? envelopeSlice(points, frame, frame)[0].value : c.target.value
}

export function captureValues(list: Control[], keys: Set<string>, name: string, frame: number): Snapshot {
  const values: Value[] = []
  for (const c of list) {
    if (!keys.has(c.key) || c.problem) continue
    const value = controlAt(c, frame)
    if (!Number.isFinite(value)) throw Error('Check the automation value on ' + c.track.name + '.')
    values.push({
      name: c.track.name.trim().slice(0, 160) || 'Track',
      control: c.target.name.slice(0, 180),
      track: c.track.id,
      param: c.target.param,
      device: c.device,
      value,
    })
  }
  const result = { id: id(), name: name.trim(), frame, values }
  if (!validSnapshots([result])) throw Error('Name the snapshot and choose 1 to 4,096 available controls.')
  return result
}

export function reviewValues(song: Song, snapshot: Snapshot): Review[] {
  const list = new Map(controls(song).map((item) => [item.key, item]))
  return snapshot.values.map((stored) => {
    const key = address(stored)
    const current = list.get(key)
    const limits = current?.target
    const low = limits?.param === 'gainDb' || limits?.param.startsWith('send:') ? -120 : limits?.min
    const invalid = limits && low !== undefined && (stored.value < low || stored.value > limits.max)
    const problem = !current
      ? 'Missing control'
      : (current.problem ??
        (current.device !== stored.device
          ? 'Processor changed'
          : invalid
            ? 'Outside control range'
            : undefined))
    return { key, current, stored, problem }
  })
}

export function punchLimits(range: Punch) {
  const { start, end, enter, leave } = range
  if (
    ![start, end, enter, leave].every((n) => Number.isSafeInteger(n) && n >= 0 && n <= 1e12) ||
    start >= end
  )
    throw Error('Choose a non-empty range and non-negative ramp times.')
  // A half-open interval may be just one frame long. Shrink the requested
  // ramps proportionally and retain at least one sample at the target value.
  const width = end - start - 1
  const scale = enter + leave > width ? width / (enter + leave) : 1
  const first = start + Math.round(enter * scale)
  const last = Math.max(first, end - 1 - Math.round(leave * scale))
  return { first, last, shortened: scale < 1 }
}

export function punchPoints(control: Control, range: Punch, value: number) {
  const { first, last } = punchLimits(range)
  const prior = control.lane?.points
  const points = prior?.length ? prior : [{ frame: 0, value: control.target.value, curve: 0 }]
  const edits: Point[] = []
  if (first > range.start)
    edits.push({ frame: range.start, value: controlAt(control, range.start), curve: 0 })
  edits.push({ frame: first, value, curve: 0 })
  if (last !== first) edits.push({ frame: last, value, curve: 0 })
  if (last < range.end - 1)
    edits.push({ frame: range.end - 1, value: controlAt(control, range.end - 1), curve: 0 })
  return replaceEnvelope(points, range, edits)
}

export function preparePunch(song: Song, snapshot: Snapshot, keys: Set<string>, range: Punch) {
  const limits = punchLimits(range)
  const review = reviewValues(song, snapshot)
  const paths = new Map<string, Map<string, Point[]>>()
  let written = 0
  for (const { stored, key, current, problem } of review) {
    if (problem || !current || !keys.has(key)) continue
    const byParam = paths.get(stored.track) ?? new Map<string, Point[]>()
    byParam.set(stored.param, punchPoints(current, range, stored.value))
    paths.set(stored.track, byParam)
    written++
  }
  if (!written) throw Error('Select at least one available control to write.')
  const next = update(song, (draft) => {
    for (const t of [...draft.tracks, draft.master]) {
      const items = paths.get(t.id)
      if (items) for (const [name, points] of items) lane(t, name).points = points
    }
  })
  return { next, written, review, limits }
}

export function plot(row: Review, range: Punch) {
  const c = row.current
  if (!c || row.problem) return
  const { min, max } = c.target
  const { first, last } = punchLimits(range)
  const width = Math.max(1, range.end - range.start - 1)
  const xy = (frame: number, n: number) => {
    const x = ((frame - range.start) * 144) / width
    const y = 32 - clamp((n - min) / Math.max(1e-12, max - min), 0, 1) * 30
    return x.toFixed(1) + ',' + y.toFixed(1)
  }
  const line = Array.from({ length: 49 }, (_, i) => {
    const f = range.start + i * (width / 48)
    return xy(f, controlAt(c, f))
  })
  const after = [xy(first, row.stored.value), xy(last, row.stored.value)]
  if (first > range.start) after.unshift(line[0])
  if (last < range.end - 1) after.push(line.at(-1)!)
  return { before: line.join(' '), after: after.join(' ') }
}
