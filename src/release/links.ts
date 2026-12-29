import type { Project } from '../model'
import type { Master } from './state'

/** Local project IDs must change when cloning a document, while portable
 * references continue to mean the exact external file the user chose.
 * Only bind references whose source explicitly accompanies the copy. */
export function bindMasters<T extends { items: Master[] }>(
  set: T,
  owner: string,
  copies?: ReadonlyMap<string, string>,
): T {
  let changed = false
  const items = set.items.map((item) => {
    const link = item.link
    if (!link || link.portable) return item
    const project = link.session ? owner : copies?.get(link.project)
    if (!project || project === link.project) return item
    changed = true
    return { ...item, link: { ...link, project } }
  })
  return changed ? { ...set, items } : set
}

/** Allocate every destination before reading a library, so an album can
 * precede its source. Keep identical histories shared in memory and never
 * modify the old session, master media, item IDs or source revision IDs. */
export function copyWithMasters(
  project: Project,
  id: string,
  copies: ReadonlyMap<string, string> = new Map([[project.id, id]]),
): Project {
  const cache = new WeakMap<object, object>()
  function bind<T extends { items: Master[] }>(value?: T) {
    if (!value) return
    let replacement = cache.get(value) as T | undefined
    if (!replacement) {
      replacement = bindMasters(value, id, copies)
      cache.set(value, replacement)
    }
    return replacement
  }
  const revisions = project.revisions.map((r) => {
    const { song } = r
    if (!song.release && !song.show) return r
    const release = bind(song.release),
      show = bind(song.show)
    if (release === song.release && show === song.show) return r
    return { ...r, song: { ...song, ...(release && { release }), ...(show && { show }) } }
  })
  return { ...project, id, revisions }
}
