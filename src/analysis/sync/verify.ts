import { PageCache, sourceAt } from '../../engine/pages'
import { AudioRegion } from '../../engine/sample'
import { RATE, type AudioClip, type Job } from '../../model'
import { nativeRead, type Region } from '../read'
import { anchored, commonRange, interval, lagAt, place, slopeAt, type Relation } from './mapping'
import { refine } from './probe'
import { median, type Alignment, type Anchor, type Probe } from './types'

const EPS = 1e-6

/** Piecewise-linear simplification keeps redundant observations out of the
 * actual clip map. Never present residuals at fitted pins as verification. */
export function reduce(points: Anchor[], tolerance = 0.28) {
  const keep = new Set([0, points.length - 1])
  const stack = [[0, points.length - 1]]
  while (stack.length) {
    const [i, j] = stack.pop()!
    let worst = tolerance,
      index = -1
    const a = points[i],
      b = points[j],
      slope = interval(a, b)
    for (let k = i + 1; k < j; k++) {
      const p = points[k],
        error = Math.abs(p.lag - a.lag - slope * (p.at - a.at))
      if (error > worst) {
        index = k
        worst = error
      }
    }
    if (index >= 0) {
      keep.add(index)
      stack.push([i, index], [index, j])
    }
  }
  return points.filter((_, i) => keep.has(i)).map(({ at, lag }) => ({ at, lag }))
}

async function observe(
  ref: Region,
  target: Region,
  model: Relation,
  at: number,
  radius: number,
  channel: number,
  sign: number,
) {
  const expected = lagAt(model, at),
    slope = slopeAt(model, at)
  let found = await refine(ref, target, at, expected, slope, radius, channel)
  if ((!found || Math.abs(found.score) < 0.55) && Math.abs(slope) > 0.0005) {
    const still = await refine(ref, target, at, expected, 0, radius, channel)
    if (still && (!found || Math.abs(still.score) > Math.abs(found.score))) found = still
  }
  const accepted = !!found && found.score * sign > 0.55
  const probe: Probe = {
    at,
    lag: found?.lag ?? expected,
    localSlope: found?.localSlope,
    score: found?.score ?? 0,
    accepted,
    residual: found ? found.lag - expected : 0,
    runnerUp: 0,
  }
  if (!accepted) probe.reason = 'No confirming fine peak'
  return probe
}

export async function trackCurve(
  ref: Region,
  target: Region,
  base: Probe[],
  channel: number,
  sign: number,
  job: Job,
) {
  let points: Anchor[] = base.slice()
  let spans: Probe[][] = []
  for (let i = 1; i < base.length; i++) {
    const a = base[i - 1],
      b = base[i]
    const flat = (v: Probe[]) => v.length === 3 && v.every((p) => Math.abs(p.lag - v[1].lag) < 0.5)
    const left = base.slice(Math.max(0, i - 3), i),
      right = base.slice(i, i + 3)
    if (flat(left) && flat(right) && Math.abs(left[1].lag - right[1].lag) > 1.5) return
    const before = base[i - 2],
      after = base[i + 1]
    // A bend in continuous time can be located more precisely by the
    // intersection of the adjacent measured tangents. Only trust these
    // when both neighboring windows independently support their rate.
    if (before && after) {
      const l = interval(before, a),
        r = interval(b, after)
      const difference = l - r,
        limit = Math.min(0.00023, Math.abs(difference) * 0.13)
      const agrees = (p: Probe, slope: number) =>
        p.localSlope !== undefined && Math.abs(p.localSlope - slope) < limit
      if (
        Math.abs(difference) * (b.at - a.at) > 2 &&
        agrees(a, l) &&
        agrees(before, l) &&
        agrees(b, r) &&
        agrees(after, r)
      ) {
        const at = Math.round(a.at + (b.lag - a.lag - (b.at - a.at) * r) / difference)
        if (at > a.at + 128 && at < b.at - 128) {
          const lag = (a.lag + l * (at - a.at) + b.lag + r * (at - b.at)) * 0.5
          points.push({ at, lag })
          continue
        }
      }
    }
    spans.push([a, b])
  }
  // Bisect only regions that need another independent observation. Bound
  // search radius and point count even on a severely edited performance.
  for (let pass = 0; pass < 5 && spans.length; pass++) {
    const next: Probe[][] = []
    for (const [a, b] of spans) {
      job.signal?.throwIfAborted()
      if (b.at - a.at < 720 || points.length >= 80) continue
      const center = Math.round((a.at + b.at) * 0.5)
      const segment = anchored([a, b])
      const radius = Math.min(192, Math.max(18, Math.ceil((b.at - a.at) * 0.012)))
      const mid = await observe(ref, target, segment, center, radius, channel, sign)
      if (!mid.accepted || Math.abs(mid.residual) < 0.34) continue
      if (Math.abs(interval(a, mid)) > 0.03 || Math.abs(interval(mid, b)) > 0.03) continue
      points.push(mid)
      next.push([a, mid], [mid, b])
    }
    spans = next
  }
  points = points.sort((a, b) => a.at - b.at)
  return anchored(reduce(points))
}

/** These windows are distinct from all initial probes and fitted knots. */
export async function validateTiming(
  ref: Region,
  target: Region,
  model: Relation,
  channel: number,
  sign: number,
  job: Job,
) {
  const coverage = commonRange(model, ref.clip.length, target.clip.length)
  const duration = coverage.end - coverage.start
  if (duration < 0.12 * RATE) return
  const count = Math.min(21, Math.max(5, Math.round(duration / (RATE * 0.58))))
  const checks: Probe[] = []
  const tests = new Map<number, { radius: number; required: boolean }>()
  for (let i = 0; i < count; i++) {
    let at = Math.round(coverage.start + (duration * (i + 0.39)) / count)
    if (model.anchors?.some((pin) => Math.abs(pin.at - at) < 128))
      at += Math.min(320, Math.floor((duration / count) * 0.12))
    tests.set(at, { radius: 36, required: false })
  }
  // A splice can hide entirely between uniform checks. Verify interpolated
  // time inside every anchor interval, especially a putative fast ramp.
  const pins = model.anchors ?? []
  for (let i = 1; i < pins.length; i++) {
    const a = pins[i - 1],
      b = pins[i],
      delta = Math.abs(a.lag - b.lag)
    const radius = Math.max(36, Math.min(256, Math.ceil(delta * 0.75)))
    const at = Math.round(a.at + 0.437 * (b.at - a.at))
    tests.set(at, { radius, required: delta > 3 })
  }
  let discontinuity = false
  for (const [at, test] of [...tests].sort(([x], [y]) => x - y)) {
    job.signal?.throwIfAborted()
    const sample = await observe(ref, target, model, at, test.radius, channel, sign)
    if (test.required && (!sample.accepted || Math.abs(sample.residual) > 2.5)) discontinuity = true
    checks.push(sample)
    job.progress?.(0.73 + (0.15 * checks.length) / tests.size)
  }
  const accepted = checks.filter((p) => p.accepted)
  const peakError = accepted.reduce((peak, p) => Math.max(peak, Math.abs(p.residual)), 0)
  const rmsError = Math.sqrt(
    accepted.reduce((sum, p) => sum + p.residual ** 2, 0) / Math.max(1, accepted.length),
  )
  const score = median(accepted.map((p) => Math.abs(p.score)))
  const match =
    !discontinuity &&
    accepted.length >= Math.ceil(0.65 * checks.length) &&
    score > 0.66 &&
    peakError < 2.5 &&
    rmsError < 0.9
  return { match, coverage, checks, peakError, rmsError, score }
}

export function dry(clip: AudioClip): AudioClip {
  return {
    ...clip,
    gainDb: 0,
    muted: false,
    fadeIn: 0,
    fadeOut: 0,
    fadeRange: undefined,
    automation: undefined,
  }
}

/** Use the live renderer's exact interpolation and channel mapping for
 * actual residual measurement, including bounded reads on streamed files. */
export async function dryWindow(region: Region, first: number, length: number) {
  const { pcm } = region
  const clip = dry(region.clip)
  let source = pcm
  if (pcm.stream) {
    const a = sourceAt(clip, first - clip.start, pcm.rate / RATE)
    const b = sourceAt(clip, first - clip.start + length - 1, pcm.rate / RATE)
    const slice = await nativeRead(pcm, Math.min(a, b) - 256, Math.max(a, b) + 257)
    source = { rate: pcm.rate, channels: slice.channels }
    clip.offset -= slice.from
    if (clip.warp) clip.warp = clip.warp.map((p) => ({ ...p, source: p.source - slice.from }))
  }
  const plan = new AudioRegion(clip, source, RATE, RATE, new PageCache())
  const left = new Float64Array(length),
    right = new Float64Array(length)
  plan.mix(left, right, first, 1, length)
  return [left, right]
}

export async function verifyAudio(
  ref: Region,
  target: Region,
  model: Relation,
  checks: Probe[],
  channel: number,
  sign: number,
  job: Job,
) {
  const frames = target.pcm.stream?.frames ?? target.pcm.channels[0].length
  const mapped = place(ref.clip, target.clip, model, { rate: target.pcm.rate, frames })
  const clean = checks.filter((p) => p.accepted)
  const chosen = new Set([0, Math.floor(clean.length / 2), clean.length - 1])
  const samples: NonNullable<Alignment['samples']> = []
  const floor = 1e-16
  let xx = 0,
    yy = 0,
    xy = 0,
    inspectedFrames = 0
  const commonStart = Math.max(mapped.start, ref.clip.start),
    commonEnd = Math.min(mapped.start + mapped.length, ref.clip.start + ref.clip.length)
  for (let i = 0; i < clean.length; i++) {
    job.signal?.throwIfAborted()
    const at = clean[i].at
    const frame = ref.clip.start + at
    const half = Math.floor(Math.min(1536, frame - commonStart, commonEnd - frame))
    if (half < 32) continue
    const length = 2 * half
    const x = await dryWindow(ref, frame - half, length)
    const y = await dryWindow({ clip: mapped, pcm: target.pcm }, frame - half, length)
    for (let k = 0; k < 2; k++)
      for (let j = 0; j < length; j++) {
        xx += x[k][j] ** 2
        yy += y[k][j] ** 2
        xy += x[k][j] * y[k][j]
      }
    if (chosen.has(i)) {
      const span = Math.min(640, half)
      samples.push({
        at,
        left: Float32Array.from(x[channel].subarray(half - span, half + span)),
        right: Float32Array.from(y[channel].subarray(half - span, half + span)),
      })
    }
    inspectedFrames += length
    job.progress?.(0.88 + (0.12 * (i + 1)) / clean.length)
  }
  if (!(xx > EPS && yy > EPS)) return
  const correlation = xy / Math.sqrt(xx * yy)
  const gainDb = 10 * Math.log10(xx / yy)
  const nullDb = 10 * Math.log10(Math.max(floor, 2 - 2 * sign * correlation))
  const rawNullDb = 10 * Math.log10(Math.max(floor, (xx - 2 * xy + yy) / xx))
  return { correlation, gainDb, nullDb, rawNullDb, samples, inspectedFrames }
}
