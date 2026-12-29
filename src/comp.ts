import { id, sliceClip, sourceFrame } from './domain'
import { TempoMap } from './engine/time'
import { compSelection, passes, selectPass } from './takes'
import type { AudioClip, Clip, Project, Range, Song, Sources, Track } from './model'

type Assets = Project['assets']
export type CompAction =
  | { kind: 'choose'; pass: number }
  | { kind: 'range' | 'swipe'; pass: number; range: Range; fade: number }
  | { kind: 'seam'; index: number; frame: number; fade: number }
type Layer = Range & { clip: AudioClip; original: AudioClip; pass: number; fade: number }
export type Seam = {
  index: number
  frame: number
  fade: number
  from: number
  to: number
  min: number
  max: number
}
export type CompLayout = { layers: Layer[]; seams: Seam[] }
export type CompEdit = {
  tracks: { id: string; clips: Clip[]; focus: string }[]
  focus: string
  range?: Range
}
export type TakeSet = { track: Track; group: string; list: AudioClip[] }

export const stop = (c: Clip) => c.start + c.length
export const inStack = (c: Clip, group: string): c is AudioClip =>
  c.kind === 'audio' && c.take?.group === group
export function checkEditTrack(t: Track) {
  if (t.frozen) throw Error('Unfreeze ' + t.name + ' before editing the group.')
  if (t.locked) throw Error('Unlock ' + t.name + ' before editing the group.')
  if (t.kind !== 'audio') throw Error(t.name + ' is not an audio track.')
}
export function takeTracks(song: Song, group: string) {
  const has = (c: Clip) => inStack(c, group)
  return song.tracks.filter(
    (t) => t.clips.some(has) || t.frozen?.clips.some(has) || t.playlists?.some((p) => p.clips.some(has)),
  )
}
export function sets(song: Song): TakeSet[] {
  const result: TakeSet[] = []
  for (const track of song.tracks) {
    const byGroup = new Map<string, AudioClip[]>()
    for (const clip of track.clips) {
      if (clip.kind !== 'audio' || !clip.take || !clip.take.index) continue
      const group = clip.take.group
      let list = byGroup.get(group)
      if (!list) {
        list = []
        byGroup.set(group, list)
        result.push({ track, group, list })
      }
      list.push(clip)
    }
  }
  return result
}

/** An old recording with independent per-track IDs only links on request.
 * Versions, inactive playlists and unrelated stacks retain their keys. */
export function linkTakeSets(song: Song, trackId: string, group: string, other: ReadonlyMap<string, string>) {
  const included = new Map(other)
  included.set(trackId, group)
  const changes: { track: Track; from: string; to: string }[] = []
  for (const track of takeTracks(song, group)) {
    if (included.has(track.id)) continue
    checkEditTrack(track)
    if (!track.clips.some((c) => inStack(c, group)))
      throw Error('Switch ' + track.name + ' back to the recorded playlist before unlinking.')
    changes.push({ track, from: group, to: id() })
  }
  for (const [key, from] of included) {
    const track = song.tracks.find((t) => t.id === key)
    if (!track) throw Error('A selected microphone is no longer available.')
    if (!passes(track, from).length) throw Error('Select the recorded playlist on ' + track.name + '.')
    if (from === group) continue
    if (track.clips.some((c) => inStack(c, group)))
      throw Error('Keep one set of takes per linked track on ' + track.name + '.')
    if (takeTracks(song, from).length > 1)
      throw Error('Unlink ' + track.name + ' from its earlier recording group first.')
    checkEditTrack(track)
    changes.push({ track, from, to: group })
  }
  for (const { track, from, to } of changes)
    for (const c of track.clips) {
      if (inStack(c, from)) c.take = { ...c.take!, group: to }
    }
}

export function passFor(c: AudioClip, list: AudioClip[], assets: Assets) {
  const index = c.take?.index || c.take?.pass
  if (index) return index
  const candidates = list.filter((p) => matches(p, c, assets))
  return candidates.length === 1 ? candidates[0].take!.index : undefined
}
function matches(p: AudioClip, c: AudioClip, assets: Assets) {
  if (
    p.assetId !== c.assetId ||
    p.start > c.start ||
    stop(p) < stop(c) ||
    p.channel !== c.channel ||
    p.channelRight !== c.channelRight ||
    !!p.reverse !== !!c.reverse
  )
    return false
  const asset = assets[p.assetId]
  return (
    !!asset &&
    [0, c.length - 1].every(
      (at) =>
        Math.abs(sourceFrame(p, asset.rate, at + c.start - p.start) - sourceFrame(c, asset.rate, at)) < 1e-5,
    )
  )
}
function numbered(t: Track, list: AudioClip[], index: number) {
  const found = list.filter((c) => c.take?.index === index)
  if (found.length !== 1)
    throw Error(
      t.name +
        (found.length ? ' has multiple clips for take ' : ' is missing take ') +
        index +
        '. Restore the pass or adjust the microphone links.',
    )
  return found[0]
}
function active(t: Track, group: string) {
  return t.clips
    .filter((c): c is AudioClip => inStack(c, group) && !c.muted)
    .sort((a, b) => a.start - b.start)
}
function complex(t: Track) {
  return Error(
    t.name +
      ' has a gap, split fade or edited source. Use Comp range to keep that edit, or select a complete take first.',
  )
}
/** Recover logical seam centers from actual overlaps. No second edit list
 * can get out of sync with timeline trims or a portable project. */
export function compLayout(t: Track, group: string, assets: Assets): CompLayout {
  const list = passes(t, group),
    clips = active(t, group)
  if (!clips.length) throw Error('Choose an active take on ' + t.name + '.')
  const layers: Layer[] = clips.map((clip) => {
    const pass = passFor(clip, list, assets)
    if (!pass) throw complex(t)
    const original = numbered(t, list, pass)
    if (!matches(original, clip, assets) || clip.picture || clip.fadeRange) throw complex(t)
    return { clip, original, pass, start: clip.start, end: stop(clip), fade: 0 }
  })
  const seams: Seam[] = []
  for (let i = 0; i < layers.length - 1; i++) {
    const a = layers[i],
      b = layers[i + 1],
      fade = a.end - b.start
    if (
      fade < 0 ||
      fade !== a.clip.fadeOut ||
      fade !== b.clip.fadeIn ||
      (fade && (a.clip.fadeShape !== 'power' || b.clip.fadeShape !== 'power')) ||
      a.clip.fadeIn + fade > a.clip.length ||
      b.clip.fadeOut + fade > b.clip.length
    )
      throw complex(t)
    a.fade = fade
    a.end = b.start += Math.floor(fade / 2)
    if (a.start >= a.end || b.start >= b.end) throw complex(t)
  }
  for (let i = 0; i < layers.length - 1; i++) {
    const a = layers[i],
      b = layers[i + 1]
    seams.push({
      index: i,
      frame: a.end,
      fade: a.fade,
      from: a.pass,
      to: b.pass,
      min: Math.max(a.start + 1, b.original.start),
      max: Math.min(b.end - 1, stop(a.original)),
    })
  }
  return { layers, seams }
}
function equalGeometry(a: Layer[], b: Layer[]) {
  return (
    a.length === b.length &&
    a.every(
      (v, i) => v.start === b[i].start && v.end === b[i].end && v.fade === b[i].fade && v.pass === b[i].pass,
    )
  )
}
function checkedFade(n: number) {
  if (!Number.isFinite(n) || n < 0 || n > 48000) throw Error('Use a crossfade between 0 and 48,000 frames.')
  return Math.round(n)
}
function editLayers(
  track: Track,
  group: string,
  layout: CompLayout,
  action: Exclude<CompAction, { kind: 'choose' }>,
) {
  const { layers, seams } = layout,
    fade = checkedFade(action.fade)
  if (action.kind === 'seam') {
    const seam = seams[action.index]
    if (!seam || !Number.isSafeInteger(action.frame) || action.frame < seam.min || action.frame > seam.max)
      throw Error('The seam would exceed the available handles on ' + track.name + '.')
    const changed = layers.map((v) => ({ ...v }))
    changed[action.index].end = changed[action.index + 1].start = action.frame
    changed[action.index].fade = fade
    return changed
  }
  const { start, end } = action.range
  const original = numbered(track, passes(track, group), action.pass)
  if (start < original.start || end > stop(original))
    throw Error(track.name + ' · take ' + action.pass + ' does not cover the entire swipe.')
  if (start < layers[0].start || end > layers[layers.length - 1].end)
    throw Error(
      'The active take on ' +
        track.name +
        ' is shorter than this swipe. Select a complete pass or use Comp range.',
    )
  const before = layers
    .filter((c) => c.start < start)
    .map((c) => (c.end < start ? { ...c } : { ...c, end: start, fade }))
  const after = layers.filter((c) => c.end > end).map((c) => ({ ...c, start: Math.max(c.start, end) }))
  const patch: Layer = {
    start,
    end,
    clip: original,
    original,
    pass: action.pass,
    fade: after.length ? fade : 0,
  }
  const left = before.at(-1),
    right = after[0]
  // Merge a repeated choice only when it is the same dry material.
  const same = (v: Layer) =>
    v.pass === action.pass && v.clip.gainDb === original.gainDb && !v.clip.automation && !original.automation
  if (left && same(left)) {
    patch.start = left.start
    before.pop()
  }
  if (right && same(right)) {
    patch.end = right.end
    patch.fade = right.fade
    after.shift()
  }
  return [...before, patch, ...after]
}
function materialize(
  layers: Layer[],
  track: Track,
  group: string,
  map: TempoMap,
  assets: Assets,
  focusAt: number,
) {
  const pieces: AudioClip[] = []
  let focus = ''
  for (let i = 0; i < layers.length; i++) {
    const item = layers[i],
      previous = layers[i - 1]
    const fadeIn = previous?.fade ?? 0,
      fadeOut = item.fade
    const start = item.start - Math.floor(fadeIn / 2),
      end = item.end + Math.ceil(fadeOut / 2)
    const source = item.clip
    // Slicing the current piece preserves adjustments to gain, automation,
    // channels and source geometry. Never borrow audio from another pass.
    if (start < item.original.start || end > stop(item.original))
      throw Error('Short handle on ' + track.name + '.')
    const part = sliceClip(source, { start, end }, map, assets, true) as AudioClip
    const outerIn = !i && part.fadeIn,
      outerOut = i === layers.length - 1 && part.fadeOut
    if ((outerIn || outerOut) && (fadeIn || fadeOut) && part.fadeShape !== 'power') throw complex(track)
    if (i) part.fadeIn = fadeIn
    if (i < layers.length - 1) part.fadeOut = fadeOut
    if (fadeIn || fadeOut) part.fadeShape = 'power'
    if (part.fadeIn + part.fadeOut > part.length) throw complex(track)
    delete part.fadeRange
    delete part.group
    part.name = 'Comp · ' + source.name.replace(/^Comp · /, '')
    part.take = { group, index: 0, pass: item.pass, rating: source.take!.rating }
    part.muted = false
    if (item.start <= focusAt && focusAt < item.end) focus = part.id
    pieces.push(part)
  }
  const clips: Clip[] = []
  for (const c of track.clips) {
    if (!inStack(c, group)) clips.push(c)
    else if (c.take!.index) clips.push(c.muted ? c : { ...c, muted: true })
  }
  clips.push(...pieces)
  return { clips, focus: focus || pieces[0].id }
}
function editableCopy(t: Track, group: string) {
  return { ...t, clips: t.clips.map((c) => (inStack(c, group) ? { ...c } : c)) }
}
function ensureMedia(track: Track, clip: AudioClip, assets: Assets, sources?: Sources) {
  if (!assets[clip.assetId] || (sources && !sources[clip.assetId]))
    throw Error('Relink the recording for ' + track.name + ' before editing the group.')
}
/** Resolve every member and every cut before mutation. The caller owns
 * one immutable transaction for the entire gesture. */
export function planComp(
  song: Song,
  trackId: string,
  clipId: string,
  action: CompAction,
  assets: Assets,
  sources?: Sources,
): CompEdit {
  const lead = song.tracks.find((t) => t.id === trackId),
    clip = lead?.clips.find((c) => c.id === clipId)
  if (!lead || clip?.kind !== 'audio' || !clip.take) throw Error('Select a recorded pass first.')
  const { group } = clip.take
  const linked = takeTracks(song, group)
  for (const t of linked) {
    checkEditTrack(t)
    if (!t.clips.some((c) => inStack(c, group)))
      throw Error('Switch ' + t.name + ' back to the recorded playlist before editing the group.')
    for (const c of active(t, group)) ensureMedia(t, c, assets, sources)
    if (action.kind !== 'seam' && action.pass)
      ensureMedia(t, numbered(t, passes(t, group), action.pass), assets, sources)
  }
  const result: CompEdit = { tracks: [], focus: '' }
  if (action.kind === 'range' || action.kind === 'swipe') {
    const { start, end } = action.range
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start)
      throw Error('Choose a nonempty take interval.')
    result.range = action.range
  }
  if (action.kind === 'choose' || action.kind === 'range') {
    let shape: string | undefined
    for (const t of linked) {
      const copy = editableCopy(t, group)
      const selected = action.pass
        ? numbered(t, passes(t, group), action.pass)
        : t.clips.find((c): c is AudioClip => inStack(c, group) && c.take!.index === 0)
      if (!selected)
        throw Error(t.name + ' has no edited comp. Choose a numbered pass or adjust the microphone links.')
      let focus = selected.id
      if (action.kind === 'range') {
        const source = numbered(t, passes(t, group), action.pass)
        if (linked.length > 1 && (source.start > action.range.start || stop(source) < action.range.end))
          throw Error(t.name + ' · take ' + action.pass + ' does not cover the selected range.')
        focus = compSelection(song, copy, source, action.range, checkedFade(action.fade), assets)
      } else selectPass(copy, selected)
      const parts = active(copy, group)
      for (const p of parts) ensureMedia(t, p, assets, sources)
      const key = JSON.stringify(
        parts.map((p) => [p.start, p.length, p.fadeIn, p.fadeOut, p.fadeShape, p.fadeRange]),
      )
      if (shape !== undefined && shape !== key)
        throw Error(
          'The take boundaries on ' + t.name + ' differ. Realign the takes or adjust the microphone links.',
        )
      shape = key
      result.tracks.push({ id: t.id, focus, clips: copy.clips })
    }
  } else {
    const map = new TempoMap(song.tempo)
    const original = compLayout(lead, group, assets)
    const edits = linked.map((track) => {
      const layout = track === lead ? original : compLayout(track, group, assets)
      if (!equalGeometry(original.layers, layout.layers))
        throw Error(
          'The active passes or cuts on ' + track.name + ' differ. Choose the same complete take first.',
        )
      return { track, layers: editLayers(track, group, layout, action) }
    })
    const main = edits.find((v) => v.track.id === trackId)!
    for (const edit of edits)
      if (!equalGeometry(main.layers, edit.layers))
        throw Error('The new cuts on ' + edit.track.name + ' would differ. Check clip gain and automation.')
    for (let i = 0; i < main.layers.length - 1; i++) {
      let length = main.layers[i].fade
      for (const { layers } of edits) {
        const a = layers[i],
          b = layers[i + 1]
        length = Math.min(
          length,
          a.end - a.start,
          b.end - b.start,
          2 * (stop(a.original) - a.end),
          2 * (b.start - b.original.start) + 1,
        )
      }
      for (const edit of edits) edit.layers[i].fade = Math.max(0, length)
    }
    for (const { track, layers } of edits) {
      const at = action.kind === 'seam' ? action.frame : action.range.start
      result.tracks.push({ id: track.id, ...materialize(layers, track, group, map, assets, at) })
    }
  }
  const selected = result.tracks.find((v) => v.id === trackId)!
  if (clip.take.index === 0 && !selected.clips.some((c) => c.id === clipId)) {
    const retained = selected.clips.find((c) => c.id === selected.focus)!
    retained.id = selected.focus = clipId
  }
  result.focus = selected.focus
  return result
}

export function applyComp(song: Song, edit: CompEdit) {
  const rows = edit.tracks.map((change) => {
    const track = song.tracks.find((t) => t.id === change.id)
    if (!track) throw Error('A linked microphone was removed.')
    checkEditTrack(track)
    return { track, change }
  })
  for (const { track, change } of rows) track.clips = change.clips
}
