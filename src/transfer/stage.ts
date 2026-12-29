import { decodeAsset, part } from '../session'
import { StagedAudio } from '../pcm-budget'
import type { Job, MediaFile } from '../model'
import type { Studio } from '../studio'
import type { ProjectFiles } from '../storage'
import type { ImportPlan } from './plan'

export type Incoming = ProjectFiles & { prepared?: Map<string, MediaFile>; notices?: string[] }

/** Registration follows all verification, cancellation and revision checks.
 * Reuse the receiving session's media by digest. Nothing gets re-encoded. */
export async function applyTransfer(u: Studio, origin: Incoming, plan: ImportPlan, job: Job) {
  const before = u.project
  const stage = new StagedAudio(before, plan.song)
  for (const a of plan.reused)
    if (!u.blobs.has(a.id) || !u.sources[a.id])
      throw Error('Relink “' + a.name + '” in this project before importing.')
  for (const [i, asset] of plan.media.entries()) {
    job.signal?.throwIfAborted()
    const blob = origin.blobs.get(asset.id)
    if (!blob)
      throw Error('Missing original “' + asset.name + '”. Save a self-contained source project first.')
    stage.push(
      origin.prepared?.get(asset.id) ?? (await decodeAsset(asset, blob, part(job, i, plan.media.length))),
    )
  }
  const files = stage.finish()
  job.signal?.throwIfAborted()
  if (
    u.project !== before ||
    u.timingLocked ||
    u.audition ||
    u.stretches.busy ||
    u.editing ||
    u.writer.active ||
    u.job ||
    u.files.readOnly
  )
    throw Error('The destination changed while importing. Check the active project and try again.')
  u.edit(
    'Import tracks',
    (s) => {
      s.tracks = plan.song.tracks
      if (plan.song.vcas) s.vcas = plan.song.vcas
      if (plan.song.grooves) s.grooves = plan.song.grooves
      if (plan.song.chords) s.chords = plan.song.chords
    },
    files,
  )
  if (u.project.head === before.head) throw Error('The import could not be applied. No tracks were replaced.')
  const focus = u.song.tracks.find((t) => t.id === plan.focus)
  if (focus) u.select(focus.id, focus.clips.find((c) => !c.muted)?.id)
  u.open()
  u.alert(
    plan.channels.length +
      (plan.channels.length === 1 ? ' track imported' : ' tracks imported') +
      ' · Undo to restore the earlier mix',
  )
}
