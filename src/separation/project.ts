import { baseName, cleanName, findClip, id, newTrack } from '../domain'
import { decode } from '../media'
import type { AudioClip, MediaFile, Project, Song } from '../model'
import type { Studio } from '../studio'
import { separateSource, type Report } from './index'
import type { ModelInput } from './model'

function title(role: number) {
  return role === 0 ? 'Vocals' : 'Accompaniment'
}

/** Link native-rate estimates using the selected clip's exact edit transform.
 * Never duplicate a video visual, selection link or take-lane identity. */
export function addSources(song: Song, clipId: string, files: MediaFile[]) {
  const source = findClip(song, clipId)
  if (source?.clip.kind !== 'audio' || files.length !== 2)
    throw new Error('Choose one audio clip to separate.')
  const original = source.clip
  const index = song.tracks.findIndex((track) => track.id === source.track.id)
  const layers = files.map((file, i) => {
    const name = title(i) + ' · ' + original.name.slice(0, 120)
    const track = newTrack('audio', name, index + i + 1)
    const clip: AudioClip = { ...original, id: id(), name, muted: false, assetId: file.asset.id }
    delete clip.group
    delete clip.stretchSource
    delete clip.take
    delete clip.picture
    delete clip.color
    // The edit API finalizes nested arrays through Immer. Copy shared edit
    // points explicitly so the two estimates stay independently editable.
    if (original.warp) clip.warp = original.warp.map((point) => ({ ...point }))
    if (original.automation)
      clip.automation = original.automation.map((lane) => ({
        ...lane,
        points: lane.points.map((point) => ({ ...point })),
        lfo: lane.lfo ? { ...lane.lfo } : undefined,
      }))
    track.muted = true
    track.clips.push(clip)
    track.output = source.track.output
    return track
  })
  song.tracks.splice(index + 1, 0, ...layers)
  return { track: layers[0].id, clip: layers[0].clips[0].id }
}

function levels(report: Report) {
  if (report.voiceRms === 0 && report.accompanimentRms === 0)
    throw new Error('The selected file is silent. No tracks were added.')
  if (!Number.isFinite(report.reconstructionPeak) || report.reconstructionPeak > 1e-4) {
    throw new Error('The estimated sources did not recombine accurately. No tracks were added.')
  }
}

export async function estimate(u: Studio, models: ModelInput[], gpu: boolean, success: () => void) {
  if (!u.writable()) return
  u.commitPreview()
  const clip = u.clip
  if (clip?.kind !== 'audio') throw new Error('Select an audio clip first.')
  const original = u.library.get(clip.assetId)
  if (!original) throw new Error('Relink the selected original in Projects first.')
  const before: Project = u.project
  u.open()
  await u.work('Estimating vocals and accompaniment', async (job) => {
    const { report, vocals, accompaniment } = await separateSource(
      original.pcm,
      models,
      { gpu },
      {
        signal: job.signal,
        progress: (f) => job.progress?.(f * 0.82),
      },
    )
    levels(report)
    const files: MediaFile[] = []
    for (const [i, blob] of [vocals, accompaniment].entries()) {
      const name = cleanName(baseName(original.asset.name)) + ' - ' + title(i) + '.wav'
      const file = await decode(blob, name, {
        signal: job.signal,
        progress: (f) => job.progress?.(0.82 + 0.09 * (i + f)),
      })
      const asset = file.asset
      if (
        asset.frames !== original.asset.frames ||
        asset.rate !== original.asset.rate ||
        asset.channels !== original.asset.channels
      ) {
        throw new Error('The output timing or channel layout changed. No tracks were added.')
      }
      asset.metadata = {
        ...asset.metadata,
        estimatedSource: title(i),
        sourceModel: report.model,
        sourceDigest: original.asset.id,
        execution: report.provider,
        recombinationPeak: String(report.reconstructionPeak),
      }
      files.push(file)
    }
    job.signal?.throwIfAborted()
    if (u.project !== before) throw new Error('The session changed. Retry separation on the current project.')
    const additions = new Map(
      files.filter((file) => !before.assets[file.asset.id]).map((file) => [file.asset.id, file]),
    )
    let selected: ReturnType<typeof addSources> | undefined
    u.edit(
      'Separate source',
      (song) => {
        selected = addSources(song, clip.id, files)
      },
      [...additions.values()],
    )
    if (!selected || u.project === before) return
    u.select(selected.track, selected.clip)
    success()
    const runtime = report.provider === 'webgpu' ? 'WebGPU' : 'CPU'
    const suffix = report.fallback ? ' · ' + report.fallback : ''
    u.alert(
      'Added two muted estimates · ' + (report.elapsedMs / 1000).toFixed(1) + ' s on ' + runtime + suffix,
    )
  })
}
