import type { Asset, Blobs, Job, MediaFile, Project, Song, Sources } from '../model'
import { hashBlob } from '../storage/hash'
import { checkRevision } from '../storage/validate'
import { dependencies, type PatchFile } from './file'
import { instantiate } from './graph'
import { patchCheck as check } from './state'
import { validatePatch } from './validate'

type Destination = {
  song: Song
  assets: Project['assets']
  blobs: Blobs
  sources: Sources
  start: number
}
type Decode = (asset: Asset, file: Blob, job: Job) => Promise<MediaFile>

/** Build a complete validated graph and resident source set before
 * mutating the receiving project. Cancellation leaves every ID untouched. */
export async function stagePatch(file: PatchFile, d: Destination, decode: Decode, job: Job = {}) {
  job.signal?.throwIfAborted()
  validatePatch(file.patch)
  const { missing, required, reused } = dependencies(file, d.assets, d.blobs)
  check(
    !missing.length,
    'Locate ' +
      missing.length +
      ' missing sample ' +
      (missing.length === 1 ? 'file' : 'files') +
      ' before loading the patch.',
  )
  const staged = instantiate(file.patch, d.song, d.start)
  const assets = { ...file.patch.assets, ...d.assets }
  checkRevision(
    { id: 'stage', time: 0, parent: null, branch: 'Import', label: 'Load patch', song: staged.plan },
    assets,
  )
  const inputs = [...required, ...reused]
  const files: MediaFile[] = []
  for (const [i, entry] of inputs.entries()) {
    job.signal?.throwIfAborted()
    const asset = d.assets[entry.id] ?? entry
    const blob = d.blobs.get(asset.id) ?? file.blobs.get(asset.id)
    check(blob, 'Missing original for ' + asset.name + '.')
    const part = (a: number, b: number): Job => ({
      signal: job.signal,
      progress: (n) => job.progress?.((i + a + n * b) / inputs.length),
    })
    const ready = d.sources[asset.id]
    check(
      (await hashBlob(blob, part(0, ready && !ready.stream ? 1 : 0.35))) === asset.id,
      'Original bytes differ for ' + asset.name + '. Relink the original sample.',
    )
    const f = !ready || ready.stream ? await decode(asset, blob, part(0.35, 0.65)) : undefined
    const pcm = f?.pcm ?? ready
    check(
      pcm &&
        !pcm.stream &&
        pcm.rate === asset.rate &&
        pcm.channels.length === asset.channels &&
        pcm.channels.every((ch) => ch.length === asset.frames),
      'The sample “' + asset.name + '” is incomplete or too long for in-memory playback.',
    )
    if (f) files.push(f)
  }
  job.signal?.throwIfAborted()
  job.progress?.(1)
  return { ...staged, files }
}
