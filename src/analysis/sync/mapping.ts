import { clamp, mapSource } from '../../domain'
import { Envelope, sliceFades } from '../../engine/math'
import { type Asset, type AudioClip, type Lane } from '../../model'
import { median, type Alignment, type Anchor, type Probe } from './types'

export type Relation = { offset: number; slope: number; anchors?: Anchor[] }
export type Correction = 'shift' | 'clock' | 'anchors'
const EPS = 1e-7
const originalTime = (anchor: Anchor) => anchor.at + anchor.lag

/** For a reference-local frame x, the corresponding target-local frame
 * is x + lag(x). A positive offset means the target event arrived late. */
function segment(points: Anchor[], value: number, inverse = false) {
  let lo = 0,
    hi = points.length - 1
  while (hi - lo > 1) {
    const m = Math.floor((lo + hi) / 2)
    if ((inverse ? originalTime(points[m]) : points[m].at) <= value) lo = m
    else hi = m
  }
  return lo
}

export function interval(a: Anchor, b: Anchor) {
  return (b.lag - a.lag) / (b.at - a.at)
}

export function slopeAt(model: Relation, at: number) {
  const knots = model.anchors
  if (!knots?.length) return model.slope
  const i = segment(knots, at)
  return interval(knots[i], knots[i + 1])
}

export function lagAt(model: Relation, at: number) {
  const knots = model.anchors
  if (!knots?.length) return model.offset + model.slope * at
  const i = segment(knots, at)
  return knots[i].lag + (at - knots[i].at) * interval(knots[i], knots[i + 1])
}

export function referenceTime(model: Relation, source: number) {
  const knots = model.anchors
  if (!knots?.length) return (source - model.offset) / (1 + model.slope)
  const i = segment(knots, source, true),
    a = knots[i]
  return a.at + (source - originalTime(a)) / (1 + interval(a, knots[i + 1]))
}

export function anchored(anchors: Anchor[]): Relation {
  if (anchors.length < 2) throw new Error('Keep at least two distinct timing anchors.')
  for (let i = 0; i < anchors.length; i++) {
    const anchor = anchors[i],
      previous = anchors[i - 1]
    if (
      !Number.isFinite(anchor.at) ||
      !Number.isFinite(anchor.lag) ||
      (previous && (anchor.at <= previous.at || Math.abs(interval(previous, anchor)) > 0.03 + EPS))
    ) {
      throw new Error('The proposed anchors exceed 3% drift or cross each other.')
    }
  }
  const model = { slope: interval(anchors[0], anchors.at(-1)!), anchors, offset: 0 }
  model.offset = lagAt(model, 0)
  return model
}

export function fitLine(probes: Anchor[]) {
  const slopes: number[] = []
  for (let i = 0; i < probes.length; i++)
    for (let j = i + 1; j < probes.length; j++) {
      if (probes[j].at > probes[i].at) slopes.push(interval(probes[i], probes[j]))
    }
  let slope = median(slopes)
  let offset = median(probes.map((probe) => probe.lag - slope * probe.at))
  const limit = probes.at(-1)?.at ?? 0
  if (Math.abs(slope) * limit < 0.025) {
    slope = 0
    offset = median(probes.map((probe) => probe.lag))
  }
  if (Math.abs(offset - Math.round(offset)) < 0.002) offset = Math.round(offset)
  return { slope, offset }
}

export function proposal(report: Alignment, action: Correction, anchors = report.anchors): Relation {
  if (!report.match) throw new Error('The proposed shift is not reliable.')
  const reliable = report.probes.filter((probe) => probe.accepted)
  if (!reliable.length) throw new Error('No accepted observations remain.')
  if (action === 'anchors' && anchors?.length) return anchored(anchors)
  if (action === 'shift') return { slope: 0, offset: median(reliable.map((p) => p.lag)) }
  return report.anchors?.length ? fitLine(reliable) : { offset: report.offset, slope: report.slope }
}

export function commonRange(model: Relation, reference: number, target: number) {
  return {
    start: Math.max(0, Math.ceil(referenceTime(model, 0) - EPS)),
    end: Math.min(reference, Math.floor(referenceTime(model, target) + EPS)),
  }
}

/** Retain original automation values and map their times into the new
 * clip. A trimmed envelope begins at its previous value at the cut. */
function retimeLane(
  lane: Lane,
  from: number,
  length: number,
  retime: (t: number) => number,
  changeDb: number,
): Lane {
  if (!lane.points.length) return { ...lane }
  const next = new Map<number, (typeof lane.points)[number]>()
  const delta = lane.param === 'gainDb' ? changeDb : 0
  const envelope = new Envelope(lane.points)
  if (from > 0) next.set(0, { frame: 0, value: envelope.at(from) + delta, curve: 0 })
  for (const point of lane.points) {
    if (point.frame < from) continue
    const frame = clamp(Math.round(retime(point.frame)), 0, length)
    next.set(frame, { ...point, frame, value: point.value + delta })
  }
  return { ...lane, points: [...next.values()] }
}

export function place(
  ref: AudioClip,
  target: AudioClip,
  model: Relation,
  asset: Pick<Asset, 'frames' | 'rate'>,
  levelDb?: number,
): AudioClip {
  if (target.picture)
    throw new Error('Bounce a picture-linked target to audio before applying timing changes.')
  if (Math.abs(model.slope) > 0.03 + EPS || !Number.isFinite(model.slope) || !Number.isFinite(model.offset))
    throw new Error('Clock correction is outside the supported range.')
  const ideal = ref.start + referenceTime(model, 0)
  // Arrangement frames stay integral. Keep a fractional residual in the
  // source offset, where it is evaluated by the engine's interpolation bank.
  const start = Math.max(0, Math.ceil(ideal - EPS))
  const idealEnd = ref.start + referenceTime(model, target.length)
  // Reverse playback stores its phase at the last audible sample. Use
  // the last integral frame whose source position is still in the clip.
  // Rounding the exclusive endpoint can otherwise put that phase below 0
  // and move every sample when the negative offset is clamped.
  const end = target.reverse
    ? Math.floor(ref.start + referenceTime(model, target.length - 1) + EPS) + 1
    : Math.round(idealEnd)
  const length = end - start
  if (length < 1) throw new Error('This correction would put the entire target before the project start.')
  const toClip = (prior: number) => ref.start + referenceTime(model, prior) - start
  const timelineAt = (frame: number) => {
    const t = start - ref.start + frame
    return t + lagAt(model, t)
  }
  // Warp points live in ascending, forward coordinates. Convert the new
  // source-side abscissa to playback time, apply the correction, and
  // mirror the result back through the original clip's own duration.
  const nativeFrame = (time: number) => (target.reverse ? length - 1 - time : time)
  const oldNative = (time: number) => (target.reverse ? target.length - 1 - time : time)
  const priorAt = (frame: number) => oldNative(timelineAt(nativeFrame(frame)))
  const atSource = (frame: number) =>
    clamp(mapSource(target, asset.rate, clamp(priorAt(frame), 0, target.length)), 0, asset.frames)
  const from = clamp(timelineAt(0), 0, target.length)
  const offset = atSource(0)
  if (offset >= asset.frames) throw new Error('The target has no remaining source frames.')
  const originalFades = sliceFades(target, from, target.length - from)
  const fadeIn = originalFades.fadeIn ? clamp(Math.round(toClip(from + originalFades.fadeIn)), 0, length) : 0
  const fadeOut = originalFades.fadeOut
    ? clamp(length - Math.round(toClip(target.length - originalFades.fadeOut)), 0, length)
    : 0
  const gainDb = levelDb === undefined ? target.gainDb : clamp(ref.gainDb + levelDb, -120, 48)
  const result: AudioClip = {
    ...target,
    ...originalFades,
    fadeIn,
    fadeOut,
    start,
    length,
    offset,
    gainDb,
    speed: target.speed * (1 + model.slope),
  }
  if (!result.fadeRange) delete result.fadeRange
  delete result.startTick
  delete result.lengthTicks
  if (target.hits)
    result.hits = [
      ...new Set(target.hits.map((t) => Math.round(toClip(t))).filter((t) => t >= 0 && t < length)),
    ]
  if (target.automation)
    result.automation = target.automation.map((l) =>
      retimeLane(l, from, length, toClip, gainDb - target.gainDb),
    )
  if (model.anchors?.length || target.warp?.length) {
    const frames = [
      0,
      ...(model.anchors ?? []).map((point) => nativeFrame(ref.start + point.at - start)),
      ...(target.warp ?? []).map((point) => nativeFrame(toClip(oldNative(point.frame)))),
      length,
    ].filter((frame) => frame >= 0 && frame <= length)
    if (priorAt(length) > target.length + EPS && length > 1) frames.push(length - 1)
    frames.sort((a, b) => a - b)
    const warp: { frame: number; source: number }[] = []
    for (const frame of frames) {
      const last = warp.at(-1)
      if (last && frame - last.frame < EPS) continue
      const source = atSource(frame)
      if (last && source <= last.source) {
        if (frame === length && Math.abs(source - last.source) < EPS) {
          last.frame = frame
          continue
        }
        throw new Error('A source anchor would cross another anchor. Print this clip before aligning it.')
      }
      warp.push({ frame, source })
    }
    result.warp = warp
  }
  return result
}

/** Longest physically plausible sequence. Isolated outliers cannot
 * displace a larger, internally consistent set of measurements. */
export function coherent(probes: Probe[]) {
  const candidates = probes.filter((p) => !p.reason && Math.abs(p.score) >= 0.55)
  if (!candidates.length) return []
  const sign = median(candidates.map((p) => Math.sign(p.score)))
  const list = candidates.filter((p) => Math.sign(p.score) === sign)
  if (list.length < candidates.length * 0.8) return []
  const chains: Probe[][] = []
  for (let i = 0; i < list.length; i++) {
    let before: Probe[] = []
    for (let j = 0; j < i; j++) {
      if (Math.abs(interval(list[j], list[i])) <= 0.03 + EPS && chains[j].length > before.length)
        before = chains[j]
    }
    chains.push([...before, list[i]])
  }
  return chains.sort((a, b) => b.length - a.length)[0] ?? []
}
