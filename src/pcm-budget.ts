import type { MediaFile, Project, Song } from './model'
import {
  pinnedAssets,
  planResidency,
  preferredAssets,
  RESIDENCY_BUDGET,
  type ResidencyOptions,
} from './media/residency'

/** All snapshots may participate in undo or A/B. Give sample-accurate
 * random access priority over timeline history that can be paged. */
function policy(project: Project, next: Song, keep?: string): ResidencyOptions {
  const songs = project.revisions.map((r) => r.song)
  if (!songs.includes(next)) songs.push(next)
  const pinned = pinnedAssets(songs)
  if (keep) pinned.add(keep)
  return { preferred: preferredAssets(next), pinned }
}
export function decodedBytes(file: MediaFile) {
  let n = 0
  for (const plane of file.pcm.channels) n += plane.byteLength
  if (!file.pcm.stream && file.paging) for (const plane of file.paging.peaks) n += plane.byteLength
  return n
}

/** Track new memory between exact checks, so a batch of tiny files only
 * needs a full pass after another 32 MiB. Flush once before publication. */
export class StagedAudio {
  readonly files: MediaFile[] = []
  private policy?: ResidencyOptions
  private threshold = RESIDENCY_BUDGET
  private total = 0
  private latest = 0
  constructor(
    private project: Project,
    private song: Song,
  ) {}
  push(file: MediaFile) {
    this.files.push(file)
    this.total += decodedBytes(file)
    if (this.total > this.threshold) this.compact()
  }
  private compact() {
    this.policy ??= policy(this.project, this.song)
    const plan = planResidency(this.files, this.policy)
    if (plan.changes.length) {
      const swapped = new Map(plan.changes.map((f) => [f.asset.id, f]))
      for (let i = 0; i < this.files.length; i++) {
        const f = this.files[i],
          item = swapped.get(f.asset.id)
        if (item) this.files[i] = { ...item, asset: f.asset }
      }
    }
    this.total = this.latest = plan.afterBytes
    this.threshold = Math.max(RESIDENCY_BUDGET, this.total + 32 * 1024 ** 2)
  }
  finish() {
    if (this.total > RESIDENCY_BUDGET && this.total > this.latest) this.compact()
    return this.files
  }
}
export function pcmBudget(files: Map<string, MediaFile>, project: Project, next: Song, keep?: string) {
  let total = 0
  for (const file of files.values()) total += decodedBytes(file)
  const plan = planResidency(
    files.values(),
    total > RESIDENCY_BUDGET ? policy(project, next, keep) : undefined,
  )
  for (const file of plan.changes) files.set(file.asset.id, file)
  return plan
}
