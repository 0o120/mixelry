import type { Project } from '../model'
import { dependency, isRevisionAddress, logicalHash } from './local'
import { check, digestId, integer, record, type RevisionLink } from './validate'

export type Ref = RevisionLink & { hash: string; assets: string[]; name: string }
export type StoredRef = Omit<Ref, 'assets'> & { assets: string[] | { sameAs: number; count: number } }
export const MIN_LIST = 4

/** Keep every legacy reference as written. Only a delta1 reference may
 * replace an ordered list with a checked link to an earlier literal list.
 * No digest ordering, branch or parent relationship is changed. */
export function compactReferences(rows: Ref[]): StoredRef[] {
  if (!rows.some((row) => dependency(row.hash))) return rows
  const identities = new WeakMap<string[], number>()
  const lists = new Map<string, number>()
  return rows.map((row, index) => {
    const ids = row.assets
    if (ids.length < MIN_LIST) return row
    let first = identities.get(ids)
    if (first === undefined) {
      // Fixed-width lower-case digests make this an exact order-sensitive key.
      const sequence = ids.join('')
      first = lists.get(sequence)
      if (first === undefined) {
        lists.set(sequence, index)
        first = index
      }
      identities.set(ids, first)
    }
    if (first === index || !dependency(row.hash)) return row
    return { ...row, assets: { sameAs: first, count: ids.length } }
  })
}

export function expandReferences(rows: StoredRef[], assets: Project['assets']): Ref[] {
  const count = Object.keys(assets).length
  const linked = new WeakSet<string[]>()
  return rows.map((row, index) => {
    check(isRevisionAddress(row.hash), 'saved revision address')
    const list = row.assets
    if (Array.isArray(list)) {
      for (const id of list) check(digestId(id) && Object.hasOwn(assets, id), 'saved media reference')
      return row as Ref
    }
    check(
      dependency(row.hash) &&
        record(list) &&
        Object.keys(list).length === 2 &&
        integer(list.sameAs, 0, index - 1) &&
        integer(list.count, MIN_LIST, count),
      'saved media list',
    )
    const previous = rows[list.sameAs].assets
    check(Array.isArray(previous) && previous.length === list.count, 'saved media list count or chain')
    if (!linked.has(previous)) {
      check(new Set(previous).size === previous.length, 'duplicate saved media reference')
      linked.add(previous)
    }
    return { ...row, assets: previous }
  })
}

/** Only logical snapshots have to match to retire a journal. Rebuilding a
 * generation as one expanded string could exceed the JavaScript string
 * limit for histories sharing many original IDs. Compare one row at a time. */
export function identicalReferences(a: Ref[], b: Ref[]) {
  if (a.length !== b.length) return false
  const matches = new WeakMap<string[], string[]>()
  for (let i = 0; i < a.length; i++) {
    const left = a[i],
      right = b[i]
    if (
      JSON.stringify({ ...left, hash: logicalHash(left.hash), assets: [] }) !==
      JSON.stringify({ ...right, hash: logicalHash(right.hash), assets: [] })
    )
      return false
    if (matches.get(left.assets) === right.assets) continue
    if (left.assets.length !== right.assets.length || left.assets.some((id, j) => id !== right.assets[j]))
      return false
    matches.set(left.assets, right.assets)
  }
  return true
}
