export type Value = {
  track: string
  param: string
  device?: string
  name: string
  control: string
  value: number
}
export type Snapshot = { id: string; name: string; frame: number; values: Value[] }

export const maxSnapshots = 64
export const maxControls = 4096
export const address = (item: { track: string; param: string }) => JSON.stringify([item.track, item.param])

const name = (v: unknown, n: number) =>
  typeof v === 'string' && v.length > 0 && v.length <= n && !v.includes('\0')

/** An absent track is allowed in a saved snapshot. Review reports the
 * missing address and refuses to bind it to a different channel by name. */
export function validSnapshots(list: Snapshot[]) {
  if (!Array.isArray(list) || list.length > maxSnapshots) return false
  const ids = new Set<string>()
  for (const s of list) {
    if (
      !s ||
      !name(s.id, 256) ||
      ids.has(s.id) ||
      !name(s.name, 80) ||
      !Number.isSafeInteger(s.frame) ||
      s.frame < 0 ||
      s.frame > 1e12 ||
      !Array.isArray(s.values) ||
      !s.values.length ||
      s.values.length > maxControls
    )
      return false
    ids.add(s.id)
    const used = new Set<string>()
    for (const value of s.values) {
      if (
        !value ||
        !name(value.track, 256) ||
        !name(value.param, 1024) ||
        !name(value.name, 160) ||
        !name(value.control, 180) ||
        (value.device !== undefined && !name(value.device, 256)) ||
        !Number.isFinite(value.value) ||
        Math.abs(value.value) > 1e12
      )
        return false
      const key = address(value)
      if (used.has(key)) return false
      used.add(key)
    }
  }
  return true
}
