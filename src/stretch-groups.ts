import type { AudioClip, Clip, MediaFile, Job } from './model'
import type { Studio } from './studio'
import { prepareStretch, renderPrepared } from './clip'
import { checkStretchGroup, stretchTakeLayout } from './engine/stretch-plan'
import { stretchRoot } from './stretch-edit'
import { attachTime, type TimePlan } from './clip-time'
import { decode } from './media'
import { part } from './session'

type Assignment = { next: AudioClip; base: AudioClip; plan: TimePlan }
type Source = ReturnType<typeof prepareStretch> & { assignments: Assignment[] }
type Batch = Source[]

// Store only identifiers, never audio buffers. A project replacement swaps
// the library, and a pruned or failed edit is always a cache miss.
const recalls = new WeakMap<Studio['library'], Map<string, string[]>>()
function recallKey(batch: Batch) {
  const key = JSON.stringify(
    batch.map((source) => [
      source.assignments[0].base.assetId,
      source.take.pcm.rate,
      source.take.startNative,
      source.take.endNative,
      source.options,
      source.name,
    ]),
  )
  return key.length <= 8192 ? key : undefined
}

/** Group only sample-aligned, same-direction inputs with a common native
 * mapping. Count unique original planes, including any unmapped channels
 * that must remain selectable after the edit. Never convert rates to link. */
export function planStretches(
  u: Studio,
  audio: AudioClip[],
  clips: Map<string, Clip>,
  plans?: Map<string, TimePlan>,
) {
  const groups = new Map<string, Map<string, Source>>()
  let restored = 0
  for (const c of audio) {
    const base = stretchRoot(c),
      next = clips.get(c.id)
    if (next?.kind !== 'audio') throw Error('The selected clip type changed.')
    const plan: TimePlan = plans?.get(c.id) ?? { renderLength: next.length, playback: 1, quality: 'studio' }
    if (base.length === plan.renderLength && !plan.pitch && !plan.renderWarp) {
      clips.set(c.id, attachTime(next, base, plan))
      restored++
      continue
    }
    const prepared = prepareStretch(u, base, {
      length: plan.renderLength,
      semitones: plan.pitch?.semitones ?? 0,
      quality: plan.quality,
      formant: plan.pitch?.formant,
      pitch: plan.pitch?.points?.map((p) => ({ frame: p.at * base.length, semitones: p.semitones })),
    })
    const { take, options } = prepared
    const layout = stretchTakeLayout(take)
    const key = JSON.stringify([
      c.start,
      c.length,
      next.start,
      next.length,
      !!base.reverse,
      base.length,
      base.speed,
      layout.rate,
      layout.frames,
      options,
    ])
    const sources = groups.get(key) ?? new Map<string, Source>()
    groups.set(key, sources)
    const identity = JSON.stringify([base.assetId, take.startNative, take.endNative])
    const source: Source = sources.get(identity) ?? { ...prepared, assignments: [] }
    source.assignments.push({ next, base, plan })
    sources.set(identity, source)
  }
  const batches: Batch[] = []
  let linked = 0
  for (const sources of groups.values()) {
    const batch = [...sources.values()]
    const channels = batch.reduce((total, r) => total + stretchTakeLayout(r.take).channels, 0)
    if (channels > 8) for (const input of batch) batches.push([input])
    else batches.push(batch)
  }
  // Check every batch before starting the first worker. An invalid late
  // input must not waste a long render or leave partial outputs registered.
  for (const batch of batches) {
    checkStretchGroup(
      batch.map((r) => r.take),
      batch[0].options,
    )
    const count = batch.reduce((n, r) => n + r.assignments.length, 0)
    if (count > 1) linked += count
  }
  return { batches, linked, restored }
}
export async function printStretches(
  u: Studio,
  audio: AudioClip[],
  clips: Map<string, Clip>,
  job: Job,
  plans?: Map<string, TimePlan>,
) {
  const { batches, linked, restored } = planStretches(u, audio, clips, plans)
  const files = new Map<string, MediaFile>()
  const cache = recalls.get(u.library) ?? new Map<string, string[]>()
  recalls.set(u.library, cache)
  let reused = 0
  function attach(r: Source, file: MediaFile, cached = false) {
    if (
      file.asset.rate !== r.take.pcm.rate ||
      file.asset.channels !== stretchTakeLayout(r.take).channels ||
      file.asset.frames !== r.options.length
    )
      throw Error('The stretch output did not match the expected duration or channels.')
    if (cached) reused += r.assignments.length
    else files.set(file.asset.id, file)
    for (const { base, next, plan } of r.assignments)
      clips.set(next.id, attachTime(next, base, plan, file.asset.id))
  }
  const weights = batches.map((b) =>
    b.reduce(
      (sum, r) =>
        sum + (r.options.length + r.take.endNative - r.take.startNative) * stretchTakeLayout(r.take).channels,
      0,
    ),
  )
  const total = weights.reduce((a, b) => a + b, 0)
  let done = 0
  for (let i = 0; i < batches.length; i++) {
    const batch = batches[i]
    const current: Job = {
      signal: job.signal,
      progress: (f) => job.progress?.((done + f * weights[i]) / total),
    }
    job.signal?.throwIfAborted()
    const key = recallKey(batch)
    const ready = key ? cache.get(key)?.map((id) => u.project.assets[id] && u.library.get(id)) : undefined
    if (ready && ready.length === batch.length && ready.every(Boolean)) {
      for (const [i, file] of ready.entries()) attach(batch[i], file!, true)
      current.progress?.(1)
    } else if (batch.length === 1) attach(batch[0], await renderPrepared(batch[0], current))
    else {
      const { stretchTogether } = await import('./engine/stretch')
      const result = await stretchTogether(
        batch.map((r) => r.take),
        batch[0].options,
        part(current, 0, 2),
      )
      if (result.length !== batch.length) throw Error('One of the stretched tracks did not finish.')
      for (let j = 0; j < result.length; j++) {
        job.signal?.throwIfAborted()
        const r = batch[j]
        const file = await decode(result[j], r.name, part(part(current, 1, 2), j, batch.length))
        attach(r, file)
      }
    }
    if (key) {
      const rendered = batch.map((r) => (clips.get(r.assignments[0].next.id) as AudioClip).assetId)
      cache.delete(key)
      cache.set(key, rendered)
      if (cache.size > 128) cache.delete(cache.keys().next().value!)
    }
    done += weights[i]
  }
  return { files: [...files.values()], linked, restored, reused }
}
