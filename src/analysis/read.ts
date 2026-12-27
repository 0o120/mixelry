import { RATE, type PCM, type AudioClip } from '../model'
import { readWindow } from '../media/stream'
import { sourceAt } from '../engine/pages'
import { nativeChannel, stereoClip, type Mapping } from '../channels'

export type Region = { clip: AudioClip; pcm: PCM }
export async function nativeRead(pcm: PCM, start: number, end: number) {
  const total = pcm.stream?.frames ?? pcm.channels[0].length
  const from = Math.max(0, Math.min(total, Math.floor(start)))
  const to = Math.max(from, Math.min(total, Math.ceil(end)))
  if ((to - from) * (pcm.stream?.channels ?? pcm.channels.length) * 4 > 64 * 1024 * 1024)
    throw Error('Choose a shorter analysis interval.')
  const channels = pcm.stream
    ? await readWindow(pcm.stream, from, to)
    : pcm.channels.map((v) => v.subarray(from, to))
  return { channels, rate: pcm.rate, from }
}
/** A small clip-local analysis view. It never changes playback interpolation.
 * Box filtering suppresses high frequencies before reduction. */
export async function view(region: Region, start: number, count: number, rate: number, channel: number) {
  return (await views(region, start, count, rate, [channel]))[0]
}

/** Decode once for both sides of a mapped pair. Split wide, fast or warped
 * spans at output frame boundaries. Always compute input positions from
 * the original request to preserve sub-sample phase across read seams. */
export async function views(region: Region, start: number, count: number, rate: number, sides: number[]) {
  const { pcm, clip } = region
  if (
    !Number.isSafeInteger(count) ||
    count < 0 ||
    !Number.isFinite(start) ||
    !Number.isFinite(rate) ||
    rate <= 0
  )
    throw Error('Invalid analysis interval.')
  const channels = pcm.stream?.channels ?? pcm.channels.length
  const indices = sides.map((side) => nativeChannel(clip, side, channels))
  if (indices.some((index) => index < 0 || index >= channels || !Number.isInteger(index)))
    throw Error('The source channel is unavailable.')
  const output = sides.map(() => new Float32Array(count))
  const step = RATE / rate
  const native = (frame: number) => sourceAt(clip, frame, pcm.rate / RATE)
  const maxFrames = Math.floor(((pcm.stream ? 12 : 64) * 1024 ** 2) / (4 * channels))
  const sub = Math.min(8, Math.max(1, Math.round((pcm.rate * clip.speed) / rate)))
  async function fill(first: number, end: number): Promise<void> {
    const lo = start + first * step,
      hi = start + (end - 1) * step
    if (end <= first || hi < 0 || lo >= clip.length) return
    const a = native(Math.max(0, lo)),
      b = native(Math.min(clip.length, hi))
    const left = Math.floor(Math.min(a, b)) - 8,
      right = Math.ceil(Math.max(a, b)) + 9
    if (right - left > maxFrames && end - first > 1) {
      const mid = Math.floor((first + end) / 2)
      await fill(first, mid)
      await fill(mid, end)
      return
    }
    const read = await nativeRead(pcm, left, right)
    for (let channel = 0; channel < indices.length; channel++) {
      const data = read.channels[indices[channel]],
        out = output[channel]
      if (!data) throw Error('The source channel is unavailable.')
      for (let i = first; i < end; i++) {
        const frame = start + i * step
        if (frame < 0 || frame >= clip.length) continue
        const pos = native(frame) - read.from
        let sum = 0
        for (let k = 0; k < sub; k++) {
          const p = pos + k - (sub - 1) * 0.5,
            j = Math.floor(p),
            f = p - j
          sum += (data[j] ?? 0) * (1 - f) + (data[j + 1] ?? 0) * f
        }
        out[i] = sum / sub
      }
    }
  }
  await fill(0, count)
  return output
}
export function loudest(pcm: PCM, clip: Mapping = {}) {
  let which = 0,
    max = 0
  const count = pcm.stream?.channels ?? pcm.channels.length
  for (let c = 0; c < (stereoClip(clip, count) ? 2 : 1); c++) {
    const data = pcm.channels[nativeChannel(clip, c, count)]
    if (!data) continue
    let energy = 0
    for (let k = 0; k < data.length; k += Math.max(1, Math.floor(data.length / 250000)))
      energy += data[k] ** 2
    if (energy > max) {
      max = energy
      which = c
    }
  }
  return which
}
