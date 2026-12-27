import type { Job, Project, Revision } from '../model'
import {
  check,
  checkJSON,
  checkProjectShape,
  checkRevision,
  checkRevisions,
  integer,
  MAX_METADATA,
  record,
} from './validate'

/** The wire-format budget always applies, even when logical snapshots
 * are larger. Each reconstructed revision also retains the original
 * depth, type, node, text, field and 64 MiB document checks. */
export const V1_PREFERRED_BYTES = 8 * 1024 ** 2
export const MAX_EXPANDED = 1024 ** 3
export const MAX_LOGICAL_NODES = 64_000_000
export const MAX_OWNED_ENTRIES = 10_000_000
export const HISTORY_CODEC = 'previous-snapshot-1'

type Fields = Record<string, unknown>
type Changes = Record<string, Delta>
type Delta = [0, unknown] | [1, string[] | null, Changes] | [2, number, Changes]
type Size = { bytes: number; nodes: number; entries: number }
const jsonKeys = (record: Fields) => Object.keys(record).filter((key) => record[key] !== undefined)
// A dense set of millions of tiny replacements costs far more temporary
// memory and wire bytes than the literal list. Bound each generated map.
const MAX_EDITED_CHILDREN = 32_768
const sameKeys = (a: string[], b: string[]) => a.length === b.length && a.every((key, i) => key === b[i])
const encoder = new TextEncoder()

// Count UTF-8 bytes of the compact JSON scalar, including escaping,
// without constructing the full expanded document. Cache repeated short
// keys and IDs in a fixed-size dictionary.
function stringBytes(value: string) {
  const text = JSON.stringify(value)
  return /[\u0080-\uffff]/.test(text) ? encoder.encode(text).length : text.length
}

/** A shell is an object or array allocated for a changed path. Charge its
 * full width before allocating it. A tiny patch targeting one index of a
 * very wide array still pays for every reference stored by the new array. */
class Budget {
  private readonly sizes = new WeakMap<object, Size>()
  private readonly strings = new Map<string, number>()
  expanded = 0
  logical = 0
  owned = 0

  reserve(entries: number) {
    this.owned += entries
    check(this.owned <= MAX_OWNED_ENTRIES, 'history allocation limit')
  }
  literal(value: unknown) {
    // Two literal positions may reference the same JS object on input.
    // JSON serializes it twice, so the reader must budget for two copies.
    this.reserve(this.size(value).entries)
  }
  private quoted(value: string) {
    const cached = this.strings.get(value)
    if (cached !== undefined) return cached
    const bytes = stringBytes(value)
    if (value.length <= 128 && this.strings.size < 16384) this.strings.set(value, bytes)
    return bytes
  }
  size(value: unknown): Size {
    if (value === null || typeof value !== 'object') {
      const bytes = typeof value === 'string' ? this.quoted(value) : String(value).length
      return { bytes, nodes: 1, entries: 0 }
    }
    const known = this.sizes.get(value)
    if (known) return known
    const array = Array.isArray(value)
    const keys = array ? undefined : jsonKeys(value as Fields)
    const length = array ? value.length : keys!.length
    let bytes = 2 + Math.max(0, length - 1),
      nodes = 1,
      entries = length + 1
    for (let i = 0; i < length; i++) {
      const key = keys?.[i]
      const next = this.size(key === undefined ? (value as unknown[])[i] : (value as Fields)[key])
      bytes += next.bytes + (key === undefined ? 0 : this.quoted(key) + 1)
      nodes += next.nodes
      entries += next.entries
      check(bytes <= MAX_METADATA, 'snapshot exceeds 64 MiB')
      check(nodes <= 10_000_000, 'snapshot size')
    }
    const size = { bytes, nodes, entries }
    this.sizes.set(value, size)
    return size
  }
  add(value: unknown, comma = false) {
    const size = this.size(value)
    this.expanded += size.bytes + (comma ? 1 : 0)
    this.logical += size.nodes
    check(this.expanded <= MAX_EXPANDED, 'expanded history exceeds 1 GiB')
    check(this.logical <= MAX_LOGICAL_NODES, 'expanded history node limit')
  }
}

/** Every operation is relative to this exact position in the immediately
 * preceding stored snapshot. The musical parent ID is ordinary data and
 * can point in either direction. No user-controlled path is evaluated. */
function delta(before: unknown, after: unknown, edits?: { remaining: number }): Delta | undefined {
  if (before === after) return
  if (Array.isArray(before) && Array.isArray(after)) {
    const changes: Changes = {}
    let count = 0,
      literals = 0
    for (let i = 0; i < after.length; i++) {
      const child = delta(before[i], after[i], edits)
      if (child) {
        if (edits && --edits.remaining < 0) return [0, after]
        changes[i] = child
        count++
        if (child[0] === 0) literals++
      }
      if (count >= MAX_EDITED_CHILDREN) return [0, after]
    }
    if (!count && before.length === after.length) return
    if (count === literals && count === after.length) return [0, after]
    return [2, after.length, changes]
  }
  if (record(before) && record(after)) {
    const original = jsonKeys(before),
      current = jsonKeys(after)
    const keys = sameKeys(original, current) ? null : current
    const changes: Changes = {}
    let count = 0,
      literals = 0
    for (const key of current) {
      const base = Object.hasOwn(before, key) ? before[key] : undefined
      const child = delta(base, after[key], edits)
      if (child) {
        if (edits && --edits.remaining < 0) return [0, after]
        changes[key] = child
        count++
        if (child[0] === 0) literals++
      }
      if (count >= MAX_EDITED_CHILDREN) return [0, after]
    }
    if (!count && !keys) return
    if (count === literals && count === current.length) return [0, after]
    return [1, keys, changes]
  }
  return [0, after]
}

function overlay(base: unknown, operation: unknown, budget?: Budget, depth = 0): unknown {
  check(depth <= 46 && Array.isArray(operation), 'history operation')
  const [code, arg, changes] = operation
  if (code === 0) {
    check(operation.length === 2 && arg !== undefined, 'history literal')
    budget?.literal(arg)
    return arg
  }
  check(operation.length === 3 && record(changes), 'history changes')
  const changed = Object.keys(changes)
  if (code === 1) {
    check(record(base) && (arg === null || Array.isArray(arg)), 'history object')
    const keys: string[] = arg ?? jsonKeys(base)
    budget?.reserve(keys.length + 1)
    const out: Fields = {}
    let count = 0
    for (const key of keys) {
      check(
        typeof key === 'string' &&
          key !== '__proto__' &&
          key !== 'constructor' &&
          key !== 'prototype' &&
          !Object.hasOwn(out, key),
        'history key',
      )
      const inherited = Object.hasOwn(base, key) && base[key] !== undefined
      if (Object.hasOwn(changes, key)) {
        out[key] = overlay(inherited ? base[key] : undefined, changes[key], budget, depth + 1)
        count++
      } else {
        check(inherited, 'history missing field')
        out[key] = base[key]
      }
    }
    check(count === changed.length && (!arg || sameKeys(keys, Object.keys(out))), 'history object fields')
    return out
  }
  check(code === 2 && Array.isArray(base) && integer(arg, 0, MAX_OWNED_ENTRIES), 'history array')
  check(arg <= base.length + changed.length, 'history array length')
  budget?.reserve(arg + 1)
  let added = 0
  for (const key of changed) {
    const i = Number(key)
    check(integer(i, 0, arg - 1) && String(i) === key, 'history array index')
    if (i >= base.length) added++
  }
  check(added === Math.max(0, arg - base.length), 'history missing array item')
  const out = base.slice(0, arg)
  for (const key of changed) {
    const i = Number(key)
    out[i] = overlay(base[i], changes[key], budget, depth + 1)
  }
  return out
}

/** Local revision documents are independently checked before comparison.
 * Reuse only identical subtrees at the same position across versions. */
export function shareRevision(prior: Revision | undefined, next: Revision): Revision {
  if (!prior) return next
  const patch = delta(prior, next)
  return patch ? (overlay(prior, patch) as Revision) : prior
}

/** Local records use the same restricted operations as portable layout
 * two, always with a single, complete, independently checked base. */
export function localDelta(base: Revision, next: Revision) {
  // Dense replacement jobs stay as full snapshots. Avoid constructing
  // a second large operation tree while checking a local autosave.
  return delta(base, next, { remaining: 4096 })
}
export function applyLocalDelta(base: Revision, operation: unknown) {
  const next = overlay(base, operation)
  check(record(next), 'local revision')
  return next as Revision
}

/** postMessage preserves shared identities, but drops frozen descriptors.
 * Reassert the immutable snapshot contract at the receiving boundary. */
export function freezeHistory(project: Project) {
  if (project.revisions.length < 2) return
  const freeze = (value: unknown): void => {
    if (!value || typeof value !== 'object' || Object.isFrozen(value)) return
    Object.freeze(value)
    if (Array.isArray(value)) {
      for (const item of value) freeze(item)
    } else for (const key of Object.keys(value)) freeze((value as Fields)[key])
  }
  freeze(project.revisions)
}

function sequence(value: unknown) {
  check(record(value) && Array.isArray(value.revisions) && value.revisions.length > 0, 'history')
  check(
    Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null,
    'metadata object',
  )
  const header = { ...value, revisions: [] } as unknown as Project
  checkJSON(header)
  checkProjectShape(header)
  const budget = new Budget()
  budget.literal(header)
  budget.reserve(value.revisions.length)
  budget.add(header)
  return { header, rows: value.revisions as unknown[], budget }
}

/** Encode and replay against the same bounded overlay implementation. The
 * replay verifies allocation limits even for independent cloned snapshots
 * whose shared structure was lost on the way into this worker. */
export function compactHistory(project: Project, job: Job = {}) {
  const { header, budget } = sequence(project)
  checkRevisions(project.head, project.revisions)
  const rows: unknown[] = []
  let prior: unknown
  let wire = budget.expanded
  let last = performance.now()
  for (const revision of project.revisions) {
    job.signal?.throwIfAborted()
    checkJSON(revision, undefined, 46)
    checkRevision(revision, project.assets)
    let entry = prior === undefined ? revision : delta(prior, revision)
    check(entry !== undefined, 'duplicate revision')
    const cost = budget.owned
    if (prior === undefined) budget.literal(revision)
    let next = prior === undefined ? revision : overlay(prior, entry, budget)
    const size = budget.size(next)
    let bytes = encoder.encode(JSON.stringify(entry)).length
    // Editing most of a dense table can be smaller as a full literal.
    // Include the four bytes of its [0,...] wrapper in the comparison.
    if (prior !== undefined && bytes > size.bytes + 4 && cost + size.entries <= MAX_OWNED_ENTRIES) {
      budget.owned = cost
      budget.literal(revision)
      entry = [0, revision]
      next = revision
      bytes = size.bytes + 4
    }
    budget.add(next, rows.length > 0)
    wire += bytes + (rows.length ? 1 : 0)
    check(Math.min(wire, budget.expanded) <= MAX_METADATA, 'compact history exceeds 64 MiB')
    rows.push(entry)
    prior = next
    if (performance.now() - last > 50) {
      job.progress?.(rows.length / project.revisions.length)
      last = performance.now()
    }
  }
  job.progress?.(1)
  job.signal?.throwIfAborted()
  return {
    encoded: { ...header, revisions: rows },
    expanded: budget.expanded,
    logical: budget.logical,
    owned: budget.owned,
    wire,
  }
}

export async function expandHistory(value: unknown, job: Job = {}) {
  const { signal } = job
  const { header, rows, budget } = sequence(value)
  const revisions: Revision[] = []
  let last = performance.now()
  for (let i = 0; i < rows.length; i++) {
    if (performance.now() - last > 50) {
      job.progress?.(i / rows.length)
      if (signal) await new Promise((resolve) => setTimeout(resolve, 0))
      last = performance.now()
    }
    signal?.throwIfAborted()
    const next = i === 0 ? rows[i] : overlay(revisions[i - 1], rows[i], budget)
    if (i === 0) budget.literal(next)
    check(record(next), 'revision')
    budget.add(next, i > 0)
    checkJSON(next, undefined, 46)
    const revision = next as Revision
    checkRevision(revision, header.assets)
    revisions.push(revision)
  }
  checkRevisions(header.head, revisions)
  job.progress?.(1)
  signal?.throwIfAborted()
  return { project: { ...header, revisions }, expanded: budget.expanded, logical: budget.logical }
}
