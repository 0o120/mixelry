import { audioClip, baseName, id, newTrack } from '../../domain'
import { RATE, type Job, type MediaFile } from '../../model'
import type { Studio } from '../../studio'
import { decode } from '../index'
import { portion } from '../types'
import { pictureCandidate } from './signature'
import { defaultPicture } from './types'

export const lastPicture = new WeakMap<Studio, string>()

export function placePictures(u: Studio, inputs: MediaFile[], start: number) {
  start = Math.max(0, Math.round(start))
  let first: string | undefined
  let audio: { track: string; clip: string } | undefined
  u.edit(
    'Import picture and sound',
    (song) => {
      let layer = 0
      for (const { asset } of inputs) {
        const meta = asset.metadata
        const picture = meta?.pictureKind
        if (!song.pictureRate && picture === 'video') song.pictureRate = Number(meta?.fps) || 30
        if (asset.channels > 0) {
          const track = newTrack('audio', baseName(asset.name), song.tracks.length)
          const clip = audioClip(asset, start)
          if (picture === 'video' && meta) {
            const audioAt = Math.max(0, Number(meta.firstTimestamp) || 0)
            const visualAt = Math.max(0, Number(meta.videoStart) || 0)
            const difference = Math.round((visualAt - audioAt) * RATE)
            if (difference < 0) clip.start -= difference
            const visualLength = Number(meta.pictureDuration)
            const durationOffset =
              Number.isSafeInteger(visualLength) && visualLength > 0 ? visualLength - clip.length : 0
            clip.picture = {
              ...defaultPicture,
              layer: layer++,
              sync: difference,
              ...(durationOffset ? { durationOffset } : {}),
            }
            first ??= clip.id
          }
          audio ??= { track: track.id, clip: clip.id }
          track.clips.push(clip)
          song.tracks.push(track)
        } else if (picture === 'video' || picture === 'still') {
          const item = {
            ...defaultPicture,
            id: id(),
            name: baseName(asset.name),
            kind: picture as 'video' | 'still',
            start,
            length: asset.frames,
            offset: 0,
            assetId: asset.id,
            layer: layer++,
          }
          first ??= item.id
          ;(song.picture ??= []).push(item)
        }
      }
    },
    inputs,
  )
  if (first) lastPicture.set(u, first)
  u.panel = undefined
  u.dock = 'video'
  if (audio) u.select(audio.track, audio.clip)
  u.notify()
}

/** Returns false for ordinary audio imports, leaving the host's audio routing
 * intact. Container audio such as M4A is identified after demuxing. */
export async function importPicture(u: Studio, files: File[], start: number, job: Job, trackId?: string) {
  let candidate = false
  for (const file of files) {
    job.signal?.throwIfAborted()
    if (pictureCandidate(new Uint8Array(await file.slice(0, 12).arrayBuffer()))) {
      candidate = true
      break
    }
  }
  if (!candidate) return false
  const inputs: MediaFile[] = []
  for (const file of files) {
    const index = inputs.length
    inputs.push(await decode(file, file.name, portion(job, index / files.length, (index + 1) / files.length)))
  }
  job.signal?.throwIfAborted()
  if (inputs.some((file) => file.asset.metadata?.pictureKind)) placePictures(u, inputs, start)
  else {
    u.panel = undefined
    u.addAudio(
      inputs.map((file) => file.asset),
      inputs,
      start,
      trackId,
    )
  }
  return true
}
