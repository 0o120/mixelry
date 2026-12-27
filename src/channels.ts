import type { AudioClip } from './model'
export type Mapping = Pick<AudioClip, 'channel' | 'channelRight'>

/** Explicit channel alone is mono. An explicit pair can address any two
 * native channels. Unmapped multichannel files default to the first pair. */
export function nativeChannel(clip: Mapping, side: number, count: number) {
  if (!side || count <= 1) return clip.channel ?? 0
  return clip.channelRight ?? clip.channel ?? 1
}
export function stereoClip(clip: Mapping, count: number) {
  return count > 1 && (clip.channel === undefined || clip.channelRight !== undefined)
}
export function setChannels(
  clip: Mapping & Pick<AudioClip, 'hits'>,
  count: number,
  left?: number,
  right?: number,
) {
  if (left === undefined && right !== undefined) throw Error('Choose the left channel first.')
  if (left !== undefined && left === right)
    throw Error('Choose two different channels or use the mono option.')
  for (const n of [left, right])
    if (n !== undefined && (!Number.isInteger(n) || n < 0 || n >= count))
      throw Error('This source channel is unavailable.')
  if (clip.channel !== left || clip.channelRight !== right) delete clip.hits
  if (left === undefined) delete clip.channel
  else clip.channel = left
  if (right === undefined) delete clip.channelRight
  else clip.channelRight = right
}
