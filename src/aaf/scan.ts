import { inspectPcm } from '../media/pcm'
import { hashBlob } from '../storage/hash'
import type { Job } from '../model'
import { check, LIMIT, phase } from './common'
import type { LocalAudio } from './types'

export async function scanLocal(files: File[], job: Job = {}) {
  check(files.length > 0 && files.length <= LIMIT.sources, 'Choose up to 512 WAV or AIFF files.')
  check(files.reduce((n, f) => n + f.size, 0) <= LIMIT.total, 'Linked files must total less than 2 GiB.')
  const found = new Map<string, LocalAudio>()
  for (const [i, file] of files.entries()) {
    job.signal?.throwIfAborted()
    const layout = await inspectPcm(file)
    const id = await hashBlob(file, phase(job, i / files.length, (i + 1) / files.length))
    const { rate, frames, channels, bits } = layout
    found.set(id, { file, id, rate, frames, channels, bits: Number(layout.metadata.validBits) || bits })
  }
  job.signal?.throwIfAborted()
  return [...found.values()]
}
