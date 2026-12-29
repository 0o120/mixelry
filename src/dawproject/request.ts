import type { Studio } from '../studio'

// Never keep a document in project state or put it in browser preferences.
const pending = new WeakMap<Studio, File>()

export function openDawproject(u: Studio, file: File) {
  pending.set(u, file)
  u.open('dawproject')
}

export function takeDawproject(u: Studio) {
  const file = pending.get(u)
  pending.delete(u)
  return file
}
