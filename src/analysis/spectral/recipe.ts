import { clamp, id, newTrack, songTemplate } from '../../domain'
import { nativeChannel, stereoClip } from '../../channels'
import { RATE, type Asset, type AudioClip, type PCM, type Range, type Song, type Sources } from '../../model'
import type { Repair } from './dsp'

export type Edit = Omit<Repair, 'selection' | 'from' | 'to' | 'render'>
export type Recipe = { settings: Repair; offset: number; step: number; affected: Range }
export type Pair = { a: Song; b: Song; additional: Sources; range: Range }

function local(range: Range, length: number) {
  const start = clamp(Math.round(range.start), 0, length)
  const end = clamp(Math.round(range.end), 0, length)
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end <= start)
    throw new Error('Select time inside this audio clip or clear the time selection.')
  return { start, end }
}

/** Preserve fractional source phase at the crop boundary. Keep up to 256
 * native samples on each side for the live interpolation bank. */
export function recipe(clip: AudioClip, asset: Asset, range: Range, edit: Edit): Recipe {
  if (clip.warp || clip.picture)
    throw new Error('Bounce the warped or picture-linked clip to audio before repair.')
  const step = (clip.speed * asset.rate) / RATE
  if (!Number.isFinite(step) || step <= 0 || asset.channels < 1)
    throw new Error('Choose an audio clip with a valid playback speed.')
  const from = Math.max(0, Math.floor(clip.offset) - 256)
  const to = Math.min(asset.frames, Math.ceil(clip.offset + clip.length * step) + 256)
  if (to <= from) throw new Error('The clip contains no source samples.')
  const offset = clip.offset - from
  const selected = local(range, clip.length)
  const denoise = edit.mode === 'denoise'
  const affected = denoise && !edit.profile ? { start: 0, end: clip.length } : selected
  const convert = (r: Range) => {
    // A reverse half-open interval [a,b) maps to [length-b,length-a).
    // Reverse the boundaries before converting to the native sample rate.
    const left = clip.reverse ? clip.length - r.end : r.start
    const right = clip.reverse ? clip.length - r.start : r.end
    const first = Math.max(0, Math.ceil(offset + step * left - 1e-8))
    const end = Math.min(to - from, Math.ceil(offset + step * right - 1e-8))
    if (end <= first) throw new Error('Select at least one complete source sample.')
    return { start: first, end }
  }
  const profile = denoise ? convert(local(edit.profile ?? selected, clip.length)) : undefined
  if (profile && profile.end - profile.start < edit.fft)
    throw new Error(
      'The noise print needs at least ' +
        edit.fft +
        ' native frames. Extend the selection or reduce the FFT size.',
    )
  if (edit.mode !== 'click' && edit.minHz / clip.speed >= asset.rate / 2)
    throw new Error('Choose a lower band. The selection exceeds the original source bandwidth.')
  const settings: Repair = {
    ...edit,
    from,
    to,
    profile,
    selection: convert(affected),
    sourceChannel: nativeChannel(clip, 0, asset.channels),
    sourceChannelRight: stereoClip(clip, asset.channels) ? nativeChannel(clip, 1, asset.channels) : undefined,
    minHz: edit.minHz / clip.speed,
    maxHz: edit.maxHz / clip.speed,
    transitionHz: (edit.transitionHz ?? 0) / clip.speed,
    edgeMs: (edit.edgeMs ?? 3) * clip.speed,
  }
  return { settings, offset, step, affected }
}

export function previewSlice(
  clip: AudioClip,
  source: Asset,
  plan: Recipe,
  position: number,
  seconds: number,
) {
  const { settings, step, offset, affected } = plan
  const max = Math.floor(((24 * 1024 ** 2) / (source.channels * 4) - 514) / step)
  const length = Math.min(clip.length, Math.round(RATE * clamp(seconds, 1, 15)), max)
  if (length <= 0) throw new Error('Choose a shorter or lower-rate source for preview.')
  const playhead = position - clip.start
  const focus = playhead >= affected.start && playhead < affected.end ? playhead : affected.start
  // The PCM ceiling can shorten the preview on wide or high-speed files.
  // Keep the chosen sample inside the excerpt even if it lasts <150 ms.
  const lead = Math.min(0.15 * RATE, Math.floor(length / 5))
  const first = Math.round(clamp(focus - lead, 0, clip.length - length))
  const nativeStart = clip.reverse ? clip.length - first - length : first
  const start = Math.max(0, Math.floor(offset + step * nativeStart) - 256)
  const end = Math.min(settings.to - settings.from, Math.ceil(offset + step * (nativeStart + length)) + 256)
  if (end <= start) throw new Error('The preview interval is empty.')
  return {
    range: { start: clip.start + first, end: clip.start + first + length },
    offset: offset + step * nativeStart - start,
    settings: { ...settings, removed: false, render: { start, end } },
  }
}

function isolated(clip: AudioClip): Song {
  const song = songTemplate(clip.name)
  const track = newTrack('audio', clip.name)
  track.clips.push({
    ...clip,
    muted: false,
    gainDb: 0,
    fadeIn: 0,
    fadeOut: 0,
    fadeRange: undefined,
    automation: undefined,
  })
  song.tracks.push(track)
  song.master.gainDb = -6
  return song
}

export function comparePair(clip: AudioClip, preview: ReturnType<typeof previewSlice>, adjusted: PCM): Pair {
  const key = 'repair-' + id()
  const { range, offset } = preview
  const changed: AudioClip = {
    ...clip,
    start: range.start,
    length: range.end - range.start,
    assetId: key,
    offset,
  }
  return { a: isolated(clip), b: isolated(changed), additional: { [key]: adjusted }, range }
}
