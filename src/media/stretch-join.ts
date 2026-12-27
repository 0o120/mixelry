import type { Job } from '../model'
import { inspectPcm, waveHeader } from './pcm'

type StretchPart = { blob: Blob; start: number; end: number }

/** Concatenate one to three nonempty, half-open native frame ranges. The
 * rendered take stays bit-exact even when a newly rendered handle has a
 * different analysis phase. Only chunk headers and metadata are read. */
export async function assembleStretchWav(parts: readonly StretchPart[], job: Job = {}): Promise<Blob> {
  job.signal?.throwIfAborted()
  if (parts.length < 1 || parts.length > 3) throw new RangeError('Expected one to three stretch ranges.')
  // Snapshot the edit before the first asynchronous header read.
  const ranges = parts.map(({ blob, start, end }) => {
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start)
      throw new RangeError('Choose a nonempty stretch range in whole native frames.')
    if (!Number.isSafeInteger(blob.size) || blob.size < 12) throw new Error('Invalid stretch file length.')
    return { blob, start, end }
  })
  const slices: Blob[] = []
  let rate = 0
  let channels = 0
  let channelMask: number | undefined
  let frames = 0
  for (const { blob, start, end } of ranges) {
    job.signal?.throwIfAborted()
    const layout = await inspectPcm(blob)
    job.signal?.throwIfAborted()
    if (
      !layout.float ||
      layout.bits !== 32 ||
      !layout.little ||
      (layout.codec !== 'WAV float' && layout.codec !== 'RF64 float') ||
      layout.channels < 1 ||
      layout.channels > 8
    )
      throw new Error('Stretch ranges require Float32 WAV or RF64 with one to eight channels.')
    if (channels && (rate !== layout.rate || channels !== layout.channels))
      throw new Error('Stretch ranges must have the same sample rate and channel count.')
    rate = layout.rate
    channels = layout.channels
    const mask = Number(layout.metadata.channelMask ?? 0)
    if (mask) {
      if (channelMask && channelMask !== mask) throw new Error('Stretch speaker layouts do not match.')
      channelMask = mask
    }
    if (end > layout.frames) throw new RangeError('Stretch range extends past the end of its source.')
    const first = layout.offset + start * layout.stride
    const last = layout.offset + end * layout.stride
    const slice = blob.slice(first, last)
    if (slice.size !== (end - start) * layout.stride) throw new Error('Incomplete stretch range.')
    frames += end - start
    slices.push(slice)
    job.progress?.(slices.length / (ranges.length + 1))
  }
  job.signal?.throwIfAborted()
  const header = waveHeader({ rate, channels, frames, bits: 32, channelMask })
  const size = header.byteLength + frames * channels * 4
  if (!Number.isSafeInteger(size)) throw new RangeError('Joined stretch exceeds the safe file size.')
  const result = new Blob([header, ...slices], { type: 'audio/wav' })
  if (result.size !== size) throw new Error('Incomplete joined stretch file.')
  job.progress?.(1)
  job.signal?.throwIfAborted()
  return result
}
