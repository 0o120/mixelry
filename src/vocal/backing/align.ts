import { median } from '../../analysis/sync/types'
import { clamp } from '../../domain'
import { processStretch } from '../../engine/stretch-core'
import { RATE, type Job, type PCM } from '../../model'
import type { Syllable } from './analysis'
import { maxAnchors, maxPhrase, type Anchor, type Follower } from './state'

export type Match = Anchor & { score: number; leadIndex: number; takeIndex: number }
export type Report = {
  accepted: boolean
  reason: string
  matches: Match[]
  score: number
  coverage: number
  timing: number
}
export type Warp = { source: number; frame: number }
const log = (n: number) => Math.log(Math.max(1e-9, n))
const cap = (n: number) => clamp(Math.abs(n), 0, 1.5)
function center(events: Syllable[]) {
  const gap = events.slice(1).map((e, i) => e.at - events[i].at)
  const duration = events.map((e) => e.end - e.at)
  const middle = median(gap)
  const pitch = median(events.map((e) => e.pitch))
  const air = median(events.map((e) => e.air))
  const level = median(events.map((e) => e.level))
  const rhythm = gap.map((v) => log(v / middle))
  const typical = median(duration)
  const length = duration.map((v) => log(v / typical))
  const points = events.map((e, i) => ({
    before: rhythm[i - 1],
    after: rhythm[i],
    duration: length[i],
    level: e.level - level,
    air: e.air - air,
    attack: e.attack,
    pitch: e.pitch - pitch,
    voiced: e.voiced,
    noise: (e.body - e.at) / RATE,
  }))
  const spread = (v: number[]) => Math.sqrt(v.reduce((sum, z) => sum + Math.min(z * z, 1), 0) / v.length)
  const noiseFloor = median(points.map((p) => p.noise))
  let repeats = false
  for (let lag = 2; lag <= Math.min(12, Math.floor(events.length / 2)); lag++) {
    const errors = points.slice(lag).map((p, i) => {
      const q = points[i]
      return (
        Math.abs((p.after ?? q.after) - q.after) +
        Math.abs(p.duration - q.duration) +
        4 * Math.abs(p.noise - q.noise) +
        Math.abs(p.air - q.air) / 20 +
        Math.abs(p.pitch - q.pitch) / 12
      )
    })
    if (errors.length >= 3 && errors.filter((e) => e < 0.11).length >= errors.length * 0.85) repeats = true
  }
  return {
    middle,
    points,
    distinct: repeats
      ? 0
      : Math.max(spread(rhythm), spread(length), spread(points.map((v) => (v.noise - noiseFloor) * 5))),
  }
}
type Feature = ReturnType<typeof center>['points'][number]
function cost(a: Feature, b: Feature) {
  const neighboring = (x: number | undefined, y: number | undefined) =>
    x === undefined || y === undefined ? Number(x !== y) * 0.4 : cap((x - y) * 2.5)
  const rhythm = neighboring(a.before, b.before) + neighboring(a.after, b.after)
  const body = cap((a.duration - b.duration) * 2.3)
  const texture = cap((a.level - b.level) / 9) + cap((a.air - b.air) / 9) + cap((a.attack - b.attack) / 10)
  const articulation = cap((a.noise - b.noise) * 12) + cap((a.voiced - b.voiced) * 2)
  // The pitch contour is weak evidence only. Different singers, registers
  // and inversions may place a syllable on quite different frequencies.
  return (
    rhythm * 0.29 + body * 0.39 + texture * 0.095 + articulation * 0.145 + cap((a.pitch - b.pitch) / 6) * 0.09
  )
}
function rejected(reason: string): Report {
  return { accepted: false, reason, matches: [], score: 0, coverage: 0, timing: 0 }
}

/** Global monotonic alignment of attacks, articulation and normalized
 * neighboring intervals. Both omission directions have a cost, so a
 * repeated or missing syllable need not shift every later anchor. */
export function matchSyllables(lead: Syllable[], take: Syllable[], job: Job = {}): Report {
  const n = lead.length,
    m = take.length
  if (Math.min(n, m) < 4)
    return rejected('Find at least four vocal attacks on each take or mark two matching points by hand.')
  if (Math.max(n, m) > maxAnchors) return rejected('Choose a shorter phrase with fewer attacks.')
  const a = center(lead),
    b = center(take)
  const tempo = a.middle / b.middle
  if (tempo < 0.6 || tempo > 1.67)
    return rejected('The typical gaps between syllables differ too much for automatic alignment.')
  const width = m + 1
  const left = new Float64Array((n + 1) * width),
    right = new Float64Array(left.length)
  const costs = new Float32Array(n * m)
  const skip = 0.59
  for (let i = 0; i <= n; i++) {
    job.signal?.throwIfAborted()
    for (let j = 0; j <= m; j++) {
      const k = i * width + j
      if (!i || !j) {
        left[k] = (i + j) * skip
        continue
      }
      const pair = cost(a.points[i - 1], b.points[j - 1])
      costs[(i - 1) * m + j - 1] = pair
      left[k] = Math.min(left[k - width - 1] + pair, left[k - width] + skip, left[k - 1] + skip)
    }
  }
  for (let i = n; i >= 0; i--) {
    for (let j = m; j >= 0; j--) {
      const k = i * width + j
      if (i === n || j === m) {
        right[k] = (n - i + m - j) * skip
        continue
      }
      right[k] = Math.min(
        right[k + width + 1] + costs[i * m + j],
        right[k + width] + skip,
        right[k + 1] + skip,
      )
    }
  }
  const optimum = left.at(-1)!
  let i = n,
    j = m
  const pairs: Match[] = []
  while (i && j) {
    const k = i * width + j,
      pair = costs[(i - 1) * m + j - 1]
    const diag = left[k - width - 1] + pair,
      down = left[k - width] + skip,
      across = left[k - 1] + skip
    if (diag <= Math.min(down, across) + 1e-6) {
      i--
      j--
      // Cost of the best complete path that does not use this pairing.
      // Consider alternate assignments and deletion of this lead landmark.
      let other = Infinity
      for (let h = 0; h <= m; h++) {
        const q = i * width + h
        other = Math.min(other, left[q] + skip + right[q + width])
        if (h !== j && h < m) other = Math.min(other, left[q] + costs[i * m + h] + right[q + width + 1])
      }
      const margin = clamp((other - optimum) / 0.48, 0, 1)
      const score = clamp(1 - pair * 0.82, 0, 1) * (0.35 + 0.65 * margin)
      pairs.push({ lead: lead[i].at, take: take[j].at, leadIndex: i, takeIndex: j, score })
    } else if (down < across) i--
    else j--
  }
  pairs.reverse()
  const matches = pairs.filter((p) => p.score >= 0.46)
  const coverage = matches.length / Math.max(n, m)
  const errors: number[] = []
  let safe = true
  for (let i = 1; i < matches.length; i++) {
    const p = matches[i - 1],
      q = matches[i]
    const slope = (q.lead - p.lead) / (q.take - p.take)
    if (slope < 0.55 || slope > 1.82) safe = false
    errors.push(Math.abs(log(slope / tempo)))
  }
  const timing = errors.length ? median(errors) : 1
  const mean = matches.reduce((sum, p) => sum + p.score, 0) / Math.max(1, matches.length)
  const score = mean * Math.sqrt(coverage)
  let reason = ''
  if (Math.min(a.distinct, b.distinct) < 0.095)
    reason = 'These syllables are too repetitive to distinguish reliably.'
  else if (coverage < 0.72 || matches.length < 4)
    reason = 'Too few matching attacks. Choose the same words on both takes.'
  else if (!safe || timing > 0.22) reason = 'The proposed timing varies too sharply between syllables.'
  else if (score < 0.62) reason = 'The articulation match is uncertain. Choose more distinctive material.'
  return { accepted: !reason, reason, matches, coverage, score, timing }
}

export function alignment(
  lead: { start: number; length: number },
  take: { start: number; length: number },
  settings: Follower,
) {
  const { anchors, strength, delayMs } = settings
  if (anchors.length < 2 || anchors.length > maxAnchors)
    throw Error('Mark at least two corresponding attacks before aligning.')
  const moved = anchors.map((pin) => {
    if (
      !Number.isSafeInteger(pin.lead) ||
      pin.lead < 0 ||
      pin.lead >= lead.length ||
      !Number.isSafeInteger(pin.take) ||
      pin.take < 0 ||
      pin.take >= take.length
    )
      throw Error('Keep every anchor inside the two phrases.')
    const at = take.start + pin.take,
      target = lead.start + pin.lead
    return { frame: Math.round(at + ((target - at) * strength) / 100 + delayMs * 48), source: pin.take }
  })
  const first = moved[0],
    last = moved.at(-1)!
  const start = Math.max(0, first.frame - first.source)
  const length = last.frame - start + take.length - last.source
  if (!Number.isSafeInteger(length) || length < 1 || length > 2 * maxPhrase || start + length > 1e12)
    throw Error('This alignment would exceed the available duration.')
  const base = [{ source: 0, frame: 0 }]
  for (let i = 0; i < moved.length; i++) {
    const pin = moved[i]
    const frame = pin.frame - start,
      source = pin.source
    if (i === 0 && source === 0 && frame === 0) continue
    if (
      (i && anchors[i].lead - anchors[i - 1].lead < 1440) ||
      (i && anchors[i].take - anchors[i - 1].take < 1440)
    )
      throw Error('Keep anchors in order and at least 30 ms apart on each performance.')
    base.push({ frame, source })
  }
  base.push({ frame: length, source: take.length })
  const points = protectAttacks(base)
  return { start, length, points }
}

/** Add unit-slope guards around each syllable while keeping the remaining
 * segment in a conservative 0.5–2.0 stretch range. */
export function protectAttacks(base: Warp[]) {
  const out: Warp[] = [base[0]]
  for (let i = 1; i < base.length; i++) {
    const a = base[i - 1],
      b = base[i]
    const x = b.source - a.source,
      y = b.frame - a.frame
    if (x < 1 || y < 1 || x / y < 0.5 || x / y > 2)
      throw Error('This anchor would cross another or stretch a segment beyond 2×. Move or remove it.')
    if (Math.abs(x - y) > 1) {
      const available = Math.max(0, Math.min(x * 0.44, y * 0.44, 2 * y - x, 2 * x - y))
      const left = i === 1 ? 0 : Math.floor(Math.min(0.027 * RATE, available * 0.7))
      const right = i === base.length - 1 ? 0 : Math.floor(Math.min(0.012 * RATE, available - left))
      if (left > 48) out.push({ source: a.source + left, frame: a.frame + left })
      if (right > 48) out.push({ source: b.source - right, frame: b.frame - right })
    }
    out.push(b)
  }
  return out
}

export function alignAudio(kernel: string, pcm: PCM, plan: ReturnType<typeof alignment>, job: Job = {}) {
  if (plan.points.every((p) => p.frame === p.source))
    return { rate: pcm.rate, channels: pcm.channels.map((c) => c.slice()) }
  return processStretch(
    kernel,
    pcm,
    { length: plan.length, semitones: 0, quality: 'studio', anchors: plan.points },
    job,
  )
}
