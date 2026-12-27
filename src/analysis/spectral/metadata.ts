import { sourceFields } from '../../media/broadcast'
import { sourceMarkers, type WaveCue } from '../../media/cues'
import type { PcmSpec } from '../../media/pcm'
import type { Asset } from '../../model'

const transferable = [
  'channelMask',
  'timeReference',
  'description',
  'originator',
  'originatorReference',
  'originationDate',
  'originationTime',
  'title',
  'artist',
  'album',
  'track',
  'cues',
]

/** Send only recognized labels and timing information to the print worker.
 * A new float file must not inherit an integer bit depth, a source UMID or
 * a claim that the original coding and loudness history applies to it. */
export function sourceTags(asset: Asset) {
  const selected: Record<string, string> = {}
  for (const key of transferable) {
    const value = asset.metadata?.[key]
    if (typeof value === 'string') selected[key] = value
  }
  return selected
}

type Header = Omit<PcmSpec, 'bits' | 'channels' | 'frames' | 'rate'>
export type Receipt = { channelMask?: number; timeReference?: number; cueCount: number; warnings: string[] }

/** Printed WAV data stays in native source order for reverse playback.
 * Timing is relative to the actual file crop, including interpolation
 * guards. Only the clip's playback map performs the reversal. */
export function printMetadata(
  tags: Record<string, string>,
  rate: number,
  channels: number,
  from: number,
  frames: number,
) {
  const fields: Header = {}
  const warnings: string[] = []
  if (tags.channelMask !== undefined) {
    const value = Number(tags.channelMask)
    const bits = Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff
    if (
      bits &&
      /^(0x[\da-f]{1,8}|\d{1,10})$/i.test(tags.channelMask) &&
      (value === 0 || value.toString(2).replaceAll('0', '').length === channels)
    )
      fields.channelMask = value
    else warnings.push('The original speaker layout was invalid. Channels remain in their native order.')
  }
  if (tags.timeReference !== undefined) {
    const stamp = Number(tags.timeReference) + from
    if (/^\d{1,20}$/.test(tags.timeReference) && Number.isSafeInteger(stamp) && stamp >= 0) {
      fields.timeReference = stamp
      fields.broadcast = sourceFields(tags)
    } else warnings.push('The broadcast timestamp could not be represented exactly.')
  }
  if (tags.title) fields.title = tags.title
  if (tags.artist) fields.artist = tags.artist
  if (tags.album) fields.album = tags.album
  if (tags.track && /^\d+$/.test(tags.track) && Number.isSafeInteger(Number(tags.track)))
    fields.trackNumber = Number(tags.track)
  const cues: WaveCue[] = []
  const end = from + frames
  for (const cue of sourceMarkers(tags, rate, rate, 0)) {
    if (cue.frame >= end || (cue.end === undefined ? cue.frame < from : cue.end <= from)) continue
    const frame = Math.max(0, cue.frame - from)
    const stop = cue.end === undefined ? 0 : Math.min(end, cue.end) - from
    cues.push({ name: cue.name, frame, ...(stop > frame ? { end: stop } : {}) })
  }
  if (cues.length) fields.cues = cues
  const receipt: Receipt = {
    channelMask: fields.channelMask,
    timeReference: fields.timeReference,
    cueCount: cues.length,
    warnings,
  }
  return { fields, receipt }
}

export function checkPrintedTags(asset: Asset, expected: Receipt) {
  const meta = asset.metadata
  if (expected.channelMask !== undefined && meta?.channelMask !== '0x' + expected.channelMask.toString(16))
    throw new Error('The printed WAV lost its speaker layout.')
  if (expected.timeReference !== undefined && meta?.timeReference !== String(expected.timeReference))
    throw new Error('The printed WAV lost its broadcast timestamp.')
  if (expected.cueCount !== sourceMarkers(meta, asset.rate, asset.rate, 0).length)
    throw new Error('The printed WAV changed its embedded cues.')
}
