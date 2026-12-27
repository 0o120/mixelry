import { nativeRead, views, type Region } from '../read'
import { RATE } from '../../model'
import { nativeChannel } from '../../channels'

/** The common project-rate, unwarped case can share one immutable read
 * between both channels. Always copy left before mid/side conversion. */
export async function readPlanes(
  region: Region,
  start: number,
  length: number,
  channel: number,
  stereo: boolean,
) {
  const { clip, pcm } = region
  if (
    length * 4 * (pcm.stream?.channels ?? pcm.channels.length) <= (pcm.stream ? 12 : 64) * 1024 ** 2 &&
    pcm.rate === RATE &&
    clip.speed === 1 &&
    !clip.reverse &&
    !clip.warp?.length &&
    Number.isInteger(clip.offset)
  ) {
    const lo = Math.max(0, start),
      hi = Math.min(clip.length, start + length)
    const left = new Float32Array(length)
    const right = stereo ? new Float32Array(length) : undefined
    if (hi > lo) {
      const { channels } = await nativeRead(pcm, lo + clip.offset, hi + clip.offset)
      const plane = channels[nativeChannel(clip, channel, channels.length)]
      if (plane) left.set(plane, lo - start)
      const other = channels[nativeChannel(clip, 1, channels.length)]
      if (right && other) right.set(other, lo - start)
    }
    return { left, right }
  }
  const [left, right] = await views(region, start, length, RATE, stereo ? [channel, 1] : [channel])
  return { left, right }
}
