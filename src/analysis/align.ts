import { RATE, type AudioClip, type Job, type Project } from '../model'
import { clamp } from '../domain'
import type { TempoMap } from '../engine/time'
import { loudest, type Region } from './read'
import {
  coherent,
  commonRange,
  fitLine,
  lagAt,
  place,
  proposal,
  type Correction,
  type Relation,
} from './sync/mapping'
import { globallyRepetitive, probe } from './sync/probe'
import { trackCurve, validateTiming, verifyAudio } from './sync/verify'
import { median, type Alignment, type Probe } from './sync/types'

export type { Alignment, Probe } from './sync/types'
export { median } from './sync/types'

function unusable(reason: string, probes: Probe[] = []): Alignment {
  return {
    match: false,
    reason,
    offset: 0,
    slope: 0,
    polarity: 0,
    probes: probes.map((p) => ({ ...p, accepted: false, reason: p.reason ?? 'Not confirmed' })),
    score: 0,
    gainDb: 0,
    nullDb: 0,
  }
}

function centers(duration: number, half: number, step: number) {
  const count = duration > RATE * 60 ? 25 : duration > RATE * 10 ? 17 : duration > RATE ? 11 : 5
  const pad = Math.max(half * step + 4, Math.min(RATE * 0.6, duration * 0.08))
  const sequence = Array.from({ length: count }, (_, i) => pad + ((duration - 2 * pad) * i) / (count - 1))
  if (duration > RATE * 60) sequence.push(RATE * 2, RATE * 5, RATE * 12)
  return [...new Set(sequence.map((t) => Math.round(t / step) * step))].sort((a, b) => a - b)
}

function consistent(
  chain: Probe[],
  attempts: Probe[],
  relation: Relation,
  refLength: number,
  targetLength: number,
) {
  if (chain.length < 3) return false
  const active = commonRange(relation, refLength, targetLength)
  const inside = attempts.filter((p) => p.at >= active.start && p.at < active.end)
  const span = chain.at(-1)!.at - chain[0].at
  return chain.length >= Math.ceil(inside.length * 0.55) && span >= (active.end - active.start) * 0.45
}

/** Estimate only the timing of related waveforms. An envelope or tempo
 * match alone never qualifies a different performance for phase alignment. */
export async function align(
  ref: Region,
  target: Region,
  options: { maxLag?: number; analysisRate?: number } = {},
  job: Job = {},
): Promise<Alignment> {
  job.signal?.throwIfAborted()
  const duration = Math.min(ref.clip.length, target.clip.length)
  if (duration < RATE * 0.16) return unusable('Choose clips with at least 160 ms of common signal.')
  const rate = options.analysisRate ?? 8000
  if (![4000, 8000, 12000, 16000, 24000, 48000].includes(rate)) throw Error('Unsupported alignment rate.')
  if (!Number.isFinite(options.maxLag ?? 2)) throw Error('Enter a finite search range.')
  if (target.clip.picture) return unusable('Bounce a picture-linked target to audio before comparing it.')
  const step = RATE / rate
  const seconds = clamp(options.maxLag ?? 2, 0.003, 8)
  const seek = Math.min(Math.round(seconds * rate), Math.ceil(duration / step))
  const half = Math.max(32, Math.min(Math.round(rate * 0.085), Math.floor(duration / step / 10)))
  const channel = loudest(ref.pcm, ref.clip)
  const locations = centers(duration, half, step)
  const probes: Probe[] = []
  for (const at of locations) {
    job.signal?.throwIfAborted()
    const prior = coherent(probes)
    const predicted = prior.length >= 3 ? lagAt(fitLine(prior), at) : 0
    const centerLag = Math.abs(predicted) > seek * step * 0.5 ? predicted : 0
    probes.push(await probe(ref, target, at, rate, seek, channel, half, centerLag))
    job.progress?.((0.58 * probes.length) / locations.length)
  }
  const inliers = coherent(probes)
  const reject = (message: string) => {
    job.progress?.(1)
    return unusable(message, probes)
  }
  if (inliers.length < 3)
    return reject(
      'No reliable alignment. Too few distinct, correlated windows. Check for silence, repetition or a different performance.',
    )
  const line = fitLine(inliers)
  if (!consistent(inliers, probes, line, ref.clip.length, target.clip.length))
    return reject(
      'Reliable matches cover too little of the common audio. Keep the original timing or align manually.',
    )
  if (Math.abs(line.offset) > seconds * RATE + 1 || Math.abs(line.slope) > 0.03)
    return reject('The fitted start or drift exceeds the search limits. Review timing manually.')
  if (await globallyRepetitive(ref, inliers, channel))
    return reject(
      'Repetitive timing cues have multiple plausible offsets. Choose a section with unique transients.',
    )
  const polarity = Math.sign(median(inliers.map((p) => p.score)))
  const score = median(inliers.map((p) => Math.abs(p.score)))
  if (!polarity || score < 0.65)
    return reject('The waveform match is too weak for automatic phase alignment.')
  for (const p of probes) {
    p.accepted = inliers.includes(p)
    if (!p.accepted && !p.reason) p.reason = 'Inconsistent timing or polarity'
  }
  let relation: Relation = line
  const worst = Math.max(...inliers.map((p) => Math.abs(p.lag - lagAt(line, p.at))))
  if (worst > 0.72) {
    if (inliers.length < 7 || score < 0.72)
      return reject('Timing varies without enough reliable anchors. Keep the original performance.')
    const curve = await trackCurve(ref, target, inliers, channel, polarity, job)
    if (!curve)
      return reject('The timing has an abrupt jump. Split at the edit and measure each section separately.')
    relation = curve
  }
  job.progress?.(0.73)
  for (const point of probes) point.residual = point.lag - lagAt(relation, point.at)
  const checks = await validateTiming(ref, target, relation, channel, polarity, job)
  if (!checks?.match)
    return reject('Independent checks disagree with the proposed timing. No correction was applied.')
  const measured = await verifyAudio(ref, target, relation, checks.checks, channel, polarity, job)
  job.signal?.throwIfAborted()
  if (!measured || measured.correlation * polarity < 0.58)
    return reject('The dry channels disagree in polarity or timing. Check the channel mapping.')
  job.progress?.(1)
  return {
    match: true,
    reason: 'Consistent timing at ' + inliers.length + ' of ' + locations.length + ' probes',
    ...relation,
    polarity,
    score: checks.score,
    channel,
    probes,
    checks: checks.checks,
    coverage: checks.coverage,
    peakError: checks.peakError,
    rmsError: checks.rmsError,
    gainDb: measured.gainDb,
    nullDb: measured.nullDb,
    rawNullDb: measured.rawNullDb,
    samples: measured.samples,
    inspectedFrames: measured.inspectedFrames,
  }
}

export function applyAlignment(
  ref: AudioClip,
  target: AudioClip,
  report: Alignment,
  _map: TempoMap,
  assets: Project['assets'],
  speed: boolean,
  matchLevel = false,
  correction?: Correction,
): AudioClip {
  const relation = proposal(
    report,
    correction ?? (speed ? (report.anchors?.length ? 'anchors' : 'clock') : 'shift'),
  )
  const asset = assets[target.assetId]
  if (!asset) throw new Error('Relink the target media first.')
  return place(ref, target, relation, asset, matchLevel ? report.gainDb : undefined)
}
