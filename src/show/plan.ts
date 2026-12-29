import { audioClip, id, newTrack, routeSafe, songTemplate } from '../domain'
import { estimateResources } from '../engine/resources'
import { MeterMap, TempoMap } from '../engine/time'
import { RATE, type Asset, type Job, type Song, type Sources, type Track } from '../model'
import { describePatch, graph } from '../patch/graph'
import { processorIssues } from '../processors'
import { tempoSequence } from '../section-map'
import { readWindow } from '../media/stream'
import { printAssetIds } from '../media'
import type { Master } from '../release/state'
import type { Show, ShowCue } from './state'

export const DEFAULT_HEADROOM = 256 * 1024 ** 2
export type Checked = {
  cue: ShowCue
  source?: Asset
  length: number
  problem?: string
  memory: number
  backing: number
  patch?: { tracks: Track[]; entry: string }
}
export type TimedCue = { index: number; cue: ShowCue; start: number; end: number; clock: Song }
export type ShowPlan = {
  song: Song
  clock: TempoMap
  meter: MeterMap
  active: TimedCue[]
  end: number
  entry?: string
  hold?: string
  memory: number
}

export function asCue(item: Master): ShowCue {
  return { ...item, id: id(), spacing: 0, after: 'hold', notes: '' }
}

function sourceCost(source: string, assets: Record<string, Asset>, sources: Sources) {
  const a = assets[source],
    pcm = sources[source]
  if (!a || !pcm || a.incomplete) throw Error('Missing or incomplete media.')
  if (
    a.rate !== pcm.rate ||
    a.frames !== (pcm.stream?.frames ?? pcm.channels[0]?.length) ||
    a.channels !== (pcm.stream?.channels ?? pcm.channels.length)
  )
    throw Error('The media size or rate changed.')
  return pcm.stream ? 0 : pcm.channels.reduce((n, p) => n + p.byteLength, 0)
}

export function checkShow(
  set: Show,
  current: Song,
  assets: Record<string, Asset>,
  sources: Sources,
): Checked[] {
  const cache = new Map<string, { tracks: Track[]; entry: string; memory: number }>()
  return set.items.map((cue) => {
    try {
      const asset = assets[cue.assetId]
      const backing = sourceCost(cue.assetId, assets, sources)
      if (asset.channels > 2) throw Error('A mono or stereo backing is required.')
      let patch = cue.patchId ? cache.get(cue.patchId) : undefined
      if (cue.patchId && !patch) {
        const root = current.tracks.find((t) => t.id === cue.patchId)
        if (!root || root.kind !== 'instrument' || !root.instrument)
          throw Error('The chosen instrument is unavailable. Reassign it or use backing only.')
        const group = describePatch(
          current,
          assets,
          root.id,
          root.name.slice(0, 80) || 'Show instrument',
          false,
        )
        const entry = graph(group.tracks, group.root).entry.id
        const test = { ...songTemplate(), tracks: group.tracks }
        if (!routeSafe(test) || processorIssues(test).some((i) => i.active && i.status !== 'upgrade'))
          throw Error('A required processor or patch route is unavailable.')
        for (const key of printAssetIds(test)) {
          sourceCost(key, assets, sources)
          if (sources[key].stream) throw Error('Use resident samples for the live instrument.')
        }
        const estimate = estimateResources(test, sources)
        patch = { tracks: group.tracks, entry, memory: estimate.workletBytes }
        cache.set(cue.patchId, patch)
      }
      const length = Math.round((asset.frames * RATE) / asset.rate)
      if (length <= 0) throw Error('This cue is empty.')
      return { cue, source: asset, length, patch, backing, memory: backing + (patch?.memory ?? 0) }
    } catch (e) {
      return { cue, length: 0, backing: 0, memory: 0, problem: e instanceof Error ? e.message : String(e) }
    }
  })
}

function cueClock(cue: ShowCue) {
  const s = songTemplate(cue.title)
  if (cue.link) {
    s.tempo = cue.link.tempo
    s.meters = cue.link.meters
  }
  if (cue.bpm) s.tempo = [{ tick: 0, bpm: cue.bpm }]
  return s
}

/** Queue contiguous items in one sample-clock graph. A manual hold is
 * safer than changing a live keyboard patch underneath a sustained note. */
export function playPlan(set: Show, checked: Checked[], first: number, budget = DEFAULT_HEADROOM): ShowPlan {
  const start = checked[first]
  if (!start || start.problem || !start.source) throw Error(start?.problem ?? 'Select a playable cue.')
  const song = songTemplate(set.name)
  const audio = newTrack('audio', 'Backing')
  song.tracks = [audio, ...(start.patch?.tracks ?? [])]
  const active: TimedCue[] = []
  let cursor = 0,
    hold: string | undefined,
    memory = 0
  const loaded = new Set<string>()
  for (let i = first; i < checked.length; i++) {
    const row = checked[i],
      prev = checked[i - 1]
    if (i !== first) {
      if (prev.cue.after === 'hold') {
        hold = 'Manual hold'
        break
      }
      if (row.problem || !row.source) {
        hold = 'Next cue unavailable. ' + row.problem
        break
      }
      if (row.cue.patchId !== start.cue.patchId) {
        hold = 'Change instruments before advancing.'
        break
      }
      if (start.patch && !prev.cue.carry) {
        hold = 'Release the instrument before advancing.'
        break
      }
    }
    const add = i === first ? row.memory : loaded.has(row.cue.assetId) ? 0 : row.backing
    if (memory + add > budget) {
      if (i === first)
        throw Error('This cue exceeds the live preload budget. Use a streamed backing or a smaller patch.')
      hold = 'Memory limit. Start the next cue separately.'
      break
    }
    memory += add
    loaded.add(row.cue.assetId)
    const clip = audioClip(row.source!, cursor)
    clip.name = row.cue.title
    clip.gainDb = row.cue.gainDb
    audio.clips.push(clip)
    const end = cursor + row.length
    active.push({ index: i, cue: row.cue, start: cursor, end, clock: cueClock(row.cue) })
    cursor = end
  }
  const tempo = tempoSequence(active)
  song.tempo = tempo
  const clock = new TempoMap(tempo)
  const meters = active.flatMap(({ start, end, clock: part }) => {
    const local = new TempoMap(part.tempo)
    return part.meters.flatMap((m) => {
      const frame = start + local.exactFrame(m.tick)
      return frame < end - 1e-7 ? [{ ...m, tick: clock.frameToTick(frame) }] : []
    })
  })
  song.meters = meters
  song.loop = { start: 0, end: cursor }
  return {
    song,
    clock,
    meter: new MeterMap(meters),
    active,
    end: cursor,
    entry: start.patch?.entry,
    hold,
    memory,
  }
}

/** Read real leading pages, rather than relying on a filename or a handle.
 * During playback the existing bounded feeder owns the rolling lookahead. */
export async function checkPages(plan: ShowPlan, sources: Sources, job: Job = {}) {
  const seen = new Set<string>()
  for (const [i, item] of plan.active.entries()) {
    job.signal?.throwIfAborted()
    const key = item.cue.assetId
    if (seen.has(key)) continue
    seen.add(key)
    const medium = sources[key]
    if (!medium) throw Error('Missing media for “' + item.cue.title + '”.')
    const stream = medium.stream
    if (stream) {
      const head = await readWindow(stream, 0, Math.min(8192, stream.frames))
      if (!head.length || head.some((p) => !p.length || p.some((n) => !Number.isFinite(n))))
        throw Error('Cannot preload “' + item.cue.title + '”.')
    }
    job.progress?.((i + 1) / plan.active.length)
  }
  job.signal?.throwIfAborted()
}
