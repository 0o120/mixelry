import type { Clip } from './model'

/** Apply a complete replacement to an existing draft. Absent fields matter.
 * A fully opened trim must drop its hidden window, and a shortened linked
 * clip must detach, even when the new value has no such field at all. */
export function replaceClip(target: Clip, next: Clip) {
  if (target.kind !== next.kind || target.id !== next.id) throw Error('The selected clip has changed.')
  for (const name of Object.keys(target)) if (!Object.hasOwn(next, name)) Reflect.deleteProperty(target, name)
  Object.assign(target, next)
}
