import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from '@noble/hashes/utils.js'
import { BlobReader, ZipReader, type FileEntry } from '@zip.js/zip.js/lib/zip-core-native.js'
import type { Job } from '../../model'
import { hashBlob } from '../../storage/hash'
import { portion } from '../types'
import { readManifest, type Reference } from './compare'
import { MAX_FILES } from './state'
import { MANIFEST } from './game'

const MAX_REPORT = 24 * 1024 * 1024
const REPORT = 'Render report.json'

function valid(ok: unknown): asserts ok {
  if (!ok) throw Error('Choose an original, unmodified batch ZIP or its report and audio files.')
}

/** Accept only store-only delivery ZIPs, including ZIP64. Bound the central
 * directory before passing it to the reader. No extraction or resolution of paths. */
async function checkDirectory(blob: Blob) {
  valid(blob.size >= 22)
  const tail = new DataView(await blob.slice(Math.max(0, blob.size - 98)).arrayBuffer())
  const pos = tail.byteLength - 22
  valid(
    tail.getUint32(pos, true) === 0x06054b50 &&
      tail.getUint16(pos + 20, true) === 0 &&
      tail.getUint16(pos + 8, true) === tail.getUint16(pos + 10, true),
  )
  let count = tail.getUint16(pos + 10, true)
  let size = tail.getUint32(pos + 12, true)
  let start = tail.getUint32(pos + 16, true)
  let end = blob.size - 22
  if (count === 65535 || size === 0xffffffff || start === 0xffffffff) {
    valid(
      pos === 76 &&
        [0, 0xffffffff].includes(tail.getUint32(pos + 4, true)) &&
        tail.getUint32(16, true) === 0 &&
        tail.getUint32(20, true) === 0 &&
        tail.getUint32(60, true) === 0 &&
        tail.getUint32(72, true) === 1 &&
        tail.getBigUint64(24, true) === tail.getBigUint64(32, true) &&
        tail.getUint32(0, true) === 0x06064b50 &&
        tail.getUint32(56, true) === 0x07064b50 &&
        tail.getBigUint64(4, true) === 44n &&
        tail.getBigUint64(64, true) === BigInt(blob.size - 98),
    )
    count = Number(tail.getBigUint64(32, true))
    size = Number(tail.getBigUint64(40, true))
    start = Number(tail.getBigUint64(48, true))
    end = blob.size - 98
  } else valid(tail.getUint32(pos + 4, true) === 0)
  valid(
    count > 1 &&
      count <= MAX_FILES + 2 &&
      size <= 8 * 1024 * 1024 &&
      size >= 46 * count &&
      start + size === end,
  )
  return count
}

async function consume(entry: FileEntry, write: (part: Uint8Array<ArrayBuffer>) => void, job: Job) {
  let bytes = 0
  await entry.getData(
    new WritableStream<Uint8Array<ArrayBuffer>>({
      write(part) {
        job.signal?.throwIfAborted()
        bytes += part.length
        valid(bytes <= entry.uncompressedSize)
        write(part)
        job.progress?.(bytes / entry.uncompressedSize)
      },
    }),
    { checkSignature: true, signal: job.signal },
  )
  valid(bytes === entry.uncompressedSize)
}

async function verifyFiles(reference: Reference, map: Map<string, FileEntry | File>, job: Job) {
  if (reference.gameManifest) {
    const manifest = map.get(MANIFEST)
    if (!manifest) throw Error('Include the game asset manifest and the render report with the audio files.')
    let value: string
    if ('uncompressedSize' in manifest) {
      valid(manifest.uncompressedSize <= MAX_REPORT)
      const hash = sha256.create()
      await consume(manifest, (chunk) => hash.update(chunk), { signal: job.signal })
      value = bytesToHex(hash.digest())
    } else {
      valid(manifest.size <= MAX_REPORT)
      value = await hashBlob(manifest, { signal: job.signal })
    }
    if (value !== reference.gameManifest)
      throw Error('The game asset manifest differs from the export report.')
    map.delete(MANIFEST)
  }
  for (const [i, f] of reference.files.entries()) {
    job.signal?.throwIfAborted()
    const member = map.get(f.name)
    map.delete(f.name)
    if (!member) {
      f.issue = 'Missing file'
      continue
    }
    const size = 'uncompressedSize' in member ? member.uncompressedSize : member.size
    if (size !== f.bytes) {
      f.issue = 'Size mismatch'
      continue
    }
    const stage = portion(job, i / reference.files.length, (i + 1) / reference.files.length)
    try {
      let hash: string
      if ('uncompressedSize' in member) {
        const sum = sha256.create()
        await consume(member, (part) => sum.update(part), stage)
        hash = bytesToHex(sum.digest())
      } else hash = await hashBlob(member, stage)
      if (hash !== f.sha256) f.issue = 'Content mismatch'
    } catch {
      job.signal?.throwIfAborted()
      f.issue = 'Unreadable or damaged'
    }
  }
  if (map.size)
    throw Error(
      'Unexpected file “' + map.keys().next().value + '”. Use audio and report from the same batch.',
    )
  return reference
}

async function parseReport(file: Blob) {
  valid(file.size > 0 && file.size <= MAX_REPORT)
  const text = await file.text()
  let manifest: unknown
  try {
    manifest = JSON.parse(text)
  } catch {
    throw Error('The batch report is not valid JSON.')
  }
  return readManifest(manifest)
}

export async function verifyBatch(files: File[], job: Job = {}): Promise<Reference> {
  job.signal?.throwIfAborted()
  const [file] = files
  valid(file && files.length <= MAX_FILES + 2)
  if (files.length > 1 || file.name.toLowerCase().endsWith('.json')) {
    const json = files.filter((f) => f.name !== MANIFEST && f.name.toLowerCase().endsWith('.json'))
    if (json.length !== 1) throw Error('Choose one batch ZIP, or its report and audio files together.')
    const entries = new Map(files.filter((f) => f !== json[0]).map((f) => [f.name, f]))
    valid(entries.size === files.length - 1)
    return verifyFiles(await parseReport(json[0]), entries, job)
  }
  const count = await checkDirectory(file)
  const zip = new ZipReader(new BlobReader(file), { useWebWorkers: false })
  try {
    const entries = new Map<string, FileEntry>()
    let total = 0
    const list = await zip.getEntries()
    valid(list.length === count)
    for (const e of list) {
      valid(
        !e.directory &&
          !e.encrypted &&
          !e.symlink &&
          e.compressionMethod === 0 &&
          e.uncompressedSize === e.compressedSize &&
          Number.isSafeInteger(e.uncompressedSize) &&
          (total += e.uncompressedSize) <= file.size &&
          !entries.has(e.filename) &&
          !/[/\\]/.test(e.filename),
      )
      entries.set(e.filename, e)
    }
    const report = entries.get(REPORT)
    valid(report && report.uncompressedSize <= MAX_REPORT)
    entries.delete(REPORT)
    const data: Blob[] = []
    await consume(report, (chunk) => data.push(new Blob([chunk])), { signal: job.signal })
    return await verifyFiles(await parseReport(new Blob(data)), entries, job)
  } finally {
    await zip.close()
  }
}
