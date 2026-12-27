import { inspectPcm, waveHeader } from './media/pcm'
import { handleAudioLength, type NewAudio } from './stretch-handles'
import type { Job } from './model'

/** Hold the outermost real sample across a fractional boundary. This is
 * never inserted between the existing print and the exposed audio. */
export async function finishHandle(blob: Blob, change: NewAudio, job: Job = {}) {
  const n = handleAudioLength(change)
  if (n === change.frames) return blob
  job.signal?.throwIfAborted()
  const { rate, channels, frames, stride, offset, bits, little, float } = await inspectPcm(blob)
  job.signal?.throwIfAborted()
  if (!little || !float || bits !== 32 || frames !== n) throw Error('Unexpected native extension format.')
  const start = change.side === 'before' ? offset : offset + (n - 1) * stride
  const limit = offset + stride * n
  const repeat = Array<Blob>(change.frames - n).fill(blob.slice(start, start + stride))
  const body = blob.slice(offset, limit)
  const header = waveHeader({ rate, channels, frames: change.frames, bits: 32 })
  return new Blob(change.side === 'before' ? [header, ...repeat, body] : [header, body, ...repeat], {
    type: 'audio/wav',
  })
}
