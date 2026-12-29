import type { Asset, Blobs, Job, Project } from '../model'
import { headerFor, parseDocument, readHeader } from '../storage/archive'
import { hashBlob } from '../storage/hash'
import { MAX_BYTES, MAX_META, patchCheck as check } from './state'
import { validatePatch } from './validate'
import type { Patch } from './graph'

const magic = new TextEncoder().encode('MXPATCH\x1a')
const headerLength = 48
export type PatchFile = { patch: Patch; blobs: Blobs }

async function verified(blob: Blob | undefined, asset: Asset, job: Job): Promise<Blob> {
  check(blob?.size === asset.size, 'Missing or incomplete sample “' + asset.name + '”.')
  check((await hashBlob(blob, job)) === asset.id, 'The checksum for “' + asset.name + '” does not match.')
  return blob
}
function part(job: Job, index: number, count: number): Job {
  return { signal: job.signal, progress: (f) => job.progress?.((index + f) / count) }
}
export async function savePatch(patch: Patch, blobs: Blobs, job: Job = {}) {
  job.signal?.throwIfAborted()
  validatePatch(patch)
  const metadata = new TextEncoder().encode(JSON.stringify(patch))
  check(metadata.length <= MAX_META, 'Patch settings exceed 4 MiB.')
  const parts: BlobPart[] = headerFor(metadata, magic, 1)
  const ids = Object.keys(patch.assets).sort()
  if (patch.bundled)
    for (const [i, key] of ids.entries()) {
      const asset = patch.assets[key]
      parts.push(await verified(blobs.get(key), asset, part(job, i, ids.length)))
    }
  job.signal?.throwIfAborted()
  job.progress?.(1)
  return new Blob(parts, { type: 'application/x-mixelry-patch' })
}

export async function readPatch(file: Blob, job: Job = {}): Promise<PatchFile> {
  job.signal?.throwIfAborted()
  check(
    file.size >= headerLength && file.size <= MAX_META + MAX_BYTES + headerLength,
    'Choose a playable patch file up to 196 MiB.',
  )
  const header = new Uint8Array(await file.slice(0, headerLength).arrayBuffer())
  check(header.length === headerLength && magic.every((v, i) => header[i] === v), 'Choose a .mxpatch file.')
  const view = new DataView(header.buffer)
  check(
    view.getUint16(8, true) === 1 && view.getUint32(12, true) <= MAX_META,
    'Unsupported patch version or metadata size.',
  )
  const { manifest, start } = await readHeader(file, magic, job)
  const patch = parseDocument(manifest, 1)
  validatePatch(patch)
  const blobs = new Map<string, Blob>()
  let offset = start
  const ids = Object.keys(patch.assets).sort()
  if (patch.bundled)
    for (const [i, key] of ids.entries()) {
      const asset = patch.assets[key]
      const data = await verified(file.slice(offset, offset + asset.size), asset, part(job, i, ids.length))
      blobs.set(key, data)
      offset += asset.size
    }
  check(offset === file.size, 'Wrong number of sample bytes or unexpected trailing data.')
  job.signal?.throwIfAborted()
  job.progress?.(1)
  return { patch, blobs }
}

export function dependencies(file: PatchFile, current: Project['assets'], available: Blobs) {
  const missing: Asset[] = [],
    reused: Asset[] = [],
    required: Asset[] = []
  for (const asset of Object.values(file.patch.assets)) {
    const known = current[asset.id]
    if (known) {
      check(
        known.size === asset.size &&
          known.frames === asset.frames &&
          known.rate === asset.rate &&
          known.channels === asset.channels,
        'The receiving project has conflicting metadata for ' + asset.name + '.',
      )
      if (available.get(asset.id)?.size === asset.size) {
        reused.push(asset)
        continue
      }
    }
    if (file.blobs.get(asset.id)?.size === asset.size) required.push(asset)
    else missing.push(asset)
  }
  return { required, missing, reused }
}

/** Match only requested original bytes, independent of filename. Return a
 * new staged map so cancellation cannot partially change a selection. */
export async function locatePatch(file: PatchFile, candidates: Blob[], job: Job = {}): Promise<PatchFile> {
  const blobs = new Map(file.blobs)
  const sizes = new Set(
    Object.values(file.patch.assets)
      .filter((a) => !blobs.has(a.id))
      .map((a) => a.size),
  )
  for (const [i, candidate] of candidates.entries()) {
    job.signal?.throwIfAborted()
    if (!sizes.has(candidate.size)) continue
    const key = await hashBlob(candidate, part(job, i, candidates.length))
    if (file.patch.assets[key]?.size === candidate.size) blobs.set(key, candidate)
  }
  job.signal?.throwIfAborted()
  job.progress?.(1)
  return { patch: file.patch, blobs }
}
