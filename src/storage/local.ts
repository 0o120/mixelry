import type { Revision } from '../model'
import { read } from './db'
import { hashDocument } from './hash'
import { applyLocalDelta, localDelta } from './history'
import { check, checkJSON, digestId, MAX_METADATA, record, safeId } from './validate'

export type Document = { text: string; created: number }
type RecordInfo = { hash: string; size: number; doc: Document }
type Base = RecordInfo & { value: Revision; sealed: boolean }
type Planned = { entry: RecordInfo; checkpoint?: RecordInfo }

export const LOCAL_MIN_BYTES = 128 * 1024
export const MAX_PATCH_BYTES = 256 * 1024
const compact = /^delta1:([a-f0-9]{64}):([a-f0-9]{64})$/
const checkpoint = /^base1:[a-f0-9]{64}$/
const encoder = new TextEncoder()
const bad = () => new Error('A local save is missing or damaged. Try the previous save or a portable copy.')

export function isRevisionAddress(key: unknown): key is string {
  return digestId(key) || (typeof key === 'string' && compact.test(key))
}
export function isCheckpoint(key: unknown): key is string {
  return typeof key === 'string' && checkpoint.test(key)
}
export function dependency(key: string) {
  const bits = compact.exec(key)
  return bits ? 'base1:' + bits[1] : undefined
}
export function logicalHash(key: string) {
  return compact.exec(key)?.[2] ?? key
}

export async function encode(object: unknown): Promise<RecordInfo> {
  const text = JSON.stringify(object)
  const bytes = encoder.encode(text)
  if (bytes.length > MAX_METADATA) throw new Error('One revision exceeds the local metadata limit of 64 MiB.')
  return { hash: await hashDocument(bytes), size: bytes.length, doc: { text, created: Date.now() } }
}

async function documentAt(store: 'generations' | 'revisions', key: string, limit: number) {
  const doc = await read<Document>(store, key)
  if (!doc || typeof doc.text !== 'string' || doc.text.length > limit) throw bad()
  const data = encoder.encode(doc.text)
  if (data.length > limit) throw bad()
  return { doc, data }
}
export async function checkedDocument(store: 'generations' | 'revisions', key: string) {
  const hash = store === 'revisions' && isCheckpoint(key) ? key.slice(6) : key
  if (!digestId(hash)) throw bad()
  const { doc, data } = await documentAt(store, key, MAX_METADATA)
  if ((await hashDocument(data)) !== hash) throw bad()
  return { doc, size: data.length, hash }
}

function parseRevision(text: string): Revision {
  const row: unknown = JSON.parse(text)
  checkJSON(row, undefined, 46)
  check(record(row) && safeId(row.id) && record(row.song), 'stored revision snapshot')
  return row as Revision
}

/** Only direct full records can serve as a checkpoint. A reserved prefix
 * prevents older cleanup code from identifying either key as an orphaned
 * legacy digest. The full logical revision digest remains authoritative. */
export class RevisionReader {
  private cached?: Base
  async basis(key: string) {
    const ref = dependency(key) ?? key
    if (isCheckpoint(ref) && this.cached?.sealed && this.cached.hash === ref.slice(6)) return this.cached
    const source = await checkedDocument('revisions', ref)
    const value = parseRevision(source.doc.text)
    const row = { ...source, value, sealed: isCheckpoint(ref) }
    if (row.sealed) this.cached = row
    return row
  }
  async load(key: string): Promise<Revision> {
    if (digestId(key)) return parseRevision((await checkedDocument('revisions', key)).doc.text)
    if (!isRevisionAddress(key)) throw bad()
    const base = await this.basis(key)
    const { doc } = await documentAt('revisions', key, MAX_PATCH_BYTES)
    try {
      const operation: unknown = JSON.parse(doc.text)
      checkJSON(operation, undefined, 104)
      check(JSON.stringify(operation) === doc.text, 'ambiguous local operation')
      // Each inherited field is read at most once at its own position.
      // The base plus this one bounded operation bounds transient expansion.
      const value = applyLocalDelta(base.value, operation)
      checkJSON(value, undefined, 46)
      if ((await encode(value)).hash !== logicalHash(key)) throw bad()
      return value
    } catch (error) {
      throw new Error('A local revision is missing or damaged. Try the previous save or a portable copy.', {
        cause: error,
      })
    }
  }
}

/** The dedicated document worker may reuse one validated parse. A fresh
 * IDB read must still agree with the exact bytes checked previously.
 * Never use this as a fallback for missing or corrupted stored data. */
let active: Base | undefined
async function forSave(key: string) {
  const basis = dependency(key)
  if (basis && active && basis === 'base1:' + active.hash) {
    const current = await read<Document>('revisions', basis)
    if (current?.text !== active.doc.text) throw bad()
    return active
  }
  const result = await new RevisionReader().basis(key)
  active = result.sealed && result.size <= 4 * 1024 ** 2 ? result : undefined
  return result
}

/** Select the compact representation only for recurring large snapshots.
 * A major rewrite starts a fresh full checkpoint instead of extending a
 * dependency chain. Small revisions remain ordinary version-one records. */
export class RevisionWriter {
  private base?: Base
  constructor(private readonly previous?: string) {}
  async plan(value: Revision, enable: boolean): Promise<Planned> {
    const full = await encode(value)
    if (!enable || full.size < LOCAL_MIN_BYTES) return { entry: full }
    if (!this.base && this.previous) this.base = await forSave(this.previous)
    const base = this.base
    if (base && base.hash !== full.hash && base.size >= LOCAL_MIN_BYTES && base.size <= full.size * 2) {
      const operation = localDelta(base.value, value)
      if (operation && operation[0] !== 0) {
        const text = JSON.stringify(operation)
        const size = text.length > MAX_PATCH_BYTES ? Infinity : encoder.encode(text).length
        if (size <= MAX_PATCH_BYTES && size <= full.size / 4) {
          // Exercise the actual serialized operation before anything can
          // be published. The staged text must also match on IDB readback.
          const stored: unknown = JSON.parse(text)
          checkJSON(stored, undefined, 104)
          check(JSON.stringify(applyLocalDelta(base.value, stored)) === full.doc.text, 'local edit replay')
          const hash = 'delta1:' + base.hash + ':' + full.hash
          const entry = { hash, size, doc: { text, created: full.doc.created } }
          let checkpoint: RecordInfo | undefined
          if (!base.sealed) {
            checkpoint = { hash: 'base1:' + base.hash, size: base.size, doc: base.doc }
            base.sealed = true
          }
          return { entry, checkpoint }
        }
      }
    }
    this.base = { ...full, value, sealed: false }
    return { entry: full }
  }
}
