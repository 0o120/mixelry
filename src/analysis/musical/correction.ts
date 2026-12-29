import type { Studio } from '../../studio'
import { clamp, cleanName, findClip, id, sliceClip } from '../../domain'
import { RATE, type AudioClip, type Job, type Range } from '../../model'
import { part } from '../../session'
import { recording } from '../../media'
import type { Contour } from '../music'
import { auditionPlans } from '../sync/audition'
import { rebase } from './tuning'
import { motion, storeEdit, timingHits } from './note-edit'
import { validateVocalEdit, type VocalPlan } from './vocal-state'
import type { Corrected, Request, Correction, TuningSettings } from './tuning'

function process(data: Request, job: Job) {
  return new Promise<Corrected>((resolve, reject) => {
    job.signal?.throwIfAborted()
    const worker = new Worker(new URL('./correction.worker.ts', import.meta.url), {
      type: 'module',
      name: 'mixelry note correction',
    })
    function close() {
      worker.terminate()
      job.signal?.removeEventListener('abort', cancel)
    }
    function cancel() {
      close()
      reject(job.signal?.reason ?? new DOMException('Cancelled', 'AbortError'))
    }
    job.signal?.addEventListener('abort', cancel, { once: true })
    worker.onmessage = (event) => {
      if ('fraction' in event.data) {
        job.progress?.(event.data.fraction)
        return
      }
      close()
      if ('error' in event.data) reject(new Error(event.data.error))
      else resolve(event.data.result)
    }
    worker.onerror = (e) => {
      e.preventDefault()
      close()
      reject(new Error(e.message || 'Could not tune the selected notes.'))
    }
    worker.onmessageerror = () => {
      close()
      reject(new Error('Could not receive the corrected audio.'))
    }
    try {
      worker.postMessage(data)
    } catch (error) {
      close()
      reject(error)
    }
  })
}

function split(u: Studio, clip: AudioClip, range: Range, fresh: boolean) {
  const part = sliceClip(
    clip,
    {
      start: clip.start + range.start,
      end: clip.start + range.end,
    },
    u.map,
    u.project.assets,
    fresh,
  )
  if (part.kind !== 'audio') throw new Error('Choose an audio clip.')
  delete part.group
  return part
}

/** Audition the first changed note near the playhead without collecting media,
 * changing the project or replacing playback outside the existing transport. */
export async function previewCorrection(
  u: Studio,
  clip: AudioClip,
  contour: Contour,
  corrections: Correction[],
  settings: TuningSettings,
  job: Job,
) {
  const pcm = u.sources[clip.assetId]
  if (!pcm || !corrections.length) throw new Error('Select a note with an audible correction first.')
  const current = u.cursor() - clip.start
  const focus = corrections.find((p) => current >= p.start && current < p.end) ?? corrections[0]
  const length = Math.min(RATE * 4, contour.stop - contour.start)
  const origin = focus.start <= current && current < focus.end ? current : focus.start
  const start = clamp(Math.round(origin - RATE / 4), contour.start, contour.stop - length)
  const end = start + length
  const edits = corrections
    .filter((c) => c.end > start && c.start < end)
    .map((c) => {
      const a = Math.max(start, c.start),
        b = Math.min(end, c.end)
      const points = c.points.filter((p) => p.frame > a && p.frame < b)
      const before = c.points.findLast((p) => p.frame <= a) ?? c.points[0]
      const after = c.points.find((p) => p.frame >= b) ?? c.points[c.points.length - 1]
      return { ...c, start: a, end: b, points: [{ ...before, frame: a }, ...points, { ...after, frame: b }] }
    })
  const selection = { start, end }
  const result = await process(
    { source: { clip, pcm }, selection, corrections: edits, settings, channel: contour.channel },
    job,
  )
  job.signal?.throwIfAborted()
  const key = 'tuning-' + id()
  const original = split(u, clip, selection, false)
  const changed = rebase(original, key, result.from)
  const plans = auditionPlans(original, changed, false, 0, length / 2, length / RATE)
  return { ...plans, additional: { [key]: result.pcm } }
}

type Draft = { source: AudioClip; plan: VocalPlan }
type Prepared = Draft & { samples: Corrected; contour: Contour }

/** Prepare the entire selected region once. Its retiming depends on both
 * sides of each moved boundary, including holds beyond the audition range.
 * The same immutable output is used for listening and the final WAV. */
export async function previewEdits(
  u: Studio,
  current: AudioClip,
  contour: Contour,
  edits: Correction[],
  draft: Draft,
  job: Job,
) {
  const { source: clip, plan } = draft
  const timing = motion(contour, plan)
  const pcm = u.sources[clip.assetId]
  if (!pcm) throw Error('Relink the original recording before auditioning.')
  const selection = { start: contour.start, end: contour.stop }
  const samples =
    edits.length || timing
      ? await process(
          {
            source: { clip, pcm },
            selection,
            corrections: edits,
            settings: plan.settings,
            timing,
            monitor: true,
            channel: contour.channel,
          },
          job,
        )
      : undefined
  job.signal?.throwIfAborted()
  if (findClip(u.song, current.id)?.clip !== current)
    throw Error('This clip changed. Track it again before previewing.')
  const key = 'tuning-' + id()
  const original = split(u, clip, selection, false)
  const changed = samples ? rebase(original, key, samples.from) : original
  const plans = auditionPlans(original, changed, false, 0, original.length / 2, original.length / RATE)
  if (samples?.monitorDb !== undefined) plans.a.master.gainDb = plans.b.master.gainDb = samples.monitorDb
  const prepared: Prepared | undefined = samples ? { ...draft, samples, contour } : undefined
  return { ...plans, additional: samples ? { [key]: samples.pcm } : undefined, prepared }
}

export async function renderCorrection(
  u: Studio,
  clip: AudioClip,
  contour: Contour,
  corrections: Correction[],
  settings: TuningSettings,
  job: Job,
  edit?: Draft & { prepared?: Prepared },
) {
  if (clip.picture) throw new Error('Detach the linked picture before creating a new audio source.')
  const input = edit?.source ?? clip
  const pcm = u.sources[input.assetId]
  if (!pcm) throw new Error('Relink the original audio before correcting notes.')
  const range = { start: contour.start, end: contour.stop }
  const prior = edit?.prepared
  const result =
    prior && prior.source === input && prior.plan === edit?.plan && prior.contour === contour
      ? prior.samples
      : await process(
          {
            source: { clip: input, pcm },
            selection: range,
            corrections,
            settings,
            channel: contour.channel,
            timing: edit ? motion(contour, edit.plan) : undefined,
          },
          part(job, 0, 2),
        )
  const file = await recording(result.pcm, cleanName(clip.name) + ' tuned.wav', part(job, 1, 2))
  job.signal?.throwIfAborted()
  if (findClip(u.song, clip.id)?.clip !== clip)
    throw new Error('The original clip changed while rendering. Scan again.')
  const center = rebase(split(u, input, range, false), file.asset.id, result.from)
  if (edit) {
    center.vocalEdit = storeEdit(center, input, result.from, contour, edit.plan)
    validateVocalEdit(center.vocalEdit, { ...u.project.assets, [file.asset.id]: file.asset })
    if (center.vocalEdit.originalHits)
      center.hits = timingHits(center.vocalEdit, center.vocalEdit.originalHits)
  }
  u.edit(
    'Correct selected pitches',
    (song) => {
      const current = findClip(song, clip.id)
      if (
        !current ||
        current.track.locked ||
        current.clip.kind !== 'audio' ||
        current.clip.assetId !== clip.assetId
      )
        throw new Error('The original source changed or is locked. Scan again.')
      const pieces: AudioClip[] = []
      if (range.start > 0) pieces.push(split(u, clip, { start: 0, end: range.start }, true))
      pieces.push(center)
      if (range.end < clip.length) pieces.push(split(u, clip, { start: range.end, end: clip.length }, true))
      current.track.clips.splice(
        current.track.clips.findIndex((c) => c.id === clip.id),
        1,
        ...pieces,
      )
    },
    [file],
  )
}
