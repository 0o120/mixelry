import {
  BlobReader,
  BlobWriter,
  ZipReader,
  ZipWriter,
  type FileEntry,
} from '@zip.js/zip.js/lib/zip-core-native.js'
import type { Job } from '../model'
import { readBytes } from '../media/common'
import { LIMIT, requireValid } from './types'

export function memberPath(value: string) {
  requireValid(
    value.length > 0 &&
      value.length <= 1024 &&
      Array.from(value, (c) => c.charCodeAt(0)).every((n) => n > 31 && n !== 127) &&
      !/[:\\?#]/.test(value) &&
      !/%(?:2e|2f|5c|00|25)/i.test(value) &&
      value
        .split('/')
        .every((part) => part && part !== '.' && part !== '..' && !part.endsWith('.') && !part.endsWith(' ')),
    'Unsafe or external archive path. Supply a self-contained DAWproject.',
  )
  return value
}

/** Bound the central directory before asking the ZIP implementation to
 * allocate a list. This importer accepts one ordinary ZIP, without Zip64. */
async function directory(blob: Blob) {
  requireValid(blob.size >= 22 && blob.size <= LIMIT.archive, 'DAWproject must be a ZIP smaller than 2 GiB.')
  const start = Math.max(0, blob.size - 65557)
  const data = new DataView((await readBytes(blob, start, blob.size - start)).buffer)
  for (let p = data.byteLength - 22; p >= 0; p--) {
    if (data.getUint32(p, true) !== 0x06054b50 || p + 22 + data.getUint16(p + 20, true) !== data.byteLength)
      continue
    const count = data.getUint16(p + 10, true),
      size = data.getUint32(p + 12, true),
      offset = data.getUint32(p + 16, true)
    requireValid(
      data.getUint32(p + 4, true) === 0 &&
        count === data.getUint16(p + 8, true) &&
        count > 0 &&
        count <= LIMIT.members &&
        size >= 46 * count &&
        size <= LIMIT.directory &&
        offset + size === start + p,
      'Unsupported multi-volume, Zip64 or oversized DAWproject directory.',
    )
    return { count, offset }
  }
  throw Error('Invalid DAWproject ZIP directory.')
}
export class Package {
  private entries = new Map<string, FileEntry>()
  private constructor(private reader: ZipReader<Blob>) {}
  static async open(blob: Blob, job: Job = {}) {
    job.signal?.throwIfAborted()
    const end = await directory(blob)
    const reader = new ZipReader(new BlobReader(blob), { useWebWorkers: false })
    const zip = new Package(reader)
    try {
      const names = new Set<string>()
      const entries = await reader.getEntries({ signal: job.signal })
      requireValid(entries.length === end.count, 'DAWproject member count mismatch.')
      let total = 0
      const spans: { from: number; to: number }[] = []
      for (const entry of entries) {
        job.signal?.throwIfAborted()
        const path = memberPath(entry.directory ? entry.filename.replace(/\/$/, '') : entry.filename)
        const canonical = path.normalize('NFC').toLowerCase()
        requireValid(!names.has(canonical), 'Duplicate archive path in DAWproject.')
        names.add(canonical)
        const kind = (entry.externalFileAttributes >>> 16) & 0xf000
        requireValid(
          !kind || kind === (entry.directory ? 0x4000 : 0x8000),
          'Links and special archive entries are not supported.',
        )
        requireValid(
          !entry.encrypted && [0, 8].includes(entry.compressionMethod),
          'Unsupported or encrypted ZIP entry.',
        )
        const n = entry.uncompressedSize,
          m = entry.compressedSize
        requireValid(
          Number.isSafeInteger(n) &&
            n >= 0 &&
            n <= LIMIT.entry &&
            Number.isSafeInteger(m) &&
            m >= 0 &&
            m <= LIMIT.entry &&
            (entry.compressionMethod !== 0 || n === m) &&
            n <= Math.max(m, 1) * 1200 &&
            (total += n) <= LIMIT.archive,
          'Excessive archive expansion. Use a smaller self-contained session.',
        )
        requireValid(!entry.directory || n === 0, 'Invalid ZIP directory payload.')
        const from = entry.offset
        const local = new DataView((await readBytes(blob, from, 30)).buffer)
        const length = local.getUint16(26, true)
        const to = from + 30 + length + local.getUint16(28, true) + m
        requireValid(
          local.getUint32(0, true) === 0x04034b50 &&
            !(local.getUint16(6, true) & 1) &&
            local.getUint16(8, true) === entry.compressionMethod &&
            length === entry.rawFilename.length &&
            length <= 4096 &&
            to <= end.offset,
          'Invalid DAWproject local header.',
        )
        const name = await readBytes(blob, from + 30, length)
        requireValid(
          name.every((v, i) => v === entry.rawFilename[i]),
          'Mismatched ZIP entry name.',
        )
        spans.push({ from, to })
        if (!entry.directory) zip.entries.set(path, entry)
      }
      spans.sort((a, b) => a.from - b.from)
      requireValid(
        spans[0]?.from === 0 && spans.every((s, i) => !i || s.from >= spans[i - 1].to),
        'Overlapping or prefixed ZIP members.',
      )
      requireValid(zip.has('project.xml'), 'Missing project.xml in the DAWproject archive.')
      job.signal?.throwIfAborted()
      return zip
    } catch (error) {
      await reader.close().catch(() => {})
      throw error
    }
  }
  has(path: string) {
    return this.entries.has(path)
  }
  get fileCount() {
    return this.entries.size
  }
  async read(path: string, limit: number, job: Job = {}) {
    job.signal?.throwIfAborted()
    const entry = this.entries.get(memberPath(path))
    requireValid(
      entry,
      'Missing embedded file “' + path + '”. Export the source project with media included.',
    )
    requireValid(entry.uncompressedSize <= limit, 'The embedded file “' + path + '” exceeds the size limit.')
    let written = 0
    const parts: Blob[] = []
    const sink = new WritableStream<Uint8Array<ArrayBuffer>>({
      write(chunk) {
        job.signal?.throwIfAborted()
        written += chunk.byteLength
        requireValid(written <= entry.uncompressedSize, 'ZIP entry exceeds its declared size.')
        parts.push(new Blob([chunk]))
        job.progress?.(written / entry.uncompressedSize)
      },
    })
    try {
      await entry.getData(sink, { signal: job.signal, checkSignature: true })
    } catch (error) {
      job.signal?.throwIfAborted()
      throw Error('Failed to verify “' + path + '”. Check the ZIP compression and checksum.', {
        cause: error,
      })
    }
    job.signal?.throwIfAborted()
    requireValid(written === entry.uncompressedSize, 'Incomplete DAWproject entry.')
    return new Blob(parts)
  }
  async text(path: string, limit: number, job: Job = {}) {
    const bytes = await (await this.read(path, limit, job)).arrayBuffer()
    job.signal?.throwIfAborted()
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  }
  close() {
    return this.reader.close()
  }
}

export class PackageWriter {
  private zip: ZipWriter<Blob>
  private total = 0
  private names = new Set<string>()
  constructor(private job: Job) {
    this.zip = new ZipWriter<Blob>(new BlobWriter('application/zip'), {
      level: 0,
      zip64: false,
      bufferedWrite: false,
      useWebWorkers: false,
      extendedTimestamp: false,
    })
  }
  async add(path: string, data: Blob, job: Job = this.job) {
    job.signal?.throwIfAborted()
    const key = memberPath(path).toLowerCase()
    requireValid(
      !this.names.has(key) && this.names.size < LIMIT.members,
      'Too many or duplicate package members.',
    )
    requireValid(
      data.size <= LIMIT.entry && (this.total += data.size + path.length * 2 + 256) <= LIMIT.archive,
      'The transfer would exceed the 2 GiB archive or 1 GiB per-file limit. Export a smaller session.',
    )
    this.names.add(key)
    await this.zip.add(path, new BlobReader(data), {
      signal: job.signal,
      onprogress: (done, total) => {
        if (total) job.progress?.(done / total)
      },
    })
    job.signal?.throwIfAborted()
  }
  async finish() {
    this.job.signal?.throwIfAborted()
    const file = await this.zip.close()
    this.job.signal?.throwIfAborted()
    requireValid(file.size <= LIMIT.archive, 'The archive exceeds 2 GiB.')
    return file
  }
}
