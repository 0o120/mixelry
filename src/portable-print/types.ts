import type { Blobs, Project, Revision, Song, Sources } from '../model'

export const LIMIT_TRACKS = 128
export const LIMIT_BYTES = 1536 * 1024 ** 2
export const LIMIT_ALIGNMENT = 64 * 1024 ** 2

export type Capture = {
  source: string
  assetId: string
  delay: number
  first: number
  end: number
  peak: number
  over: number
}
export type AudioPrint = Capture & { blob: Blob }
export type Timing = {
  frames: number
  body: number
  latency: number
  truePeakDb?: number
  lufs?: number
}
export type Rendered = Timing & {
  outputs: AudioPrint[]
  peakCache: number
}
export type PrintRequest = { op: 'portablePrint'; song: Song; sources: Sources; picks: string[] }
export type Facts = Timing & {
  version: 1
  acknowledged: boolean
  outputs: Capture[]
}
export type PrintRevision = Revision & { portablePrint: Facts }
export type Bundle = {
  source: Revision
  rendered: PrintRevision
  project: Project
  blobs: Blobs
}
export type Plan = { frames: number; body: number; bytes: number; count: number }
export function sizeFor(frames: number, count: number) {
  if (!Number.isSafeInteger(count) || count < 1 || count > LIMIT_TRACKS + 1)
    throw Error('Choose up to 128 channel prints alongside the full mix.')
  const bytes = count * (56 + frames * 8)
  if (!Number.isSafeInteger(frames) || frames < 1 || bytes > LIMIT_BYTES)
    throw Error(
      'The prints exceed 1.5 GiB. Select fewer channels or use the regular portable save and export stems in smaller groups.',
    )
  return bytes
}
