import type { Clip, Instrument, Job, MediaFile, Song, Track } from '../model'
import { BLOCK_FRAMES, RESIDENT_BYTES } from './common'
import { decodePcm, type PcmLayout } from './pcm'
import type { StreamSource } from './types'

/** One project may have many individually small, undoable renders. This is
 * the editor's decoded-plane budget. Blobs and engine pages have other owners. */
export const RESIDENCY_BUDGET = 192 * 1024 * 1024
export const MIN_PAGEABLE_BYTES = 256 * 1024

/** Attached by the decoder to a verified PCM file. Never retain another Blob,
 * full source plane or project in the paging information. */
export type PcmPaging = {
  id: string
  layout: PcmLayout
  peaks: Float32Array[]
  previewStride: number
}

export type ResidencyOptions = {
  budgetBytes?: number
  pinned?: ReadonlySet<string>
  preferred?: ReadonlySet<string>
}

export type ResidencyPlan = {
  changes: MediaFile[]
  beforeBytes: number
  afterBytes: number
  overBytes: number
}

/** This capability comes only from the PCM path. A codec label or extension
 * alone cannot turn a compressed file, video or disposable spool into PCM. */
function usable(file: MediaFile, paging: PcmPaging) {
  const { asset, pcm, blob } = file
  const { layout, peaks, previewStride } = paging
  const { channels, frames, stride, offset, bits, rate } = layout
  const bytes = channels * frames * 4
  return (
    paging.id === asset.id &&
    asset.size === blob.size &&
    !asset.metadata?.pictureKind &&
    !asset.metadata?.videoCodec &&
    !asset.metadata?.pictureDuration &&
    layout.codec === asset.codec &&
    channels === asset.channels &&
    frames === asset.frames &&
    rate === asset.rate &&
    rate === pcm.rate &&
    stride * 8 === channels * bits &&
    offset >= 0 &&
    offset + frames * stride <= blob.size &&
    bytes >= MIN_PAGEABLE_BYTES &&
    bytes <= RESIDENT_BYTES &&
    peaks.length === channels &&
    previewStride >= 256 &&
    peaks.every((plane) => plane.length === Math.ceil(frames / previewStride) * 2)
  )
}

function eligible(file: MediaFile): file is MediaFile & { paging: PcmPaging } {
  const { paging, pcm } = file
  return (
    !!paging &&
    !pcm.stream &&
    usable(file, paging) &&
    pcm.channels.length === paging.layout.channels &&
    pcm.channels.every((plane) => plane.length === paging.layout.frames)
  )
}

function paged(file: MediaFile & { paging: PcmPaging }): MediaFile {
  const { id, layout, peaks, previewStride } = file.paging
  const stream: StreamSource = {
    id,
    blob: file.blob,
    layout,
    channels: layout.channels,
    frames: layout.frames,
    blockSize: BLOCK_FRAMES,
    previewStride,
  }
  return { ...file, pcm: { rate: layout.rate, channels: peaks, stream } }
}

/** No I/O or sample copy on the UI thread. The current original may have been
 * replaced by an equivalent verified storage snapshot since initial decode. */
export function demote(file: MediaFile): MediaFile {
  return eligible(file) ? paged(file) : file
}

/** For a short sample or impulse that now needs random in-memory access.
 * Long sources and compressed spools stay on their original streaming path. */
export async function restoreResident(file: MediaFile, job: Job = {}): Promise<MediaFile> {
  job.signal?.throwIfAborted()
  const { paging, pcm } = file
  if (!paging || !pcm.stream) return file
  if (!usable(file, paging) || pcm.stream.id !== paging.id || pcm.stream.backing)
    throw new Error('The original PCM source changed. Reopen the project to reconnect it.')

  const result = await decodePcm(file.blob, job, paging.layout)
  job.signal?.throwIfAborted()
  return { ...file, pcm: result.pcm }
}

/** Input order is oldest first. Prefer demoting history before current clips.
 * The caller swaps the returned files into the library and source map together.
 * Arrays referenced by multiple channels, files or previews count only once. */
export function planResidency(files: Iterable<MediaFile>, options: ResidencyOptions = {}): ResidencyPlan {
  const budget = options.budgetBytes ?? RESIDENCY_BUDGET
  if (!Number.isSafeInteger(budget) || budget < 0) throw new RangeError('Invalid PCM memory budget.')
  const unique = new Map<string, MediaFile>()
  for (const file of files) unique.set(file.asset.id, file)
  const counts = new Map<ArrayBufferLike, number>()
  const candidates: (MediaFile & { paging: PcmPaging })[][] = [[], []]
  let beforeBytes = 0
  function count(plane: Float32Array, releasable: boolean) {
    const key = plane.buffer
    const previous = counts.get(key)
    if (previous === undefined) beforeBytes += key.byteLength
    counts.set(key, releasable ? (previous ?? 0) + 1 : Infinity)
  }
  for (const [id, file] of unique) {
    const canPage = !options.pinned?.has(id) && eligible(file)
    if (canPage) candidates[options.preferred?.has(id) ? 1 : 0].push(file)
    for (const plane of file.pcm.channels) count(plane, canPage)
    if (file.paging) for (const plane of file.paging.peaks) count(plane, false)
  }
  const changes: MediaFile[] = []
  let afterBytes = beforeBytes
  for (const group of candidates) {
    for (const file of group) {
      if (afterBytes <= budget) break
      // All backing buffers could be shared with pinned sources.
      if (!file.pcm.channels.some((plane) => counts.get(plane.buffer) !== Infinity)) continue
      for (const plane of file.pcm.channels) {
        const key = plane.buffer
        const left = counts.get(key)! - 1
        counts.set(key, left)
        if (!left) afterBytes -= key.byteLength
      }
      changes.push(paged(file))
    }
  }
  return { changes, beforeBytes, afterBytes, overBytes: Math.max(0, afterBytes - budget) }
}

/** Include instruments and impulses needed after unfreezing, enabling a
 * bypassed effect or switching back to another revision. */
export function pinnedAssets(songs: Iterable<Song>): Set<string> {
  const pinned = new Set<string>()
  const seen = new Set<Instrument>()
  const visited = new Set<Track>()
  function instrument(value: Instrument) {
    if (seen.has(value)) return
    seen.add(value)
    if (value.assetId) pinned.add(value.assetId)
    for (const zone of value.zones ?? []) pinned.add(zone.assetId)
    for (const layer of value.layers ?? []) instrument(layer)
  }
  function strip(value: Pick<Track, 'instrument' | 'effects'>) {
    if (value.instrument) instrument(value.instrument)
    for (const effect of value.effects) if (effect.assetId) pinned.add(effect.assetId)
  }
  for (const song of songs) {
    for (const track of [...song.tracks, song.master]) {
      if (visited.has(track)) continue
      visited.add(track)
      strip(track)
      if (track.frozen) strip(track.frozen)
    }
  }
  return pinned
}

export function preferredAssets(song: Song): Set<string> {
  const preferred = new Set<string>()
  function clips(values: Clip[]) {
    for (const clip of values) {
      if (clip.kind !== 'audio') continue
      preferred.add(clip.assetId)
      if (clip.stretchSource) preferred.add(clip.stretchSource.assetId)
    }
  }
  for (const track of song.tracks) clips(track.clips)
  for (const ref of song.references ?? []) preferred.add(ref.assetId)
  for (const set of song.liveSets ?? [])
    for (const scene of set.scenes) for (const cell of scene.cells) clips(cell.clips)
  return preferred
}
