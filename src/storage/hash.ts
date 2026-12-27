import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from '@noble/hashes/utils.js'
import type { Job } from '../model'

export const BLOCK = 2 * 1024 * 1024

export function hashBytes(bytes: Uint8Array): string {
  return bytesToHex(sha256(bytes))
}

/** Large, already materialized metadata blocks can use the browser's
 * digest implementation without creating another Blob and reading it back. */
export async function hashDocument(bytes: Uint8Array<ArrayBuffer>) {
  if (bytes.length >= 32 * 1024 && bytes.length <= 8 * 1024 ** 2 && globalThis.crypto?.subtle) {
    return bytesToHex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)))
  }
  return hashBytes(bytes)
}

/** Hash the original encoded bytes. Reading slices avoids materialising an
 * entire recording in memory just to identify it. Call in a worker for I/O. */
export async function hashBlob(blob: Blob, job: Job = {}): Promise<string> {
  const { signal, progress } = job
  signal?.throwIfAborted()
  if (blob.size <= BLOCK && globalThis.crypto?.subtle) {
    const bytes = await blob.arrayBuffer()
    if (bytes.byteLength !== blob.size) throw new Error('Incomplete file read.')
    const hash = await crypto.subtle.digest('SHA-256', bytes)
    signal?.throwIfAborted()
    progress?.(1)
    return bytesToHex(new Uint8Array(hash))
  }
  const hash = sha256.create()
  for (let start = 0; start < blob.size; start += BLOCK) {
    const end = Math.min(blob.size, start + BLOCK)
    const bytes = new Uint8Array(await blob.slice(start, end).arrayBuffer())
    signal?.throwIfAborted()
    if (bytes.length !== end - start) throw new Error('Incomplete file read.')
    hash.update(bytes)
    progress?.(end / blob.size)
    signal?.throwIfAborted()
  }
  if (!blob.size) progress?.(1)
  return bytesToHex(hash.digest())
}
