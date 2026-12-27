import type { Asset, Blobs, Job, Range, Song, Sources } from '../../model'
import { mediaTask, printSources, saveMediaToHandle } from '../index'
import type { ExportReport } from '../types'
import { pictures } from './items'

export type Container = 'mp4' | 'webm'
export type MovieOptions = {
  format: Container
  width: 640 | 1280 | 1920
  fps: number
  range: Range
  bitrate: number
}
export type VideoProbe = Pick<MovieOptions, 'width' | 'fps' | 'bitrate'> & { withAudio: boolean }
export type VideoChoice = { format: Container; ok: boolean; error?: string }
export type MovieRequest = {
  op: 'movie'
  song: Song
  sources: Sources
  assets: Record<string, Asset>
  blobs: Blobs
  options: MovieOptions
  port?: MessagePort
}
export type MovieReport = { videoFrames: number; report?: ExportReport; bytes: number }
export type Movie = MovieReport & { blob: Blob }

const capabilities = new Map<string, VideoChoice[]>()
export async function videoChoices(config?: VideoProbe, job: Job = {}) {
  const key = JSON.stringify(config ?? {})
  const cached = capabilities.get(key)
  if (cached) return cached
  const choices = await mediaTask<VideoChoice[]>({ op: 'videoCapabilities', config }, job)
  if (capabilities.size > 15) capabilities.clear()
  capabilities.set(key, choices)
  return choices
}
export function resetVideoChoices() {
  capabilities.clear()
}

function snapshot(
  song: Song,
  sources: Sources,
  assets: Record<string, Asset>,
  library: Blobs,
  options: MovieOptions,
): MovieRequest {
  const blobs: Blobs = new Map()
  for (const item of pictures(song)) {
    if (item.kind === 'title') continue
    const blob = library.get(item.assetId)
    if (!blob) throw new Error('Relink the picture source before rendering.')
    blobs.set(item.assetId, blob)
  }
  const visualAssets = Object.fromEntries([...blobs.keys()].map((id) => [id, assets[id]]))
  const frozen = structuredClone({ song, assets: visualAssets, options })
  return { op: 'movie', ...frozen, sources: printSources(song, sources), blobs }
}

export function renderPicture(
  song: Song,
  sources: Sources,
  assets: Record<string, Asset>,
  library: Blobs,
  options: MovieOptions,
  job: Job,
) {
  return mediaTask<Movie>(snapshot(song, sources, assets, library, options), job)
}

export function renderPictureToHandle(
  song: Song,
  sources: Sources,
  assets: Record<string, Asset>,
  library: Blobs,
  options: MovieOptions,
  handle: FileSystemFileHandle,
  job: Job,
) {
  const request = snapshot(song, sources, assets, library, options)
  return saveMediaToHandle<MovieReport>(handle, (port) => ({ ...request, port }), job)
}
