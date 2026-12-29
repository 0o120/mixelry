import { cleanName, findClip } from './domain'
import { type AudioClip, type Clip, type Job, type MediaFile } from './model'
import { finishHandle } from './stretch-padding'
import { assembleStretchWav } from './media/stretch-join'
import { decode } from './media'
import { part } from './session'
import { checkStretchGroup, type StretchTake } from './engine/stretch-plan'
import { stretchTogether } from './engine/stretch'
import { handleAudioLength, handlePlan, type NewAudio, type RetainedAudio } from './stretch-handles'
import { printedClip } from './stretch-edit'
import { printStretches } from './stretch-groups'
import type { TimePlan } from './clip-time'
import type { Studio } from './studio'

type WaveRange = { blob: Blob; start: number; end: number }
type Operation = {
  input: AudioClip
  view: AudioClip
  original: Blob
  geometry: RetainedAudio
  before?: WaveRange
  after?: WaveRange
}
type Piece = {
  take: StretchTake
  addition: NewAudio
  operations: Operation[]
  channels: number
}

/** Incremental neutral stretch. A trim exposes the adjoining source. Only
 * that extra interval goes through the DSP. Preserve every overlapping
 * native sample and rewrap the result without decoding the old print. */
export async function printHandles(
  u: Studio,
  inputs: AudioClip[],
  clips: Map<string, Clip>,
  job: Job,
  plans?: Map<string, TimePlan>,
) {
  const groups = new Map<string, Map<string, Piece>>()
  const ops: Operation[] = [],
    other: AudioClip[] = []
  for (const input of inputs) {
    const c = findClip(u.song, input.id)?.clip,
      view = clips.get(input.id)
    if (c?.kind !== 'audio' || view?.kind !== 'audio') throw Error('The trim source changed.')
    const render = u.project.assets[c.assetId],
      original = u.project.assets[input.assetId]
    const geometry = handlePlan(c, view, original, render)
    if (
      !geometry ||
      c.stretchSource?.pitch ||
      c.linkedStretch !== undefined ||
      !['WAV float', 'RF64 float'].includes(render.codec)
    ) {
      // A subsequent independent varispeed or warp edit has its own
      // playback map. Re-render pitch curves and formants from the
      // retained recording too, rather than splicing on unpitched audio.
      other.push(input)
      continue
    }
    const rendered = u.blobs.get(c.assetId),
      pcm = u.sources[input.assetId]
    if (!rendered || !pcm) throw Error('Relink both the recording and the stretched file.')
    const op: Operation = { input, view, original: rendered, geometry }
    ops.push(op)
    for (const change of geometry.additions) {
      const { startNative, endNative, frames, side } = change
      const key = JSON.stringify([
        side,
        view.start,
        view.length,
        c.start,
        c.length,
        !!c.reverse,
        original.rate,
        endNative - startNative,
        frames,
      ])
      const sources = groups.get(key) ?? new Map<string, Piece>()
      groups.set(key, sources)
      const id = JSON.stringify([input.assetId, startNative, endNative])
      const piece: Piece = sources.get(id) ?? {
        take: { pcm, startNative, endNative },
        addition: change,
        operations: [],
        channels: original.channels,
      }
      piece.operations.push(op)
      sources.set(id, piece)
    }
  }
  const batches: Piece[][] = []
  for (const group of groups.values()) {
    const batch = [...group.values()]
    if (batch.reduce((n, p) => n + p.channels, 0) <= 8) batches.push(batch)
    else for (const p of batch) batches.push([p])
  }
  const jobs = batches.length + ops.length + (other.length ? 1 : 0)
  const options = (p: Piece) => ({
    length: handleAudioLength(p.addition),
    semitones: 0,
    quality: 'studio' as const,
  })
  for (const batch of batches)
    checkStretchGroup(
      batch.map((p) => p.take),
      options(batch[0]),
    )
  const files = new Map<string, MediaFile>()
  let cursor = 0,
    linked = 0
  if (other.length) {
    const rendered = await printStretches(u, other, clips, part(job, cursor++, jobs), plans)
    for (const file of rendered.files) files.set(file.asset.id, file)
    linked = rendered.linked
  }
  for (const batch of batches) {
    job.signal?.throwIfAborted()
    const result = await stretchTogether(
      batch.map((p) => p.take),
      options(batch[0]),
      part(job, cursor++, jobs),
    )
    if (batch.length > 1) linked += batch.length
    for (const [i, p] of batch.entries()) {
      const blob = await finishHandle(result[i], p.addition, job)
      for (const op of p.operations) op[p.addition.side] = { blob, start: 0, end: p.addition.frames }
    }
  }
  for (const { before, after, input, view, original, geometry } of ops) {
    job.signal?.throwIfAborted()
    const current = part(job, cursor++, jobs)
    const ranges: WaveRange[] = [{ blob: original, ...geometry.reuse }]
    if (before) ranges.unshift(before)
    if (after) ranges.push(after)
    const blob = await assembleStretchWav(ranges, part(current, 0, 2))
    const file = await decode(blob, cleanName(view.name) + ' stretch.wav', part(current, 1, 2))
    const asset = u.project.assets[input.assetId]
    if (
      file.asset.frames !== geometry.total ||
      file.asset.rate !== asset.rate ||
      file.asset.channels !== asset.channels
    )
      throw Error('The extended clip does not match its source recording.')
    files.set(file.asset.id, file)
    clips.set(view.id, printedClip(view, input, file.asset.id, geometry.phase))
  }
  return { files: [...files.values()], linked, restored: 0, reused: 0 }
}
