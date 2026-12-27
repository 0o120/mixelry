import { clamp, cleanName, findClip, mapSource, sourceFrame, rescaleClipAutomation } from './domain'
import { type AudioClip, type PCM, type Asset, RATE, type Job } from './model'
import { decode, measureMix, recording } from './media'
import { readWindow } from './media/stream'
import { part } from './session'
import { soloPlan } from './print'
import { normalize } from './arrange'
import type { Studio } from './studio'

export function retuneLength(c: AudioClip, length: number) {
  if (length < 1 || !Number.isInteger(length)) throw Error('Choose a positive length in frames.')
  const speed = (c.speed * c.length) / length
  if (speed < 1 / 64 || speed > 64) throw Error('A single varispeed edit supports 1/64× to 64× speed.')
  if (c.warp) for (const p of c.warp) p.frame *= length / c.length
  c.speed = speed
  rescaleClipAutomation(c, length)
  c.length = length
  c.fadeIn = Math.min(c.fadeIn, length)
  c.fadeOut = Math.min(c.fadeOut, length)
  delete c.lengthTicks
  delete c.startTick
}
export function setAnchor(c: AudioClip, asset: Asset, frame: number, source: number, index?: number) {
  if (c.reverse) throw Error('Set timing anchors before reversing.')
  const pins = c.warp ?? [
    { frame: 0, source: c.offset },
    { frame: c.length, source: mapSource(c, asset.rate, c.length) },
  ]
  const updated = pins.filter((_, i) => i !== index)
  if (
    !Number.isInteger(frame) ||
    frame < 1 ||
    frame >= c.length ||
    source <= pins[0].source ||
    source >= pins.at(-1)!.source
  )
    throw Error('Place the anchor inside this clip.')
  updated.push({ frame, source })
  updated.sort((a, b) => a.frame - b.frame)
  for (let i = 1; i < updated.length; i++) {
    const ratio =
      (((updated[i].source - updated[i - 1].source) / (updated[i].frame - updated[i - 1].frame)) * RATE) /
      asset.rate
    if (!Number.isFinite(ratio) || ratio < 1 / 16 || ratio > 16)
      throw Error('Anchors must move forward and stay within 1/16× to 16× speed.')
  }
  delete c.hits
  c.warp = updated
}
export function nativeBounds(c: AudioClip, asset: Asset) {
  const start = Math.max(0, Math.round(mapSource(c, asset.rate, 0)))
  const end = Math.min(asset.frames, Math.round(mapSource(c, asset.rate, c.length)))
  if (end <= start) throw Error('The clip has no available source frames.')
  return { start, end }
}
export async function loadSlice(
  pcm: PCM,
  start: number,
  end: number,
  limit = 64 * 1024 * 1024,
): Promise<PCM> {
  const count = pcm.stream?.channels ?? pcm.channels.length
  if ((end - start) * 4 * count > limit)
    throw Error(
      'Split a shorter clip first. This operation works on up to ' +
        Math.floor(limit / 1048576) +
        ' MiB of source samples.',
    )
  if (
    !Number.isInteger(start) ||
    !Number.isInteger(end) ||
    start < 0 ||
    end < start ||
    end > (pcm.stream?.frames ?? pcm.channels[0]?.length)
  )
    throw Error('This edit would run beyond the original audio.')
  const channels = pcm.stream
    ? await readWindow(pcm.stream, start, end)
    : pcm.channels.map((ch) => ch.slice(start, end))
  return { rate: pcm.rate, channels }
}
/** Choose the nearest actual sign change. Never infer a crossing from a silent section. */
export async function zeroCrossing(c: AudioClip, pcm: PCM, frame: number, search = 1024) {
  const center = sourceFrame(c, pcm.rate, clamp(frame - c.start, 0, c.length - 1))
  const start = Math.max(0, Math.floor(center - search)),
    end = Math.min(pcm.stream?.frames ?? pcm.channels[0].length, Math.ceil(center + search + 1))
  const data = (await loadSlice(pcm, start, end)).channels[c.channel ?? 0]
  let best = Infinity,
    nearest = 0
  for (let i = 1; i < data.length; i++) {
    const a = data[i - 1],
      b = data[i]
    if ((a >= 0 && b >= 0) || (a <= 0 && b <= 0)) {
      if (!((a !== 0 && b === 0) || (a === 0 && b !== 0))) continue
    }
    const sample = start + i - (Math.abs(a) < Math.abs(b) ? 1 : 0)
    const distance = Math.abs(sample - center)
    if (distance < best) {
      best = distance
      nearest = sample
    }
  }
  if (best === Infinity) throw Error('No zero crossing nearby. Move the playhead closer to the signal.')
  let lo = 0,
    hi = c.length
  for (let i = 0; i < 48; i++) {
    const mid = (lo + hi) / 2
    if (mapSource(c, pcm.rate, mid) < nearest) lo = mid
    else hi = mid
  }
  return c.start + clamp(Math.round(c.reverse ? c.length - 1 - hi : hi), 0, c.length - 1)
}
export function normalizeClip(u: Studio, c: AudioClip, target = -1) {
  const t = findClip(u.song, c.id)?.track
  if (!t || t.locked || !u.writable()) return
  const plan = soloPlan(u.song, t, [{ ...c, gainDb: 0, muted: false }])
  plan.tracks[0].effects = []
  plan.tracks[0].automation = []
  plan.tracks[0].trimDb = 0
  return u.work('Analyze clip peak', async (job) => {
    const report = await measureMix(
      plan,
      u.sources,
      { format: 'wav', bits: 32, range: { start: c.start, end: c.start + c.length } },
      job,
    )
    u.trackEdit(t.id, 'Normalize clip', (d) => {
      const current = d.clips.find((v) => v.id === c.id)
      if (current?.kind === 'audio') normalize(current, 10 ** (report.peakDb / 20), target)
    })
  })
}
export type StretchEdit = {
  length: number
  semitones: number
  formant?: number
  quality: 'draft' | 'studio'
  pitch?: { frame: number; semitones: number }[]
}
export function prepareStretch(u: Studio, c: AudioClip, edit: StretchEdit) {
  if (!u.sources[c.assetId] || !u.project.assets[c.assetId])
    throw Error('Relink the original audio before stretching.')
  const pcm = u.sources[c.assetId],
    asset = u.project.assets[c.assetId]
  const { start, end } = nativeBounds(c, asset)
  const length = Math.max(1, Math.round((edit.length * asset.rate) / RATE))
  const anchors = c.warp
    ?.slice(1, -1)
    .map((p) => ({ frame: Math.round((p.frame * length) / c.length), source: p.source - start }))
  const pitch = edit.pitch?.map((p) => ({
    frame: Math.round((p.frame * length) / c.length),
    semitones: p.semitones,
  }))
  const options = { ...edit, length, anchors, pitch }
  const name = cleanName(c.name) + ' stretch.wav'
  return { options, name, take: { pcm, startNative: start, endNative: end } }
}
export async function renderStretch(u: Studio, c: AudioClip, edit: StretchEdit, job: Job) {
  return renderPrepared(prepareStretch(u, c, edit), job)
}
export async function renderPrepared(prepared: ReturnType<typeof prepareStretch>, job: Job) {
  const { stretch, stretchFile } = await import('./engine/stretch')
  const {
    options,
    name,
    take: { pcm, startNative: start, endNative: end },
  } = prepared
  const { length } = options
  if (pcm.stream || (end - start + length) * pcm.channels.length * 4 > 64 * 1024 ** 2) {
    const blob = await stretchFile(pcm, start, end, options, part(job, 0, 2))
    return decode(blob, name, part(job, 1, 2))
  }
  const source = await loadSlice(pcm, start, end)
  const printed = await stretch(source, options, part(job, 0, 2))
  return recording(printed, name, part(job, 1, 2))
}
export async function processStretch(u: Studio, c: AudioClip, edit: StretchEdit, job: Job) {
  if (c.picture) throw Error('Detach the linked picture before creating a new audio source.')
  const original = findClip(u.song, c.id)
  if (original?.clip.kind !== 'audio' || original.track.locked || original.clip.assetId !== c.assetId)
    throw Error('Select the original unlocked audio clip.')
  const file = await renderStretch(u, c, edit, job)
  job.signal?.throwIfAborted()
  const latest = findClip(u.song, c.id)
  if (latest?.clip !== original.clip || latest.track.locked)
    throw Error('The source changed while rendering. Reopen the clip and try again.')
  u.edit(
    'Render stretch and pitch',
    (s) => {
      const current = findClip(s, c.id)?.clip
      if (current?.kind !== 'audio') throw Error('The original clip is unavailable.')
      // A beat conform passes an in-memory warped edit. Its lane and transient
      // times already include the nonlinear displacement of each beat.
      current.length = c.length
      current.hits = c.hits
      current.automation = c.automation
      current.fadeIn = c.fadeIn
      current.fadeOut = c.fadeOut
      current.fadeRange = c.fadeRange
      rescaleClipAutomation(current, edit.length)
      delete current.stretchSource
      current.assetId = file.asset.id
      current.offset = 0
      current.speed = 1
      current.length = edit.length
      current.fadeIn = Math.min(current.fadeIn, current.length)
      current.fadeOut = Math.min(current.fadeOut, current.length)
      delete current.warp
      delete current.startTick
      delete current.lengthTicks
      delete current.group
    },
    [file],
  )
}
