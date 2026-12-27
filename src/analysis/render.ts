import type { Studio } from '../studio'
import { cleanName, findClip, newTrack } from '../domain'
import { decode } from '../media'
import { part } from '../session'
import { type AudioClip, type Job, type PCM, type Range } from '../model'
import { analyze } from './jobs'
import { comparePair, previewSlice, recipe, type Edit } from './spectral/recipe'
import type { Printed } from './spectral/engine'
import { sourceTags, checkPrintedTags } from './spectral/metadata'
import type { Reply, Request } from './spectral/print-worker'
import type { Repair } from './spectrum'

function sourceForWorker(pcm: PCM): PCM {
  return pcm.stream ? { rate: pcm.rate, channels: [], stream: pcm.stream } : pcm
}

function renderSource(pcm: PCM, settings: Repair, job: Job, tags: Record<string, string>) {
  return new Promise<Printed>((resolve, reject) => {
    job.signal?.throwIfAborted()
    const worker = new Worker(new URL('./spectral/print-worker.ts', import.meta.url), {
      type: 'module',
      name: 'mixelry spectral print',
    })
    const close = () => {
      worker.terminate()
      job.signal?.removeEventListener('abort', cancel)
    }
    const cancel = () => {
      close()
      reject(job.signal?.reason ?? new DOMException('Repair canceled', 'AbortError'))
    }
    job.signal?.addEventListener('abort', cancel, { once: true })
    worker.onmessage = ({ data }: MessageEvent<Reply>) => {
      if ('progress' in data) {
        job.progress?.(data.progress)
        return
      }
      close()
      if ('value' in data) resolve(data.value)
      else reject(new Error(data.error))
    }
    worker.onerror = (event) => {
      event.preventDefault()
      close()
      reject(new Error(event.message || 'Spectral worker failed.'))
    }
    worker.onmessageerror = () => {
      close()
      reject(new Error('The browser could not transfer the repaired file.'))
    }
    try {
      worker.postMessage({ version: 1, pcm: sourceForWorker(pcm), settings, tags } satisfies Request)
    } catch (error) {
      close()
      reject(error)
    }
  })
}

export function region(u: Studio, c: AudioClip) {
  const pcm = u.sources[c.assetId]
  if (!pcm) throw Error('Relink this source in Projects before analyzing.')
  return { clip: c, pcm }
}

export async function prepareRepair(
  u: Studio,
  clip: AudioClip,
  range: Range,
  edit: Edit,
  seconds: number,
  job: Job,
) {
  const { pcm } = region(u, clip)
  const asset = u.project.assets[clip.assetId]
  const plan = recipe(clip, asset, range, edit)
  const preview = previewSlice(clip, asset, plan, u.cursor(), seconds)
  const adjusted = await analyze('repair', { pcm: sourceForWorker(pcm), settings: preview.settings }, job)
  job.signal?.throwIfAborted()
  return comparePair(clip, preview, adjusted)
}

export function repairAudio(u: Studio, c: AudioClip, range: Range, request: Edit) {
  u.endAudition('spectral')
  if (!u.writable()) return
  const name = request.removed ? 'Removed signal' : 'Repaired'
  return u.work(name, async (job) => {
    const current = findClip(u.song, c.id)
    if (!current || current.track.locked) throw new Error('Unlock the source track before repairing it.')
    const before = u.project
    const asset = u.project.assets[c.assetId],
      { pcm } = region(u, c)
    const plan = recipe(c, asset, range, request)
    const { blob, stats, receipt } = await renderSource(
      pcm,
      plan.settings,
      part(job, 0, 2),
      sourceTags(asset),
    )
    job.signal?.throwIfAborted()
    if (!stats.changed || stats.removedRms < 1e-12) {
      u.alert(
        request.mode === 'click'
          ? 'No isolated clicks found. Try a higher sensitivity or another range.'
          : 'No measurable signal in the selected band. The source is unchanged.',
      )
      return
    }
    const file = await decode(blob, cleanName(c.name) + ' ' + name + '.wav', part(job, 1, 2))
    job.signal?.throwIfAborted()
    if (u.project !== before) throw new Error('The project changed. Retry the repair on the current clip.')
    if (
      file.asset.frames !== stats.frames ||
      file.asset.rate !== asset.rate ||
      file.asset.channels !== asset.channels
    )
      throw new Error('The repaired file changed timing or channel count.')
    checkPrintedTags(file.asset, receipt)
    file.asset.metadata = {
      ...file.asset.metadata,
      originalDigest: asset.id,
      operation: request.mode,
      portion: request.removed ? 'removed' : 'repaired',
      repairedClicks: String(stats.clicks),
      strength: String(request.strength),
      profileWindows: String(stats.profileWindows),
    }
    u.edit(
      name,
      (s) => {
        const item = findClip(s, c.id)
        if (!item || item.track.locked) throw Error('Unlock the source before editing.')
        if (request.removed) {
          const t = newTrack('audio', name, s.tracks.length)
          const fresh = {
            ...c,
            id: crypto.randomUUID(),
            assetId: file.asset.id,
            offset: plan.offset,
            muted: false,
            name,
          }
          delete fresh.group
          delete fresh.take
          delete fresh.hits
          delete fresh.stretchSource
          t.muted = true
          t.clips.push(fresh)
          s.tracks.push(t)
        } else if (item.clip.kind === 'audio') {
          const a = item.clip
          a.assetId = file.asset.id
          delete a.stretchSource
          a.offset = plan.offset
          delete a.group
          delete a.hits
          a.name = c.name + ' · repaired'
        }
      },
      u.project.assets[file.asset.id] ? [] : [file],
    )
    if (before === u.project) return
    const detail = request.mode === 'click' ? ' · ' + stats.clicks + ' repaired channel events' : ''
    if (stats.outputPeak > 1)
      receipt.warnings.push(
        'Peak exceeds 0 dBFS. Float headroom was preserved. Lower the gain before integer delivery.',
      )
    if (receipt.warnings.length) u.warn(name + ' created. ' + receipt.warnings.join(' '))
    else if (request.removed) u.alert('Removed signal printed to a muted track.' + detail)
    else u.alert('Original retained. Undo to restore the prior clip.' + detail)
  })
}
