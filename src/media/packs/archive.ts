import {
  BlobReader,
  BlobWriter,
  ZipReader,
  ZipWriter,
  type FileEntry,
} from '@zip.js/zip.js/lib/zip-core-native.js'
import type { Asset, Instrument, Job, Zone } from '../../model'
import { hashBlob } from '../../storage/hash'
import { checkJSON, digestId, finite, integer, record } from '../../storage/validate'
import { readBytes } from '../common'
import { decodeFile } from '../decode'
import { portion } from '../types'
import { requirePack, samplerAssets, Samples } from './mapping'
import {
  MAX_BYTES,
  MAX_FILES,
  MAX_LAYERS,
  MAX_REGIONS,
  type Pack,
  type PackExport,
  type Provenance,
  type SourceFile,
} from './types'

type SampleEntry = { id: string; name: string; size: number }
type Manifest = {
  type: 'mixelry.instrument'
  version: 1
  credit: Provenance
  instrument: Instrument
  samples: SampleEntry[]
}
const META_LIMIT = 2 * 1024 * 1024
const filename = (id: string) => 'samples/' + id

function keys(value: unknown, names: string[]): asserts value is Record<string, unknown> {
  requirePack(
    record(value) && Object.keys(value).every((key) => names.includes(key)),
    'Unsupported instrument pack field.',
  )
}
function text(value: unknown, limit = 512): value is string {
  return typeof value === 'string' && value.length <= limit && !value.includes('\0')
}

const legal = [
  'assetId',
  'channel',
  'channelRight',
  'low',
  'high',
  'root',
  'offset',
  'end',
  'minVelocity',
  'maxVelocity',
  'loopStart',
  'loopEnd',
  'pan',
  'gainDb',
  'tune',
  'group',
  'roundRobin',
]
function zoneShape(z: Zone, sources?: Map<string, Asset>) {
  keys(z, legal)
  requirePack(
    digestId(z.assetId) && integer(z.low, 0, 127) && integer(z.high, z.low, 127) && integer(z.root, 0, 127),
    'Invalid sample mapping.',
  )
  requirePack(
    integer(z.minVelocity ?? 1, 0, 127) &&
      integer(z.maxVelocity ?? 127, z.minVelocity ?? 1, 127) &&
      finite(z.gainDb ?? 0, -240, 120) &&
      finite(z.pan ?? 0, -1, 1) &&
      finite(z.tune ?? 0, -12000, 12000) &&
      integer(z.group ?? 0) &&
      integer(z.roundRobin ?? 0),
    'Invalid sample parameters.',
  )
  const source = sources?.get(z.assetId)
  const frames = source?.frames ?? 1e12
  const count = source?.channels ?? 32
  requirePack(
    (z.channel === undefined || integer(z.channel, 0, count - 1)) &&
      (z.channelRight === undefined ||
        (z.channel !== undefined && z.channel !== z.channelRight && integer(z.channelRight, 0, count - 1))),
    'Invalid sample channel mapping.',
  )
  const start = z.offset ?? 0,
    end = z.end ?? frames
  requirePack(integer(start, 0, frames - 1) && integer(end, start + 1, frames), 'Invalid sample bounds.')
  if (z.loopStart !== undefined || z.loopEnd !== undefined)
    requirePack(
      integer(z.loopStart, start, end - 1) && integer(z.loopEnd, z.loopStart + 1, end),
      'Invalid sample loop.',
    )
}

function instrumentShape(root: Instrument, sources?: Map<string, Asset>) {
  let zones = 0,
    layers = 0
  const validate = (item: Instrument, depth: number) => {
    keys(item, ['type', 'params', 'zones', 'assetId', 'layers'])
    requirePack(
      ++layers <= MAX_LAYERS && depth <= 8 && item.type === 'sampler',
      'Expected up to 32 sampler layers.',
    )
    requirePack(
      record(item.params) &&
        Object.entries(item.params).every(
          ([key, value]) => /^[a-z][a-z0-9_]{0,48}$/i.test(key) && finite(value, -1e6, 1e6),
        ),
      'Invalid instrument parameter.',
    )
    if (item.assetId !== undefined) requirePack(digestId(item.assetId), 'Invalid instrument asset.')
    if (item.zones !== undefined) {
      requirePack(
        Array.isArray(item.zones) && (zones += item.zones.length) <= MAX_REGIONS,
        'Too many sampler regions.',
      )
      for (const zone of item.zones) zoneShape(zone, sources)
    }
    if (item.layers !== undefined) {
      requirePack(Array.isArray(item.layers), 'Invalid layer list.')
      for (const layer of item.layers) validate(layer, depth + 1)
    }
    requirePack(item.assetId || item.zones?.length || item.layers?.length, 'Sampler layer is empty.')
  }
  validate(root, 0)
}

function validateManifest(doc: Manifest) {
  checkJSON(doc)
  keys(doc, ['type', 'version', 'credit', 'instrument', 'samples'])
  requirePack(doc.type === 'mixelry.instrument' && doc.version === 1, 'Unknown instrument pack version.')
  keys(doc.credit, ['name', 'author', 'license', 'origin', 'sourceHash'])
  const { name, author, license, origin, sourceHash } = doc.credit
  requirePack(
    text(name) &&
      name.trim() &&
      text(author) &&
      text(license, 2048) &&
      text(origin, 1024) &&
      (sourceHash === undefined || digestId(sourceHash)),
    'Invalid instrument credits.',
  )
  requirePack(
    Array.isArray(doc.samples) && doc.samples.length > 0 && doc.samples.length <= MAX_FILES,
    'Invalid sample count.',
  )
  instrumentShape(doc.instrument)
  const remaining = samplerAssets(doc.instrument)
  for (const item of doc.samples) {
    keys(item, ['id', 'name', 'size'])
    requirePack(
      digestId(item.id) &&
        remaining.delete(item.id) &&
        text(item.name, 255) &&
        item.name !== '.' &&
        item.name !== '..' &&
        !/[\\/]/.test(item.name) &&
        integer(item.size, 12, MAX_BYTES),
      'Invalid, duplicate or unreferenced sample.',
    )
  }
  requirePack(!remaining.size, 'Instrument pack is missing a referenced sample.')
}

function portableSampler(instrument: Instrument): Instrument {
  const { type, params, assetId, zones, layers } = instrument
  return {
    type,
    params,
    ...(assetId ? { assetId } : {}),
    ...(zones ? { zones } : {}),
    ...(layers ? { layers: layers.map(portableSampler) } : {}),
  }
}

export async function exportPack(request: PackExport, job: Job = {}) {
  const { credit, samples, names } = request
  const ids = [...samplerAssets(request.instrument)].sort()
  const entries = ids.map((id) => ({ id, name: names[id], size: samples.get(id)?.size ?? 0 }))
  const doc: Manifest = {
    type: 'mixelry.instrument',
    version: 1,
    credit,
    instrument: portableSampler(request.instrument),
    samples: entries,
  }
  validateManifest(doc)
  const manifest = new Blob([JSON.stringify(doc)], { type: 'application/json' })
  requirePack(
    manifest.size <= META_LIMIT && entries.reduce((n, item) => n + item.size, 0) <= MAX_BYTES,
    'Instrument pack exceeds the 192 MiB sample budget.',
  )
  const zip = new ZipWriter<Blob>(new BlobWriter('application/x-mixelry-pack'), {
    level: 0,
    useWebWorkers: false,
    extendedTimestamp: false,
    bufferedWrite: false,
    zip64: false,
  })
  const { signal } = job
  signal?.throwIfAborted()
  await zip.add('manifest.json', new BlobReader(manifest), { signal })
  const mapped = new Set<string>()
  function collectMapped(value: Instrument) {
    for (const zone of value.zones ?? []) if (zone.channel !== undefined) mapped.add(zone.assetId)
    for (const layer of value.layers ?? []) collectMapped(layer)
  }
  collectMapped(doc.instrument)
  const sources = new Map<string, Asset>()
  for (const [i, entry] of entries.entries()) {
    const blob = samples.get(entry.id)!
    const stage = portion(job, i / entries.length, (i + 0.8) / entries.length)
    const checked = mapped.has(entry.id) ? await decodeFile(blob, entry.name, stage, true) : undefined
    if (checked) {
      requirePack(
        !checked.pcm.stream && !checked.asset.metadata?.pictureKind,
        'Bounce a short audio-only sample before collecting a mapped region.',
      )
      sources.set(entry.id, checked.asset)
    }
    const hash = checked?.asset.id ?? (await hashBlob(blob, stage))
    requirePack(hash === entry.id, 'A sample changed before pack export. Relink the original.')
    await zip.add(filename(entry.id), new BlobReader(blob), { signal })
    job.progress?.((i + 1) / entries.length)
  }
  if (mapped.size) instrumentShape(doc.instrument, sources)
  return zip.close()
}

async function preflight(file: Blob) {
  requirePack(
    file.size >= 22 && file.size <= MAX_BYTES + META_LIMIT * 2,
    'Instrument pack size is outside the supported range.',
  )
  const end = new DataView((await readBytes(file, file.size - 22, 22)).buffer)
  const count = end.getUint16(10, true)
  const offset = end.getUint32(16, true),
    length = end.getUint32(12, true)
  requirePack(
    end.getUint32(0, true) === 0x06054b50 &&
      end.getUint32(4, true) === 0 &&
      count >= 2 &&
      count <= MAX_FILES + 1 &&
      end.getUint16(8, true) === count &&
      end.getUint16(20, true) === 0 &&
      offset + length === file.size - 22 &&
      length <= META_LIMIT,
    'Invalid ZIP directory in instrument pack.',
  )
}

/** A direct stream sink avoids constructing a Response for an entry whose
 * CRC might fail. Firefox otherwise reports a network error on the aborted
 * Response stream despite the ZIP reader reporting the checksum failure. */
async function readEntry(entry: FileEntry, signal?: AbortSignal) {
  const parts: Blob[] = []
  let bytes = 0
  const sink = new WritableStream<Uint8Array<ArrayBuffer>>({
    write(chunk) {
      signal?.throwIfAborted()
      bytes += chunk.length
      requirePack(bytes <= entry.uncompressedSize, 'Instrument pack entry exceeds its declared size.')
      parts.push(new Blob([chunk]))
    },
  })
  try {
    await entry.getData(sink, { checkSignature: true, signal })
  } catch (error) {
    if (error instanceof Error && /crc32|signature/i.test(error.message))
      throw new Error('Instrument pack checksum failed. Choose an intact copy.', { cause: error })
    throw error
  }
  requirePack(bytes === entry.uncompressedSize, 'Incomplete instrument pack entry.')
  return new Blob(parts)
}

export async function importPack(input: SourceFile, job: Job = {}): Promise<Pack> {
  const { blob } = input
  await preflight(blob)
  const reader = new ZipReader(new BlobReader(blob), { useWebWorkers: false })
  try {
    const files = new Map<string, FileEntry>()
    let total = 0
    const entries = await reader.getEntries().catch((error) => {
      if (error instanceof Error && /unsafe filename/i.test(error.message))
        throw new Error('Unsafe path in instrument pack.', { cause: error })
      throw error
    })
    for (const entry of entries) {
      const path = entry.filename
      requirePack(
        !entry.directory &&
          !entry.symlink &&
          !entry.encrypted &&
          (path === 'manifest.json' || /^samples\/[a-f0-9]{64}$/.test(path)) &&
          !files.has(path),
        'Unexpected or duplicate instrument pack path.',
      )
      requirePack(
        entry.compressionMethod === 0 &&
          entry.compressedSize === entry.uncompressedSize &&
          (total += entry.uncompressedSize) <= MAX_BYTES + META_LIMIT,
        'Instrument packs require uncompressed, bounded entries.',
      )
      files.set(path, entry)
    }
    const manifest = files.get('manifest.json')
    requirePack(
      manifest && manifest.uncompressedSize <= META_LIMIT,
      'Missing or oversized instrument manifest.',
    )
    const data = await readEntry(manifest, job.signal)
    const raw = new TextDecoder('utf-8', { fatal: true }).decode(await data.arrayBuffer())
    const doc: Manifest = JSON.parse(raw)
    validateManifest(doc)
    requirePack(
      JSON.stringify(doc) === raw && doc.samples.length === files.size - 1,
      'Ambiguous instrument metadata or unexpected ZIP contents.',
    )
    const samples = new Samples(32)
    const sources = new Map<string, Asset>()
    for (const [i, item] of doc.samples.entries()) {
      job.signal?.throwIfAborted()
      const entry = files.get(filename(item.id))
      requirePack(entry && entry.uncompressedSize === item.size, 'Missing or truncated instrument sample.')
      const sound = await readEntry(entry, job.signal)
      const decoded = await decodeFile(
        sound,
        item.name,
        portion(job, i / doc.samples.length, (i + 1) / doc.samples.length),
      )
      requirePack(
        !decoded.asset.metadata?.pictureKind && decoded.asset.id === item.id,
        'Incorrect instrument sample or checksum.',
      )
      samples.add(decoded)
      sources.set(item.id, decoded.asset)
    }
    instrumentShape(doc.instrument, sources)
    return { credit: doc.credit, files: samples.files(doc.credit), instrument: doc.instrument, warnings: [] }
  } finally {
    await reader.close()
  }
}
