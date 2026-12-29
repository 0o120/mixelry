import type { Song } from '../model'

/** WAVEFORMATEXTENSIBLE speaker bits. The channel order is ascending bit order
 * and is shared by the worker, meters, route editor and file header. */
export const speakers = {
  FL: [0x1, 'Front left'],
  FR: [0x2, 'Front right'],
  FC: [0x4, 'Front center'],
  LFE: [0x8, 'Low frequency effects'],
  BL: [0x10, 'Back left'],
  BR: [0x20, 'Back right'],
  SL: [0x200, 'Side left'],
  SR: [0x400, 'Side right'],
  TFL: [0x1000, 'Top front left'],
  TFR: [0x4000, 'Top front right'],
  TBL: [0x8000, 'Top back left'],
  TBR: [0x20000, 'Top back right'],
} as const

export type Speaker = keyof typeof speakers
export const layouts = {
  quad: ['FL', 'FR', 'BL', 'BR'],
  '5.1': ['FL', 'FR', 'FC', 'LFE', 'BL', 'BR'],
  '5.1(side)': ['FL', 'FR', 'FC', 'LFE', 'SL', 'SR'],
  '7.1': ['FL', 'FR', 'FC', 'LFE', 'BL', 'BR', 'SL', 'SR'],
  '5.1.4': ['FL', 'FR', 'FC', 'LFE', 'BL', 'BR', 'TFL', 'TFR', 'TBL', 'TBR'],
  '7.1.4': ['FL', 'FR', 'FC', 'LFE', 'BL', 'BR', 'SL', 'SR', 'TFL', 'TFR', 'TBL', 'TBR'],
} as const satisfies Record<string, readonly Speaker[]>

export type Layout = keyof typeof layouts
export const layoutKeys = Object.keys(layouts) as Layout[]
export const pairs: Partial<Record<Speaker, Speaker>> = {
  FL: 'FR',
  BL: 'BR',
  SL: 'SR',
  TFL: 'TFR',
  TBL: 'TBR',
}
export function channelMask(layout: Layout) {
  return (layouts[layout] as readonly Speaker[]).reduce((m, k) => m | speakers[k][0], 0)
}

/** Numeric values select one original media channel, zero based, before
 * stereo track processing. Strings address a post-fader stereo tap. */
export type Signal = 'left' | 'right' | 'mid' | 'side' | number
export type SpatialFeed = {
  id: string
  trackId: string
  signal: Signal
  gainDb: number
  polarity?: boolean
  muted?: boolean
}
/** Pair mode addresses the matching right speaker using equal-power pan
 * from -1 on the left to +1 on the right. */
export type SpatialRoute = SpatialFeed & { to: Speaker; pan?: number }
/** A mono position at unit distance. Positive azimuth points to the left.
 * Height layouts can elevate a source from the horizon to the zenith. */
export type SpatialPoint = { frame: number; azimuth: number; elevation?: number }
export type SpatialObject = SpatialFeed & { name: string; points: SpatialPoint[] }
export const objectLayouts: readonly Layout[] = ['5.1', '7.1', '5.1.4', '7.1.4']
export const OBJECT_LIMIT = 16
export const POINT_LIMIT = 512
export type SpatialProfile = {
  id: string
  name: string
  layout: Layout
  foldGainDb: number
  routes: SpatialRoute[]
  objects?: SpatialObject[]
}
export const PROFILE_LIMIT = 16
export const ROUTE_LIMIT = 256

function label(s: string, length: number) {
  return typeof s === 'string' && s.length <= length && s.trim().length && !s.includes('\0')
}
function bounded(value: number, min: number, max: number) {
  return Number.isFinite(value) && value >= min && value <= max
}

/** Profiles are revision data. Validate at import and again before rendering
 * so an unresolved route can never silently change its source or speaker. */
export function validateSpatial(song: Song): void {
  const profiles = song.spatial
  if (profiles === undefined) return
  if (!Array.isArray(profiles) || profiles.length > PROFILE_LIMIT)
    throw Error('Too many spatial profiles or an invalid profile list.')
  const tracks = new Set([song.master.id, ...song.tracks.map((t) => t.id)])
  const names = new Set<string>()
  for (const p of profiles) {
    if (
      !p ||
      !label(p.id, 256) ||
      names.has(p.id) ||
      !label(p.name, 80) ||
      !layoutKeys.includes(p.layout) ||
      !bounded(p.foldGainDb, -96, 0) ||
      !Array.isArray(p.routes) ||
      p.routes.length > ROUTE_LIMIT
    )
      throw Error('Invalid spatial profile, speaker layout or fold-down level.')
    names.add(p.id)
    const outputs: readonly Speaker[] = layouts[p.layout]
    const ids = new Set<string>()
    function validateFeed(feed: SpatialFeed) {
      if (
        !feed ||
        !label(feed.id, 256) ||
        ids.has(feed.id) ||
        !tracks.has(feed.trackId) ||
        !bounded(feed.gainDb, -96, 24) ||
        (feed.muted !== undefined && typeof feed.muted !== 'boolean') ||
        (feed.polarity !== undefined && typeof feed.polarity !== 'boolean') ||
        (typeof feed.signal === 'number'
          ? !Number.isInteger(feed.signal) || !bounded(feed.signal, 0, 31) || feed.trackId === song.master.id
          : !['left', 'right', 'mid', 'side'].includes(feed.signal))
      )
        throw Error('Invalid spatial source, gain or destination in ' + p.name + '.')
      ids.add(feed.id)
    }
    for (const feed of p.routes) {
      validateFeed(feed)
      if (
        !outputs.includes(feed.to) ||
        (feed.pan !== undefined && (!bounded(feed.pan, -1, 1) || !pairs[feed.to]))
      )
        throw Error('Invalid spatial speaker or pan in ' + p.name + '.')
    }
    if (p.objects !== undefined) {
      if (!Array.isArray(p.objects) || p.objects.length > OBJECT_LIMIT || !objectLayouts.includes(p.layout))
        throw Error('Invalid spatial object count or layout.')
      for (const obj of p.objects) {
        validateFeed(obj)
        if (
          !label(obj.name, 80) ||
          !Array.isArray(obj.points) ||
          !obj.points.length ||
          obj.points.length > POINT_LIMIT
        )
          throw Error('Invalid spatial object or motion path.')
        let last = -1
        for (const point of obj.points) {
          if (
            !point ||
            !Number.isSafeInteger(point.frame) ||
            point.frame <= last ||
            point.frame > 1e12 ||
            !bounded(point.azimuth, -180, 180) ||
            (point.elevation !== undefined && !bounded(point.elevation, 0, p.layout.endsWith('.4') ? 90 : 0))
          )
            throw Error('Spatial points need increasing frame numbers and valid speaker angles.')
          last = point.frame
        }
      }
    }
  }
}

export function removeSpatialTrack(song: Song, id: string): void {
  for (const p of song.spatial ?? []) {
    if (p.routes.some((r) => r.trackId === id)) p.routes = p.routes.filter((r) => r.trackId !== id)
    if (p.objects?.some((r) => r.trackId === id)) p.objects = p.objects.filter((r) => r.trackId !== id)
  }
}
