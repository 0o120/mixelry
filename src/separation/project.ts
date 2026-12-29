import { baseName, cleanName, findClip, id, newTrack, songTemplate } from '../domain'
import { folders } from '../folders'
import { decode } from '../media'
import { planResidency } from '../media/residency'
import type { AudioClip, Job, MediaFile, Project, Song, Sources } from '../model'
import type { Studio } from '../studio'
import { separateSource, type Report } from './index'
import { pairRoles, rolesFor, type SetName, type ModelInput, type Role } from './model'

export const titles = {
  vocals: 'Vocals',
  accompaniment: 'Accompaniment',
  drums: 'Drums',
  bass: 'Bass',
  other: 'Other instruments',
} as const

export type SourceInput = {
  project: Project
  song: Song
  clip: AudioClip
  original: MediaFile
}
export type SourcePreview = {
  input: SourceInput
  report: Report
  set: SetName
  files: { vocals: MediaFile } & Partial<Record<Role, MediaFile>>
}
export function fileFor(preview: SourcePreview, role: Role) {
  const file = preview.files[role]
  if (!file) throw Error('The selected part is unavailable. Run separation again.')
  return file
}
export type InsertOptions = { roles: readonly Role[]; folder: string; replace: boolean }

export function defaultFolder(song: Song, name: string) {
  const base = cleanName(name).slice(0, 60) + ' · Sources'
  const existing = new Set(folders(song))
  let folder = base
  for (let n = 2; existing.has(folder); n++) folder = base + ' ' + n
  return folder
}
export function folderError(song: Song, value: string) {
  const name = value.trim()
  if (!name || name.length > 80 || /[/\\]/.test(name))
    return 'Enter a group name of up to 80 characters without slashes.'
  if (folders(song).includes(name)) return 'That group already exists. Choose another name.'
  return ''
}

/** Replacing just one clip must never hide an active take or break a linked picture. */
export function canReplace(song: Song, clipId: string) {
  const source = findClip(song, clipId)
  if (!source || source.clip.kind !== 'audio') return false
  const { clip, track } = source
  return !(
    clip.take ||
    clip.picture ||
    clip.muted ||
    track.muted ||
    track.frozen ||
    track.locked ||
    song.tracks.some((t) => t.solo)
  )
}

/** Keep clip timing and envelopes, but never duplicate a take, edit link,
 * rendered stretch provenance or visual. Copy nested fields even inside Immer. */
function isolatedClip(original: AudioClip, assetId: string, name: string): AudioClip {
  const clip: AudioClip = { ...original, id: id(), name, muted: false, assetId }
  delete clip.group
  delete clip.stretchSource
  delete clip.take
  delete clip.picture
  delete clip.color
  if (original.hits) clip.hits = original.hits.slice()
  if (original.fadeRange) clip.fadeRange = { ...original.fadeRange }
  if (original.warp) clip.warp = original.warp.map((p) => ({ ...p }))
  if (original.automation)
    clip.automation = original.automation.map((lane) => ({
      ...lane,
      points: lane.points.map((p) => ({ ...p })),
      ...(lane.lfo && { lfo: { ...lane.lfo } }),
      ...(lane.mod && { mod: { ...lane.mod } }),
    }))
  return clip
}

export function addSources(song: Song, clipId: string, files: MediaFile[], options?: InsertOptions) {
  const source = findClip(song, clipId)
  const selected = options?.roles ?? pairRoles
  if (
    source?.clip.kind !== 'audio' ||
    !selected.length ||
    selected.length !== files.length ||
    new Set(selected).size !== selected.length ||
    selected.some((role) => !Object.hasOwn(titles, role)) ||
    (selected.includes('accompaniment') && selected.some((r) => r !== 'vocals' && r !== 'accompaniment'))
  )
    throw Error('Choose at least one available source to insert.')
  if (options) {
    const problem = folderError(song, options.folder)
    if (problem) throw Error(problem)
    if (options.replace && !canReplace(song, clipId))
      throw Error('Keep the original and insert muted tracks for this clip.')
  }
  const original = source.clip
  const index = song.tracks.findIndex((track) => track.id === source.track.id)
  const layers = files.map((file, i) => {
    const name = titles[selected[i]] + ' · ' + original.name.slice(0, 120)
    const track = newTrack('audio', name, index + i + 1)
    track.clips.push(isolatedClip(original, file.asset.id, name))
    track.muted = !options?.replace
    track.output = source.track.output
    if (options) track.folder = options.folder.trim()
    return track
  })
  if (options?.replace) original.muted = true
  song.tracks.splice(index + 1, 0, ...layers)
  return { track: layers[0].id, clip: layers[0].clips[0].id }
}

function levels(report: Report) {
  if (
    ![report.voiceRms, report.accompanimentRms, report.monitorPeak].every((x) => Number.isFinite(x) && x >= 0)
  )
    throw Error('The estimates contain invalid levels. No tracks were added.')
  if (report.voiceRms === 0 && report.accompanimentRms === 0)
    throw Error('The selected file is silent. No tracks were added.')
  if (!Number.isFinite(report.reconstructionPeak) || report.reconstructionPeak > 1e-4)
    throw Error('The estimated sources did not recombine accurately. No tracks were added.')
}

export function sourceInput(u: Studio): SourceInput {
  u.commitPreview()
  const clip = u.clip
  if (u.selected.length !== 1 || clip?.kind !== 'audio') throw Error('Select one audio clip first.')
  const original = u.library.get(clip.assetId)
  if (!original) throw Error('Relink the selected original in Projects first.')
  return { project: u.project, song: u.song, clip, original }
}

export function stillCurrent(u: Studio, input: SourceInput) {
  return (
    u.project === input.project &&
    u.song === input.song &&
    u.selected.length === 1 &&
    u.clip === input.clip &&
    !!u.sources[input.clip.assetId] &&
    !u.stretches.busy
  )
}

export async function prepareSources(
  input: SourceInput,
  models: ModelInput[],
  gpu: boolean,
  job: Job,
  set: SetName = 'pair',
): Promise<SourcePreview> {
  const { original } = input
  const result = await separateSource(
    original.pcm,
    models,
    { gpu, set },
    {
      signal: job.signal,
      progress: (f) => job.progress?.(f * 0.82),
    },
  )
  const { report } = result
  levels(report)
  const roles = rolesFor(set)
  const files: Partial<Record<Role, MediaFile>> = {}
  const blobs: Partial<Record<Role, Blob>> = result
  for (const [i, role] of roles.entries()) {
    job.signal?.throwIfAborted()
    const name = cleanName(baseName(original.asset.name)) + ' - ' + titles[role] + '.wav'
    const blob = blobs[role]
    if (!blob) throw Error('The estimator did not return all requested sources.')
    const file = await decode(blob, name, {
      signal: job.signal,
      progress: (f) => job.progress?.(0.82 + (0.18 * (i + f)) / roles.length),
    })
    const { asset } = file
    if (
      asset.frames !== original.asset.frames ||
      asset.rate !== original.asset.rate ||
      asset.channels !== original.asset.channels
    )
      throw Error('The output timing or channel layout changed. No tracks were added.')
    asset.metadata = {
      ...asset.metadata,
      estimatedSource: titles[role],
      sourceModel: report.model,
      sourceDigest: original.asset.id,
      execution: report.provider,
      recombinationPeak: String(report.reconstructionPeak),
    }
    files[role] = file
    // Keep long estimates as original-backed pages while the dialog is open.
    const { changes } = planResidency(Object.values(files), { budgetBytes: 64 * 1024 ** 2 })
    for (const replacement of changes)
      for (const key of roles) if (files[key]?.asset.id === replacement.asset.id) files[key] = replacement
  }
  job.signal?.throwIfAborted()
  if (!files.vocals) throw Error('The vocal estimate is unavailable.')
  return { input, report, set, files: { ...files, vocals: files.vocals } }
}

/** The model defines accompaniment as the native original minus its vocal.
 * Use identical, linear clip edits on two dry renderers. Switching between
 * A, B and A−B then changes only the existing deck's monitor coefficients. */
export function previewPair(preview: SourcePreview, sources: Sources) {
  const {
    input: { clip, song },
    report,
  } = preview
  const additional: Sources = Object.create(null)
  let boost = Math.max(0, clip.gainDb)
  for (const lane of clip.automation ?? []) {
    if (lane.disabled || lane.param !== 'gainDb') continue
    let peak = clip.gainDb
    for (const p of lane.points) peak = Math.max(peak, p.value)
    boost = Math.max(boost, peak + Math.abs(lane.lfo?.depth ?? 0))
  }
  const trim = -6 - Math.ceil(boost + 20 * Math.log10(Math.max(1, report.monitorPeak)))
  if (trim <= -120)
    throw Error('The input peak is too high for a safe preview. Lower its level before separating.')
  function dry(assetId: string) {
    const session = songTemplate('Source preview')
    session.tempo = song.tempo
    session.meters = song.meters
    session.master.gainDb = trim
    const track = newTrack('audio', 'Preview')
    track.clips.push(isolatedClip(clip, assetId, clip.name))
    session.tracks.push(track)
    return session
  }
  const alternatives = new Map<Role, Song>()
  for (const role of rolesFor(preview.set)) {
    if (role === 'accompaniment') continue
    const file = fileFor(preview, role)
    if (!Object.hasOwn(sources, file.asset.id)) additional[file.asset.id] = file.pcm
    alternatives.set(role, dry(file.asset.id))
  }
  return {
    a: dry(clip.assetId),
    b: alternatives.get('vocals')!,
    alternatives,
    additional,
    trim,
    start: clip.start,
    end: clip.start + clip.length,
  }
}

export function insertSources(u: Studio, preview: SourcePreview, options?: InsertOptions) {
  const { input, report } = preview
  u.endAudition('separation')
  if (!stillCurrent(u, input)) throw Error('The selection or session changed. Run separation again.')
  if (u.capture.busy || u.midi.recording || u.live.recording || u.live.capturing)
    throw Error('Finish recording before inserting separated audio.')
  if (!u.writable()) return false
  const selected = options?.roles ?? pairRoles
  const files = selected.map((role) => fileFor(preview, role))
  const additions = new Map(
    files.filter((file) => !input.project.assets[file.asset.id]).map((file) => [file.asset.id, file]),
  )
  let inserted: ReturnType<typeof addSources> | undefined
  u.edit(
    'Separate source',
    (song) => {
      inserted = addSources(song, input.clip.id, files, options)
    },
    [...additions.values()],
  )
  if (!inserted || u.project === input.project) return false
  u.select(inserted.track, inserted.clip)
  const runtime = report.provider === 'webgpu' ? 'WebGPU' : 'CPU'
  const suffix = report.fallback ? ' · ' + report.fallback : ''
  const label = options
    ? selected.map((role) => titles[role]).join(' + ') +
      (options.replace ? ' · original clip muted' : ' · added muted')
    : 'Added two muted estimates'
  u.alert(label + ' · ' + (report.elapsedMs / 1000).toFixed(1) + ' s on ' + runtime + suffix)
  return true
}

export async function estimate(u: Studio, models: ModelInput[], gpu: boolean, success: () => void) {
  if (!u.writable()) return
  const input = sourceInput(u)
  u.open()
  await u.work('Estimating vocals and accompaniment', async (job) => {
    const preview = await prepareSources(input, models, gpu, job)
    job.signal?.throwIfAborted()
    if (insertSources(u, preview)) success()
  })
}
