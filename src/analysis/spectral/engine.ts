import type { Job, PCM } from '../../model'
import { nativeChannel, stereoClip } from '../../channels'
import { waveHeader } from '../../media/pcm'
import { nativeRead } from '../read'
import { printMetadata, type Receipt } from './metadata'
import {
  clicks,
  FrequencyMask,
  noiseWindows,
  NoiseEstimator,
  parameters,
  type Parameters,
  type Profile,
  type Repair,
} from './dsp'

export type RepairStats = {
  frames: number
  channels: number
  rate: number
  clicks: number
  changed: number
  inputPeak: number
  outputPeak: number
  removedRms: number
  sourceRms: number
  profileWindows: number
}
export type Printed = { blob: Blob; stats: RepairStats; receipt: Receipt }

type SourceSelection = { indices: number[]; mix?: 1 | -1; right?: number }

function select(count: number, request: Repair): SourceSelection {
  const mapping = { channel: request.sourceChannel, channelRight: request.sourceChannelRight }
  for (const channel of [mapping.channel, mapping.channelRight]) {
    if (channel !== undefined && (!Number.isSafeInteger(channel) || channel < 0 || channel >= count))
      throw new Error('The selected input channel is unavailable.')
  }
  if (
    mapping.channelRight !== undefined &&
    (mapping.channel === undefined || mapping.channel === mapping.channelRight)
  ) {
    throw new Error('Choose two distinct source channels.')
  }
  const stereo = stereoClip(mapping, count)
  const left = nativeChannel(mapping, 0, count),
    right = nativeChannel(mapping, 1, count)
  switch (request.channel) {
    case 'left':
      return { indices: [left] }
    case 'right':
      return { indices: [right] }
    case 'mid':
      return stereo ? { indices: [left], mix: 1, right } : { indices: [left] }
    case 'side':
      if (!stereo) throw new Error('Side editing requires a stereo pair.')
      return { indices: [left], mix: -1, right }
    default:
      return {
        indices:
          mapping.channel === undefined
            ? Array.from({ length: count }, (_, i) => i)
            : stereo
              ? [left, right]
              : [left],
      }
  }
}
function plane(data: Float32Array[], index: number, mix?: 1 | -1, right = 1) {
  if (!mix) return data[index]
  const out = new Float32Array(data[0].length)
  for (let i = 0; i < out.length; i++) out[i] = 0.5 * (data[index][i] + mix * data[right][i])
  return out
}

type Read = (from: number, to: number) => Promise<Float32Array[]>

async function learn(read: Read, selected: SourceSelection, cfg: Parameters, limit: number, job: Job) {
  const points = noiseWindows(cfg)
  if (!points.length) return []
  const estimators = selected.indices.map(() => new NoiseEstimator(cfg, points.length))
  for (let first = 0; first < points.length;) {
    job.signal?.throwIfAborted()
    let last = first
    while (last < points.length - 1 && points[last + 1] + cfg.n - points[first] <= limit) last++
    const data = await read(points[first], points[last] + cfg.n)
    for (let i = 0; i < selected.indices.length; i++) {
      const input = plane(data, selected.indices[i], selected.mix, selected.right)
      for (let p = first; p <= last; p++) estimators[i].add(input, points[p] - points[first], p)
    }
    first = last + 1
    job.progress?.((first * 0.15) / points.length)
  }
  const profiles = estimators.map((value) => value.finish())
  if (!profiles.some((info) => info.meanSquare > 1e-16))
    throw new Error('The noise print is silent. Select steady room tone and retry.')
  return profiles
}

function prepare(pcm: PCM, settings: Repair) {
  const { from, to } = settings
  const total = pcm.stream?.frames ?? pcm.channels[0]?.length
  const count = pcm.stream?.channels ?? pcm.channels.length
  if (
    !Number.isSafeInteger(from) ||
    !Number.isSafeInteger(to) ||
    from < 0 ||
    to > total ||
    to <= from ||
    count < 1 ||
    count > 32
  )
    throw new Error('Choose a valid audio source range.')
  const cfg = parameters(to - from, pcm.rate, settings)
  const selected = select(count, settings)
  const limit = Math.max(cfg.n, Math.min(262144, Math.floor((12 * 1024 ** 2) / (4 * count))))
  const read: Read = async (start, end) => {
    const { channels } = await nativeRead(pcm, from + start, from + end)
    if (channels.length !== count || channels.some((samples) => samples.length !== end - start))
      throw new Error('A source block could not be read completely.')
    return channels
  }
  return { count, cfg, selected, limit, read }
}

type Plan = ReturnType<typeof prepare>

/** Global frame addresses keep overlap, window normalization, detection
 * neighborhoods and selection edges invariant across chunk boundaries. */
async function process(plan: Plan, write: (channels: Float32Array[], offset: number) => void, job: Job) {
  const { cfg, count, read, selected, limit } = plan
  const { start, end } = cfg.output
  const mask = cfg.mode === 'click' ? undefined : new FrequencyMask(cfg)
  const profiles: Profile[] = await learn(read, selected, cfg, limit, job)
  const stats: RepairStats = {
    frames: end - start,
    channels: count,
    rate: cfg.rate,
    clicks: 0,
    changed: 0,
    inputPeak: 0,
    outputPeak: 0,
    removedRms: 0,
    sourceRms: 0,
    profileWindows: profiles[0]?.windows ?? 0,
  }
  let sourcePower = 0,
    removedPower = 0,
    samples = 0
  const firstProgress = profiles.length ? 0.15 : 0
  const progress = (fraction: number) => job.progress?.(firstProgress + fraction * (1 - firstProgress))
  for (let at = start; at < end; at += limit) {
    job.signal?.throwIfAborted()
    const last = Math.min(end, at + limit)
    const relevant = at < cfg.affected.end && last > cfg.affected.start && cfg.strength > 0
    const margin = relevant ? (cfg.mode === 'click' ? 96 : cfg.n) : 0
    const origin = Math.max(0, at - margin),
      stop = Math.min(cfg.total, last + margin)
    const data = await read(origin, stop)
    const length = last - at
    const repaired = data.map((input) => input.slice(at - origin, last - origin))
    if (relevant) {
      const done = (at - start) / (end - start)
      for (let i = 0; i < selected.indices.length; i++) {
        const index = selected.indices[i]
        const signal = plane(data, index, selected.mix, selected.right)
        const step: Job = {
          signal: job.signal,
          progress: (v) => progress(done + (length * (i + v)) / selected.indices.length / (end - start)),
        }
        const difference = mask
          ? mask.process(signal, origin, at, last, profiles[i], step)
          : clicks(signal, origin, at, last, cfg, stats, step)
        for (let j = 0; j < length; j++) {
          repaired[index][j] -= difference[j]
          if (selected.mix) repaired[selected.right!][j] -= difference[j] * selected.mix
        }
      }
    }
    for (let c = 0; c < count; c++) {
      const plane = repaired[c],
        raw = data[c]
      for (let i = 0; i < length; i++) {
        const before = raw[at - origin + i],
          after = plane[i]
        const removed = before - after
        if (!Number.isFinite(before) || !Number.isFinite(after))
          throw new Error('Invalid audio in the requested region.')
        if (cfg.removed) plane[i] = removed
        if (removed !== 0) stats.changed++
        stats.inputPeak = Math.max(stats.inputPeak, Math.abs(before))
        stats.outputPeak = Math.max(stats.outputPeak, Math.abs(plane[i]))
        if (at + i >= cfg.affected.start && at + i < cfg.affected.end) {
          sourcePower += before * before
          removedPower += removed * removed
          samples++
        }
      }
    }
    job.signal?.throwIfAborted()
    write(repaired, at - start)
    progress((last - start) / (end - start))
  }
  stats.sourceRms = Math.sqrt(sourcePower / Math.max(1, samples))
  stats.removedRms = Math.sqrt(removedPower / Math.max(1, samples))
  job.signal?.throwIfAborted()
  return stats
}

/** Bounded dry-preview helper used by the existing analysis worker. */
export async function repair(pcm: PCM, settings: Repair, job: Job = {}): Promise<PCM> {
  job.signal?.throwIfAborted()
  const plan = prepare(pcm, settings)
  const frames = plan.cfg.output.end - plan.cfg.output.start
  if (frames * plan.count * 4 > 64 * 1024 ** 2)
    throw new Error('Choose a shorter preview. Full repairs stream to a file.')
  const channels = Array.from({ length: plan.count }, () => new Float32Array(frames))
  await process(plan, (data, offset) => data.forEach((plane, i) => channels[i].set(plane, offset)), job)
  return { rate: pcm.rate, channels }
}

/** Commit a complete float source, with bounded decoder and encoder scratch
 * regardless of clip length. Browser-managed output bytes grow with duration. */
export async function printRepair(
  pcm: PCM,
  settings: Repair,
  job: Job = {},
  tags: Record<string, string> = {},
): Promise<Printed> {
  job.signal?.throwIfAborted()
  const plan = prepare(pcm, settings)
  const parts: Blob[] = []
  const stats = await process(
    plan,
    (channels) => {
      const n = channels[0].length
      const bytes = new DataView(new ArrayBuffer(n * plan.count * 4))
      let at = 0
      for (let i = 0; i < n; i++)
        for (let c = 0; c < channels.length; c++) {
          bytes.setFloat32(at, channels[c][i], true)
          at += 4
        }
      parts.push(new Blob([bytes.buffer]))
    },
    job,
  )
  const { fields, receipt } = printMetadata(
    tags,
    pcm.rate,
    plan.count,
    settings.from + plan.cfg.output.start,
    stats.frames,
  )
  const header = waveHeader({
    channels: plan.count,
    rate: pcm.rate,
    frames: stats.frames,
    bits: 32,
    ...fields,
  })
  const blob = new Blob([header, ...parts], { type: 'audio/wav' })
  if (blob.size !== header.length + stats.frames * plan.count * 4)
    throw new Error('The repaired file is incomplete.')
  return { blob, stats, receipt }
}
