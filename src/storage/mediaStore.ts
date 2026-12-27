import type { Asset, Blobs, Job, Project } from '../model'
import { BLOCK, hashBlob } from './hash'
import { prefix, read, result, transaction, write } from './db'
import { assertGate, guarded } from './guard'
import { check, digestId, integer, MAX_PAYLOAD, record } from './validate'

export type Address = {
  id: string
  key: string
  mode: 'opfs' | 'idb'
  size: number
  created: number
}

/** The only physical media names this implementation generates. Never
 * follow a project-provided path or a future generation's naming scheme. */
export function mediaKey(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value)
  )
}

/** Repoint or collect only the exact registry schema written by this app.
 * An unrecognized extension may carry retention information. */
export function storedAddress(data: unknown, id: unknown): data is Address {
  return (
    digestId(id) &&
    record(data) &&
    (Object.getPrototypeOf(data) === Object.prototype || Object.getPrototypeOf(data) === null) &&
    Object.keys(data).length === 5 &&
    data.id === id &&
    mediaKey(data.key) &&
    (data.mode === 'opfs' || data.mode === 'idb') &&
    integer(data.size, 1, MAX_PAYLOAD) &&
    integer(data.created, 0, Number.MAX_SAFE_INTEGER)
  )
}

export async function directory(create: boolean) {
  const root = await navigator.storage.getDirectory()
  const app = await root.getDirectoryHandle('mixelry', { create })
  return app.getDirectoryHandle('media', { create })
}

type Original = Pick<Asset, 'id' | 'size'>

function verifyAddress(address: Address, asset: Original) {
  check(
    digestId(address.id) &&
      address.id === asset.id &&
      address.size === asset.size &&
      mediaKey(address.key) &&
      (address.mode === 'opfs' || address.mode === 'idb'),
    'stored media address',
  )
}

async function readPart(blob: Blob, start: number) {
  const end = Math.min(blob.size, start + BLOCK)
  const part = await blob.slice(start, end).arrayBuffer()
  if (part.byteLength !== end - start)
    throw new Error('The source file changed during save. Reopen the original.')
  return part
}

async function writeFile(address: Address, blob: Blob) {
  if (
    typeof document !== 'undefined' ||
    !navigator.storage?.getDirectory ||
    typeof FileSystemFileHandle === 'undefined' ||
    !FileSystemFileHandle.prototype.createSyncAccessHandle
  )
    return false
  let dir: FileSystemDirectoryHandle
  try {
    dir = await directory(true)
  } catch (error) {
    if (error instanceof DOMException && error.name === 'QuotaExceededError') throw error
    return false
  }
  try {
    const file = await dir.getFileHandle(address.key, { create: true })
    const handle = await file.createSyncAccessHandle()
    try {
      for (let at = 0; at < blob.size; at += BLOCK) {
        const bytes = await readPart(blob, at)
        const count = handle.write(bytes, { at })
        if (count !== bytes.byteLength)
          throw new Error('Incomplete media write. Free browser storage and retry.')
      }
      await handle.flush()
      if ((await handle.getSize()) !== blob.size) throw new Error('Stored file length mismatch.')
    } finally {
      await handle.close()
    }
    return true
  } catch (error) {
    if (
      error instanceof DOMException &&
      ['SecurityError', 'NotSupportedError', 'NotAllowedError'].includes(error.name)
    ) {
      try {
        await dir.removeEntry(address.key)
      } catch {
        /* A failed create may leave no file. */
      }
      return false
    }
    throw error
  }
}

async function writeChunks(address: Address, blob: Blob) {
  for (let at = 0; at < blob.size; at += BLOCK) {
    await write('parts', [address.key, at / BLOCK], await readPart(blob, at))
  }
}

export async function removeAddress(address: Address) {
  check(mediaKey(address.key), 'media key')
  if (address.mode === 'idb') {
    await transaction(['parts'], 'readwrite', (tx) => {
      tx.objectStore('parts').delete(prefix(address.key))
    })
    return
  }
  const dir = await directory(false)
  try {
    await dir.removeEntry(address.key)
  } catch (error) {
    if (!(error instanceof DOMException && error.name === 'NotFoundError')) throw error
  }
}

export async function storedBytes(address: Pick<Address, 'key' | 'size' | 'mode'>, job: Job = {}) {
  job.signal?.throwIfAborted()
  check(mediaKey(address.key) && integer(address.size, 1, MAX_PAYLOAD), 'stored media address')
  if (address.mode === 'opfs') {
    const file = await (await directory(false)).getFileHandle(address.key)
    const blob = await file.getFile()
    if (blob.size !== address.size) throw new Error('Stored file length mismatch.')
    job.progress?.(1)
    return blob
  }
  check(address.mode === 'idb', 'media location')
  const parts: Blob[] = []
  for (let at = 0; at < address.size; at += BLOCK) {
    job.signal?.throwIfAborted()
    const part = await read<ArrayBuffer>('parts', [address.key, at / BLOCK])
    if (!(part instanceof ArrayBuffer) || part.byteLength !== Math.min(BLOCK, address.size - at)) {
      throw new Error('An audio chunk is missing from browser storage.')
    }
    // Let the browser spool Blob parts to its backing store. Never allocate
    // one contiguous JS byte array as large as the entire original file.
    parts.push(new Blob([part]))
    job.progress?.((at + part.byteLength) / address.size)
  }
  return new Blob(parts)
}

async function verified(address: Address, asset: Original) {
  verifyAddress(address, asset)
  const blob = await storedBytes(address)
  if (blob.size !== address.size || (await hashBlob(blob)) !== address.id) {
    throw new Error('Media checksum mismatch in browser storage.')
  }
  return blob
}

async function store(asset: Asset, blob: Blob, token: string, prior?: Address) {
  if (blob.size !== asset.size)
    throw new Error('Source file length changed. Relink the original before saving.')
  // Every staging area has a unique key. A concurrent save of the same
  // digest cannot truncate the other project's already published file.
  const address: Address = {
    id: asset.id,
    key: crypto.randomUUID(),
    mode: 'opfs',
    size: asset.size,
    created: Date.now(),
  }
  let keep = false
  try {
    if (!(await writeFile(address, blob))) {
      address.mode = 'idb'
      await writeChunks(address, blob)
    }
    const sealed = await verified(address, asset)
    keep = await transaction(['media', 'leases'], 'readwrite', async (tx) => {
      await assertGate(tx, token)
      const registry = tx.objectStore('media')
      const now = await result<Address | undefined>(registry.get(asset.id))
      if (now && now.key !== prior?.key) return false
      registry.put(address, asset.id)
      return true
    })
    return keep ? sealed : await loadAsset(asset)
  } finally {
    if (!keep) await removeAddress(address).catch(() => undefined)
  }
}

export async function ensureMedia(
  project: Pick<Project, 'assets'>,
  blobs: Blobs,
  unchanged: Set<string>,
  token: string,
  allowRepair = true,
) {
  const sealed: Blobs = new Map()
  for (const asset of Object.values(project.assets)) {
    if (unchanged.has(asset.id)) continue
    const prior = await read<Address>('media', asset.id)
    const blob = blobs.get(asset.id)
    if (prior) {
      try {
        sealed.set(asset.id, await verified(prior, asset))
        continue
      } catch (error) {
        if (!blob || !allowRepair) throw error
      }
    }
    if (!blob) throw new Error('An original audio file is missing. Relink it to save.')
    sealed.set(asset.id, await store(asset, blob, token, prior))
  }
  return sealed
}

export async function loadAsset(asset: Original) {
  const address = await read<Address>('media', asset.id)
  if (!address) throw new Error('Media file is missing from browser storage.')
  return verified(address, asset)
}

export async function loadBlobs(project: Pick<Project, 'assets'>, allowMissing: boolean) {
  const blobs: Blobs = new Map()
  const missing: string[] = []
  for (const asset of Object.values(project.assets)) {
    try {
      blobs.set(asset.id, await loadAsset(asset))
    } catch {
      if (!allowMissing) {
        throw new Error(
          'An original media file is missing or damaged. Open a portable copy or relink the source.',
        )
      }
      missing.push(asset.id)
    }
  }
  return { blobs, missing }
}

export async function relinkAsset(asset: Asset, blob: Blob) {
  check(digestId(asset.id) && integer(asset.size, 1) && asset.size === blob.size, 'relink file size')
  if ((await hashBlob(blob)) !== asset.id)
    throw new Error('The selected file does not match the original checksum.')
  await guarded('shared', (token) =>
    ensureMedia({ assets: { [asset.id]: asset } }, new Map([[asset.id, blob]]), new Set(), token),
  )
}

/** Hash only size-matched candidates. A renamed exact original is valid. */
export async function matchMedia(assets: Asset[], files: Blob[], job: Job = {}) {
  const wanted = new Map(assets.map((asset) => [asset.id, asset.size]))
  const matches: { id: string; index: number }[] = []
  for (let index = 0; index < files.length && wanted.size; index++) {
    job.signal?.throwIfAborted()
    const file = files[index]
    if (![...wanted.values()].includes(file.size)) continue
    const id = await hashBlob(file, {
      signal: job.signal,
      progress: (fraction) => job.progress?.((index + fraction) / files.length),
    })
    if (wanted.get(id) === file.size) {
      matches.push({ id, index })
      wanted.delete(id)
    }
  }
  return matches
}
