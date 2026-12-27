import type { Job, MediaFile } from '../model'
import { decodeIfNew } from '../media/decode'
import { portion } from '../media/types'
import { baseName, folderItem, supportedAudio, type IndexedItem } from './catalog'

export type ScanRequest = { files: File[]; known: string[]; group: string; mode: 'index' | 'collect' }
export type Scanned = {
  found: { i: number; id: string }[]
  media: MediaFile[]
  entries: IndexedItem[]
  issues: string[]
  skipped: number
  duplicates: number
  elapsedMs: number
  bytes: number
}
export type Report = { progress: number } | { error: string } | { result: Scanned }

/** One worker lives for one pass, and each file leaves scope after its
 * waveform is reduced. Duplicate bytes never enter a second decoder. */
export async function scanSelection(
  { files, known, group, mode }: ScanRequest,
  job: Job = {},
): Promise<Scanned> {
  const start = performance.now()
  const seen = new Set(known)
  const found: Scanned['found'] = []
  const entries: IndexedItem[] = []
  const media: MediaFile[] = []
  const issues: string[] = []
  let duplicates = 0,
    skipped = 0,
    bytes = 0
  for (let i = 0; i < files.length; i++) {
    job.signal?.throwIfAborted()
    const input = files[i]
    const name = baseName(input.name)
    try {
      if (!supportedAudio(name)) throw Error('Unsupported file type')
      const stage = portion(job, i / files.length, (i + 1) / files.length)
      const { id, file } = await decodeIfNew(input, seen, mode === 'index', stage)
      job.signal?.throwIfAborted()
      if (!file) duplicates++
      else {
        if (!file.asset.channels) throw Error('No audio channels')
        if (mode === 'index') entries.push(folderItem(file, group))
        else media.push(file)
        seen.add(id)
      }
      bytes += input.size
      found.push({ i, id })
    } catch (error) {
      job.signal?.throwIfAborted()
      skipped++
      if (issues.length < 8)
        issues.push(name + ' · ' + (error instanceof Error ? error.message : 'Could not read audio'))
    }
    job.progress?.((i + 1) / files.length)
  }
  if (!found.length) throw new Error(issues[0] || 'Choose supported audio files.')
  job.signal?.throwIfAborted()
  return { found, entries, media, issues, duplicates, skipped, elapsedMs: performance.now() - start, bytes }
}
