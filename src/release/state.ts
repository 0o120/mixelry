import type { Asset, Meter, Tempo } from '../model'
import { TempoMap, MeterMap } from '../engine/time'

export type LinkedMix = {
  project: string
  revision: string
  title: string
  portable: boolean
  /** The active document owns this print even if it is later reopened under a fresh ID. */
  session?: true
  tempo: Tempo[]
  meters: Meter[]
}
export type Master = {
  id: string
  assetId: string
  title: string
  artist: string
  link?: LinkedMix
  // Signed time before this item in project frames. A negative value
  // requests an equal-power overlap with the previous printed master.
  spacing: number
  gainDb: number
  loudness?: number
  truePeak?: number
}
export type Release = { title: string; artist: string; items: Master[] }
export const maxMasters = 99
const label = (n: unknown, max = 160) => typeof n === 'string' && n.length <= max && !n.includes('\0')
const key = (v: unknown) => label(v, 256) && !!v
const level = (v: unknown) =>
  v === undefined || (typeof v === 'number' && Number.isFinite(v) && Math.abs(v) < 1e6)
export function validRelease(set: Release, assets: Record<string, Asset>) {
  if (
    !set ||
    !label(set.title) ||
    !label(set.artist) ||
    !Array.isArray(set.items) ||
    set.items.length > maxMasters
  )
    return false
  const ids = new Set<string>()
  for (const t of set.items) {
    if (
      !t ||
      !key(t.id) ||
      ids.has(t.id) ||
      !label(t.title) ||
      !label(t.artist) ||
      !Number.isSafeInteger(t.spacing) ||
      Math.abs(t.spacing) > 60 * 48000 ||
      !Number.isFinite(t.gainDb) ||
      t.gainDb < -60 ||
      t.gainDb > 12 ||
      !level(t.loudness) ||
      !level(t.truePeak)
    )
      return false
    ids.add(t.id)
    if (
      typeof t.assetId !== 'string' ||
      !Object.hasOwn(assets, t.assetId) ||
      ![1, 2].includes(assets[t.assetId].channels)
    )
      return false
    if (t.link !== undefined) {
      const l = t.link
      if (
        !l ||
        !key(l.project) ||
        !key(l.revision) ||
        typeof l.portable !== 'boolean' ||
        (l.session !== undefined && (l.session !== true || l.portable)) ||
        !label(l.title) ||
        !Array.isArray(l.tempo) ||
        !Array.isArray(l.meters) ||
        l.tempo.length > 65536 ||
        l.meters.length > 65536
      )
        return false
      try {
        if (
          l.tempo.some((t) => t.bpm < 1 || t.bpm > 1000) ||
          l.meters.some((m) => m.beats > 256 || m.unit > 128)
        )
          return false
        new TempoMap(l.tempo)
        new MeterMap(l.meters)
      } catch {
        return false
      }
    }
  }
  return true
}
