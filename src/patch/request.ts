import type { Studio } from '../studio'

// The chosen file stays in memory until the modal takes ownership.
const pending = new WeakMap<Studio, File>()
export function openPatch(u: Studio, file: File) {
  pending.set(u, file)
  u.open('patch')
}
export function takePatch(u: Studio) {
  const file = pending.get(u)
  pending.delete(u)
  return file
}
