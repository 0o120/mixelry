import type { PCM } from '../model'

export type StretchOptions = {
  /** Exact target duration in output samples at the native input rate. */
  length: number
  semitones: number
  /** Undefined follows pitch. Zero requests compensation to preserve formants. */
  formant?: number
  fundamentalHz?: number
  quality?: 'studio' | 'draft'
  /** Output-native frame mapped to input-native source position. */
  anchors?: { frame: number; source: number }[]
  /** Optional absolute pitch shifts, interpolated in semitones. */
  pitch?: { frame: number; semitones: number }[]
}

export function checkStretch(pcm: PCM, options: StretchOptions) {
  if (pcm.stream) throw new Error('Select and load a shorter slice before stretching a streamed file.')
  const n = pcm.channels[0]?.length
  if (!n || pcm.channels.length > 8 || pcm.channels.some((plane) => plane.length !== n))
    throw new Error('Stretch needs one to eight equal-length PCM channels.')
  if (
    !Number.isSafeInteger(options.length) ||
    options.length < 1 ||
    (n + options.length) * pcm.channels.length * 4 > 256 * 1024 * 1024
  ) {
    throw new Error('Choose a positive stretch length with at most 256 MiB of combined input and output PCM.')
  }
  return checkStretchShape(n, pcm.rate, pcm.channels.length, options)
}

export function checkStretchShape(n: number, rate: number, channels: number, options: StretchOptions) {
  if (!Number.isSafeInteger(n) || n < 1 || !Number.isSafeInteger(channels) || channels < 1 || channels > 8)
    throw new Error('Stretch needs one to eight nonempty input channels.')
  if (!Number.isFinite(rate) || rate < 8000 || rate > 192000)
    throw new Error('Unsupported stretch source rate.')
  const { length, semitones, formant, fundamentalHz, pitch } = options
  if (!Number.isSafeInteger(length) || length < 1 || !Number.isSafeInteger(length * channels * 4 + 116))
    throw new Error('Invalid stretch output length.')
  if (!Number.isFinite(semitones) || Math.abs(semitones) > 24)
    throw new Error('Pitch shift must be within two octaves.')
  if (formant != null && (!Number.isFinite(formant) || Math.abs(formant) > 24))
    throw new Error('Formant shift must be within two octaves.')
  if (fundamentalHz != null && (!Number.isFinite(fundamentalHz) || fundamentalHz < 0 || fundamentalHz > 2000))
    throw new Error('Enter a fundamental between 0 and 2000 Hz.')
  const points = [...(options.anchors ?? [])]
  if (points[0]?.frame !== 0) points.unshift({ frame: 0, source: 0 })
  if (points[points.length - 1]?.frame !== length) points.push({ frame: length, source: n })
  if (points[0].source !== 0 || points[points.length - 1].source !== n)
    throw new Error('Stretch anchors must span the full selected source.')
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1],
      b = points[i]
    const ratio = (b.source - a.source) / (b.frame - a.frame)
    if (
      !Number.isSafeInteger(b.frame) ||
      !Number.isFinite(b.source) ||
      b.frame <= a.frame ||
      ratio < 1 / 16 ||
      ratio > 16
    ) {
      throw new Error('Stretch anchors must increase and stay within 1/16× to 16× playback speed.')
    }
  }
  if (pitch) {
    for (let i = 0; i < pitch.length; i++) {
      const p = pitch[i]
      if (
        !Number.isSafeInteger(p.frame) ||
        p.frame < 0 ||
        p.frame > length ||
        (i && p.frame <= pitch[i - 1].frame) ||
        !Number.isFinite(p.semitones) ||
        Math.abs(p.semitones) > 24
      )
        throw new Error('Invalid pitch envelope.')
    }
  }
  return points
}

export type StretchTake = { pcm: PCM; startNative: number; endNative: number }

/** Metadata only. No sample window, codec, worker or Wasm initialization. */
export function stretchTakeLayout({ pcm, startNative: start, endNative: end }: StretchTake) {
  const { stream, rate } = pcm
  const channels = stream?.channels ?? pcm.channels.length
  const available = stream?.frames ?? pcm.channels[0]?.length
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    end <= start ||
    !Number.isSafeInteger(available) ||
    end > available
  )
    throw new RangeError('Choose a nonempty stretch range within the original audio.')
  if (
    !Number.isInteger(rate) ||
    (stream &&
      (stream.layout.rate !== rate ||
        stream.layout.channels !== channels ||
        stream.layout.frames !== available))
  ) {
    throw new RangeError('The original audio layout is inconsistent.')
  }
  if (
    channels < 1 ||
    channels > 8 ||
    !Number.isInteger(channels) ||
    (!stream && pcm.channels.some((plane) => plane.length !== available))
  ) {
    throw new RangeError('Stretch needs one to eight equal-length input channels.')
  }
  return { rate, channels, start, frames: end - start, stream }
}

/** The host is responsible for choosing clips with the same timeline
 * placement, direction, speed and relative warp shape. This preflight
 * checks the common native sample geometry and transform controls. */
export function checkStretchGroup(takes: readonly StretchTake[], options: StretchOptions) {
  if (!takes.length || takes.length > 8) throw new RangeError('Choose one to eight related takes.')
  const first = stretchTakeLayout(takes[0])
  let channels = 0
  for (let i = 0; i < takes.length; i++) {
    const source = i === 0 ? first : stretchTakeLayout(takes[i])
    if (source.rate !== first.rate || source.frames !== first.frames) {
      throw new RangeError('Linked stretch requires equal native rates and source-frame counts.')
    }
    channels += source.channels
  }
  if (channels > 8) throw new RangeError('Linked stretch supports at most eight combined input channels.')
  checkStretchShape(first.frames, first.rate, channels, options)
  return { rate: first.rate, frames: first.frames, channels }
}
