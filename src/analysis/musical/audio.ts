import { sourceAt } from '../../engine/pages'
import { nativeChannel, stereoClip } from '../../channels'
import { RATE, type Job } from '../../model'
import type { MusicOptions } from '../music'
import { view, type Region } from '../read'

export function limits(region: Region, seconds: number, options: MusicOptions) {
  const start = Math.max(0, Math.round(options.start ?? 0))
  const stop = Math.min(
    Math.round(options.end ?? region.clip.length),
    region.clip.length,
    start + RATE * seconds,
  )
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(stop) || stop <= start)
    throw new Error('Select an interval inside the audio clip.')
  return { start, stop }
}

/** Compare only the analyzed interval. Reading the decimated min/max pairs
 * is sufficient for selection, but all analysis below reads real samples. */
export function analysisChannel(region: Region, start: number, stop: number, option?: number) {
  const { clip, pcm } = region
  const channels = pcm.stream?.channels ?? pcm.channels.length
  const left = nativeChannel(clip, 0, channels),
    right = nativeChannel(clip, 1, channels)
  if (![left, right].every((c) => Number.isInteger(c) && c >= 0 && c < channels))
    throw new Error('Choose an available source channel.')
  if (option !== undefined && option !== left && option !== right)
    throw new Error('Choose a reference channel from the clip’s current mapping.')
  if (option !== undefined) return option
  if (!stereoClip(clip, channels) || !pcm.channels[left] || !pcm.channels[right]) return left
  const a = sourceAt(clip, start, pcm.rate / RATE)
  const b = sourceAt(clip, stop - 1, pcm.rate / RATE)
  const block = pcm.stream?.previewStride ?? 1,
    stride = pcm.stream ? 2 : 1
  const lo = Math.max(0, Math.floor(Math.min(a, b) / block) * stride)
  const hi = Math.min(pcm.channels[left].length, (Math.floor(Math.max(a, b) / block) + 1) * stride)
  let balance = 0
  for (let i = lo; i < hi; i++) balance += pcm.channels[right][i] ** 2 - pcm.channels[left][i] ** 2
  return balance > 0 ? right : left
}

/** Read an audible clip-local view with native offsets, reverse and stretch
 * anchors. Bound each read independently of sample rate and channel count. */
export async function analysisSignal(
  region: Region,
  start: number,
  stop: number,
  job: Job,
  channel?: number,
) {
  const { pcm, clip } = region
  const which = analysisChannel(region, start, stop, channel)
  const mono = { pcm, clip: { ...clip, channel: which, channelRight: undefined } }
  const count = stop - start
  if (
    !pcm.stream &&
    pcm.rate === RATE &&
    clip.speed === 1 &&
    !clip.reverse &&
    !clip.warp?.length &&
    Number.isInteger(clip.offset) &&
    clip.offset + stop <= pcm.channels[which].length
  ) {
    job.signal?.throwIfAborted()
    return pcm.channels[which].subarray(clip.offset + start, clip.offset + stop)
  }
  const samples = new Float32Array(count)
  const channels = pcm.stream?.channels ?? pcm.channels.length
  const ratio = pcm.rate / RATE
  for (let position = start; position < stop;) {
    job.signal?.throwIfAborted()
    let block = Math.min(RATE * 4, stop - position)
    const left = sourceAt(clip, position, ratio)
    while (block > 1) {
      const right = sourceAt(clip, position + block - 1, ratio)
      if ((Math.abs(right - left) + 520) * channels * 4 < 48 * 1024 * 1024) break
      block = Math.max(1, Math.floor(block / 2))
    }
    const data = await view(mono, position, block, RATE, which)
    samples.set(data, position - start)
    position += block
    job.progress?.((position - start) / count)
  }
  return samples
}
