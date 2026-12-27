import { sha256 } from '@noble/hashes/sha2.js'
import { PPQ, RATE, type Blobs, type Job, type Project, type Revision } from '../model'
import { hashBlob } from './hash'
import {
  compactHistory,
  expandHistory,
  HISTORY_CODEC,
  MAX_EXPANDED,
  MAX_LOGICAL_NODES,
  V1_PREFERRED_BYTES,
} from './history'
import {
  check,
  checkAssets,
  checkJSON,
  integer,
  MAX_METADATA,
  MAX_PAYLOAD,
  record,
  validateProject,
} from './validate'

const HEADER_BYTES = 48
const MAGIC = new TextEncoder().encode('MIXELRY\x1a')
export type Version = 1 | 2
const MIME = 'application/x-mixelry'

export type ProjectFiles = { project: Project; blobs: Blobs }

/** Keep media referenced by any extension of this revision, including
 * future instruments and user impulse responses. No branch data survives. */
export function currentOnly(source: Project): Project {
  const head = source.revisions.find((r) => r.id === source.head)
  check(head, 'missing head')
  const ids = new Set<string>()
  checkJSON(head, ids)
  const { assets: _library, revisions: _history, ...extra } = source
  checkJSON(extra, ids)
  const assets = Object.fromEntries(Object.entries(source.assets).filter(([id]) => ids.has(id)))
  return { ...source, revisions: [{ ...head, parent: null }], assets }
}

export function envelope(project: Project, full: boolean, forceVersion?: Version, job: Job = {}) {
  return manifestParts(project, full, forceVersion, job).parts
}

export function manifestParts(project: Project, full: boolean, forceVersion?: Version, job: Job = {}) {
  const compact = compactHistory(project, job)
  const units = { framesPerSecond: RATE, ticksPerQuarter: PPQ, offsets: 'source-frames' }
  const history = full ? 'full' : 'current'
  const preferFlat = compact.expanded <= V1_PREFERRED_BYTES || compact.expanded <= compact.wire
  let version: Version = forceVersion ?? (preferFlat ? 1 : 2)
  // V1 is retained byte-for-byte for ordinary projects and older readers.
  const flat = { units, history, project }
  if (version === 1) {
    check(compact.expanded <= MAX_METADATA, 'history exceeds layout 1 size')
    try {
      checkJSON(flat)
    } catch (error) {
      // A legal depth-48 project can put the outer wrapper at depth 49.
      // Only V2 admits the additional syntactic depth.
      if (forceVersion === 1) throw error
      version = 2
    }
  }
  const value =
    version === 1
      ? flat
      : {
          units,
          history,
          encoding: HISTORY_CODEC,
          expanded: compact.expanded,
          logical: compact.logical,
          project: compact.encoded,
        }
  if (version === 2) {
    check(compact.wire <= MAX_METADATA, 'compact history exceeds 64 MiB')
    checkJSON(value, undefined, 104)
  }
  const bytes = new TextEncoder().encode(JSON.stringify(value))
  if (bytes.length > MAX_METADATA) {
    throw new Error(
      'The compact history exceeds 64 MiB. Keep the original and save a current-only copy of the active mix.',
    )
  }
  return {
    parts: headerFor(bytes, MAGIC, version),
    version,
    expanded: version === 1 ? bytes.length : compact.expanded,
  }
}

export function headerFor(bytes: Uint8Array<ArrayBuffer>, magic: Uint8Array, version: Version = 1) {
  const header = new Uint8Array(HEADER_BYTES)
  header.set(magic)
  const view = new DataView(header.buffer)
  view.setUint16(8, version, true)
  view.setUint32(12, bytes.length, true)
  header.set(sha256(bytes), 16)
  return [header, bytes]
}

/** v0 is a deliberately narrow migration target for a single-song
 * development fixture. Never mutate or save over imported documents. */
export function migrateProject(value: unknown): unknown {
  if (!record(value) || value.schema !== 0) return value
  check(record(value.song) && record(value.assets) && value.revisions === undefined, 'legacy project')
  const { song, ...other } = value
  const first: Revision = {
    id: 'imported',
    parent: null,
    time: 0,
    label: 'Imported project',
    branch: 'main',
    song: song as Revision['song'],
  }
  return { ...other, schema: 1, head: first.id, revisions: [first] }
}

export function parseDocument(bytes: Uint8Array, version: Version = 1) {
  let value: unknown
  try {
    const json = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
    value = JSON.parse(json)
    // A canonical compact encoding also rejects duplicate JSON keys.
    // Extra depth is permitted solely for V2's typed wrappers. Every
    // reconstructed snapshot is still checked at the ordinary depth.
    checkJSON(value, undefined, version === 2 ? 104 : 48)
    check(JSON.stringify(value) === json, 'duplicate fields or ambiguous metadata')
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof TypeError)
      throw new Error('Unreadable mixelry manifest.', { cause: error })
    throw error
  }
  return value
}

async function parseManifest(bytes: Uint8Array, version: Version, job: Job) {
  const value = parseDocument(bytes, version)
  check(
    record(value) &&
      record(value.units) &&
      value.units.framesPerSecond === RATE &&
      value.units.ticksPerQuarter === PPQ &&
      value.units.offsets === 'source-frames',
    'project units',
  )
  check(value.history === 'full' || value.history === 'current', 'history mode')
  check(version === 1 ? value.encoding === undefined : value.encoding === HISTORY_CODEC, 'history encoding')
  let project: Project
  let expanded = bytes.length
  if (version === 2) {
    checkJSON({ ...value, project: null })
    check(
      integer(value.expanded, 1, MAX_EXPANDED) && integer(value.logical, 1, MAX_LOGICAL_NODES),
      'history expansion limits',
    )
    const restored = await expandHistory(value.project, job)
    check(
      restored.expanded === value.expanded && restored.logical === value.logical,
      'history expansion size',
    )
    project = restored.project
    expanded = restored.expanded
  } else {
    const migrated = migrateProject(value.project)
    validateProject(migrated)
    project = migrated
  }
  if (value.history === 'current') {
    check(project.revisions.length === 1 && project.revisions[0].parent === null, 'current-only revision')
  }
  return { project, expanded }
}

/** A storage worker reads through each asset with a bounded hash buffer. The
 * returned Blob parts refer to immutable slices, not re-encoded audio. */
async function checkedParts(
  project: Project,
  get: (id: string, at: number, size: number) => Blob | undefined,
  job: Job,
) {
  const total = checkAssets(project.assets)
  const files: Blobs = new Map()
  let at = 0
  for (const id of Object.keys(project.assets).sort()) {
    const { size } = project.assets[id]
    const blob = get(id, at, size)
    if (!blob || blob.size !== size)
      throw new Error('Missing or incomplete media. Relink it before continuing.')
    const hash = await hashBlob(blob, {
      signal: job.signal,
      progress: (f) => job.progress?.((at + f * size) / total),
    })
    if (hash !== id) throw new Error('Media checksum mismatch. Choose an intact copy of the project.')
    files.set(id, blob)
    at += size
  }
  if (!total) job.progress?.(1)
  job.signal?.throwIfAborted()
  return files
}

export async function pack(project: Project, blobs: Blobs, full: boolean, job: Job = {}): Promise<Blob> {
  job.signal?.throwIfAborted()
  const saved = full ? project : currentOnly(project)
  const header = envelope(saved, full, undefined, {
    signal: job.signal,
    progress: (f) => job.progress?.(f * 0.2),
  })
  const files = await checkedParts(saved, (id) => blobs.get(id), {
    signal: job.signal,
    progress: (f) => job.progress?.(0.2 + f * 0.8),
  })
  return new Blob([...header, ...files.values()], { type: MIME })
}

export async function readHeader(blob: Blob, magic: Uint8Array, job: Job) {
  job.signal?.throwIfAborted()
  if (blob.size < HEADER_BYTES || blob.size > MAX_PAYLOAD + MAX_METADATA + HEADER_BYTES) {
    throw new Error('Truncated or oversized mixelry project.')
  }
  const header = new Uint8Array(await blob.slice(0, HEADER_BYTES).arrayBuffer())
  if (header.length !== HEADER_BYTES || !magic.every((byte, i) => header[i] === byte)) {
    throw new Error('This file is not a mixelry project.')
  }
  const view = new DataView(header.buffer)
  const version = view.getUint16(8, true)
  if ((version !== 1 && version !== 2) || view.getUint16(10, true) !== 0) {
    throw new Error('Unsupported mixelry file version. Keep the original and try a newer version of the app.')
  }
  const size = view.getUint32(12, true)
  const start = HEADER_BYTES + size
  check(size > 0 && size <= MAX_METADATA && start <= blob.size, 'manifest size')
  const manifest = new Uint8Array(await blob.slice(HEADER_BYTES, start).arrayBuffer())
  job.signal?.throwIfAborted()
  check(manifest.length === size, 'short manifest read')
  if (!sha256(manifest).every((byte, i) => header[16 + i] === byte)) {
    throw new Error('Project manifest checksum mismatch. Choose an intact project copy.')
  }
  return { manifest, start, version: version as Version }
}

export async function metadata(blob: Blob, job: Job) {
  const { manifest, start, version } = await readHeader(blob, MAGIC, job)
  return { ...(await parseManifest(manifest, version, job)), start, version }
}

export async function unpack(blob: Blob, job: Job = {}): Promise<ProjectFiles> {
  const { project, start } = await metadata(blob, {
    signal: job.signal,
    progress: (f) => job.progress?.(f * 0.2),
  })
  check(start + checkAssets(project.assets) === blob.size, 'truncated media or trailing bytes')
  const blobs = await checkedParts(project, (_, at, size) => blob.slice(start + at, start + at + size), {
    signal: job.signal,
    progress: (f) => job.progress?.(0.2 + f * 0.8),
  })
  return { project, blobs }
}
