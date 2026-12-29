import { audioClip, cleanName, findClip, id, newTrack, sliceClip, songTemplate } from '../../domain'
import { TempoMap } from '../../engine/time'
import {
  RATE,
  type Asset,
  type AudioClip,
  type Range,
  type Song,
  type Sources,
  type Track,
} from '../../model'
import { rawClip } from './analysis'
import {
  fromPrint,
  snapshot,
  unchangedPrint,
  validateBacking,
  validateSource,
  type BackingPrint,
  type Source,
  type Voice,
} from './state'
import type { Recipe, Result } from './resynthesis'

export type Selection = { clip: AudioClip; track: Track }
export function selection(song: Song): Selection[] {
  const output: Selection[] = []
  for (const track of song.tracks)
    for (const clip of track.clips) if (clip.kind === 'audio') output.push({ clip, track })
  return output
}
export function sourceRange(
  clip: AudioClip,
  assets: Record<string, Asset>,
  map: TempoMap,
  range?: Range,
): Source {
  let ref = clip
  if (range) {
    const start = Math.max(range.start, clip.start),
      end = Math.min(range.end, clip.start + clip.length)
    if (end <= start) throw Error('Select a time range inside the vocal clip.')
    ref = sliceClip(clip, { start, end }, map, assets) as AudioClip
  }
  const { assetId, length, offset, speed, channel, channelRight, reverse, warp, name, start } = ref
  if (length < 3840 || length > 90 * RATE)
    throw Error('Choose a phrase from 80 ms to 90 seconds. Use a shorter time selection on long clips.')
  const result = { assetId, length, offset, speed, channel, channelRight, reverse, warp, name, start }
  validateSource(result, assets[assetId])
  return result
}
export function loadPrint(clip: AudioClip, assets: Record<string, Asset>) {
  const recipe = clip.backing
  if (!recipe || !unchangedPrint(clip, recipe))
    throw Error('The print has been edited. Use a complete, untrimmed print to restore its original source.')
  validateBacking(recipe, assets)
  return {
    lead: fromPrint(recipe.lead, clip.start),
    take: recipe.take ? fromPrint(recipe.take, clip.start) : undefined,
    voice: structuredClone(recipe.voice),
  }
}
export const title = (v: Voice) =>
  v.kind === 'double' ? 'Double' : v.kind === 'align' ? 'Aligned vocal' : 'Harmony'
export function partName(recipe: Recipe, index: number, count: number) {
  const base = recipe.take ?? recipe.lead
  return cleanName(title(recipe.voice) + (count > 1 ? ' ' + (index + 1) : '') + ' · ' + base.name)
}

function stored(recipe: Recipe, item: Result, rendered: string): BackingPrint {
  const common = {
    version: 1 as const,
    rendered,
    length: item.pcm.channels[0].length,
    lead: snapshot(recipe.lead, item.start),
  }
  if (recipe.voice.kind === 'align') {
    if (!recipe.take) throw Error('The second vocal is unavailable.')
    return { ...common, voice: recipe.voice, take: snapshot(recipe.take, item.start) }
  }
  return { ...common, voice: recipe.voice }
}

export type Prepared = { recipes: Recipe[]; results: Result[] }
function trackFor(set: Prepared, i: number, assetId: string, index: number) {
  const recipe = set.recipes[i],
    item = set.results[i]
  const name = partName(recipe, i, set.results.length)
  const track = newTrack('audio', name, index)
  track.pan = recipe.voice.pan / 100
  track.gainDb = recipe.voice.gainDb
  const clip = audioClip(
    {
      id: assetId,
      rate: RATE,
      frames: item.pcm.channels[0].length,
      channels: item.pcm.channels.length,
      name,
      codec: 'WAV float',
      size: 1,
    },
    item.start,
  )
  clip.name = name
  track.clips = [clip]
  return { track, clip }
}
export function addBacking(song: Song, set: Prepared, assets: Asset[], muteId?: string) {
  if (!set.recipes.length || set.recipes.length !== assets.length || assets.length !== set.results.length)
    throw Error('Some voices have not finished rendering.')
  const pending = assets.map((asset, i) => {
    const item = set.results[i]
    if (
      asset.rate !== RATE ||
      asset.frames !== item.pcm.channels[0].length ||
      asset.channels !== item.pcm.channels.length
    )
      throw Error('Rendered file timing or channel count changed. Try a shorter passage.')
    const { track, clip } = trackFor(set, i, asset.id, song.tracks.length + i)
    clip.backing = stored(set.recipes[i], item, asset.id)
    return { track, clip }
  })
  if (muteId) {
    const found = findClip(song, muteId)
    const take = set.recipes[0].take
    if (
      !take ||
      !found ||
      found.track.locked ||
      found.track.frozen ||
      found.clip.kind !== 'audio' ||
      found.clip.assetId !== take.assetId ||
      found.clip.start !== take.start ||
      found.clip.length !== take.length ||
      found.clip.group ||
      found.clip.take ||
      song.adr?.lines.some((l) => l.takes.some((t) => t.clipId === muteId))
    )
      throw Error('Keep the original performance active, or unlock and select the complete standalone take.')
    found.clip.muted = true
  }
  song.tracks.push(...pending.map((p) => p.track))
  return { trackId: pending[0].track.id, ids: pending.map((p) => p.clip.id) }
}

export function audition(set: Prepared, solo = false) {
  const a = songTemplate('Original'),
    b = songTemplate('Backing')
  const extra: Sources = {}
  const { lead, take } = set.recipes[0]
  function original(source: Source) {
    const t = newTrack('audio', source.name)
    t.clips = [{ ...rawClip(source), id: id(), start: source.start }]
    return t
  }
  if (!solo || !take) a.tracks.push(original(lead))
  if (take) a.tracks.push(original(take))
  if (!solo) b.tracks.push(original(lead))
  const reference = take ?? lead
  let start = reference.start,
    end = reference.start + reference.length
  for (const [i, item] of set.results.entries()) {
    const key = 'local-vocal-' + id()
    extra[key] = item.pcm
    const { track, clip } = trackFor(set, i, key, i)
    b.tracks.push(track)
    start = Math.min(start, clip.start)
    end = Math.max(end, clip.start + clip.length)
  }
  if (!solo) {
    start = Math.min(start, lead.start)
    end = Math.max(end, lead.start + lead.length)
  }
  // Widely separated takes would otherwise audition minutes of empty space.
  if (end - start > 2 * RATE * 90) {
    start = Math.max(0, lead.start - RATE / 2)
    end = lead.start + lead.length + RATE / 2
  }
  a.master.gainDb = b.master.gainDb = -6
  return { a, b, range: { start, end }, extra }
}
