import { clipSelection, id, moveClip, reverseClip } from './domain'
import { TempoMap } from './engine/time'
import { visibleClip, visibleTrack } from './folders'
import type { Project, Range, Song } from './model'
import { preference, remember } from './preferences'
import { splitIntent } from './stretch-actions'
import type { Studio } from './studio'

export const operations = {
  gain: { title: 'Adjust gain', value: -3, min: -48, max: 48, unit: 'dB' },
  level: { title: 'Set gain', value: 0, min: -120, max: 48, unit: 'dB' },
  fade: { title: 'Fade both ends', value: 5, min: 0, max: 60000, unit: 'ms' },
  nudge: { title: 'Move in time', value: 1, min: -2880000, max: 2880000, unit: 'frames' },
  reverse: { title: 'Reverse audio' },
  mute: { title: 'Mute clips' },
  unmute: { title: 'Unmute clips' },
  unlink: { title: 'Unlink copies' },
}
export type EditOp = keyof typeof operations
export type EditStep = { op: EditOp; value?: number }
export type Sequence = { id: string; name: string; scope: 'clips' | 'span' | 'track'; steps: EditStep[] }
export const sequenceId = (s: Sequence) => 'sequence-' + s.id
export const limit = 16
const store = 'commandSequences'
export function actionStep(op: EditOp): EditStep {
  const spec = operations[op]
  return 'value' in spec ? { op, value: spec.value } : { op }
}
function validStep(step: EditStep) {
  if (!step || typeof step.op !== 'string' || !Object.hasOwn(operations, step.op)) return false
  const spec = operations[step.op]
  if (!('value' in spec)) return step.value === undefined
  const n = step.value
  return (
    typeof n === 'number' &&
    Number.isFinite(n) &&
    n >= spec.min &&
    n <= spec.max &&
    (step.op !== 'nudge' || Number.isInteger(n))
  )
}
export function validSequence(s: Sequence) {
  return (
    !!s &&
    typeof s.name === 'string' &&
    s.name.length <= 72 &&
    !!s.name.trim() &&
    typeof s.id === 'string' &&
    /^[a-z0-9-]{1,64}$/i.test(s.id) &&
    ['clips', 'span', 'track'].includes(s.scope) &&
    Array.isArray(s.steps) &&
    s.steps.length >= 1 &&
    s.steps.length <= limit &&
    s.steps.every(validStep)
  )
}

let sequences = preference<Sequence[]>(
  store,
  [],
  (v) => v.length <= 48 && v.every(validSequence) && new Set(v.map((s) => s.id)).size === v.length,
)
export const getSequences = () => sequences
export function saveSequences(items: Sequence[]) {
  if (items.length > 48) throw Error('Remove a sequence before adding another.')
  if (!items.every(validSequence)) throw Error('Give the sequence a name and at least one valid operation.')
  if (!remember(store, items)) throw Error('This browser could not save the command sequence.')
  sequences = items
}
export function freshSequence(): Sequence {
  const used = new Set(sequences.map((s) => s.name))
  let name = 'Soften phrase',
    i = 1
  while (used.has(name)) name = 'Soften phrase ' + ++i
  return { id: id(), name, scope: 'span', steps: [actionStep('gain'), actionStep('fade')] }
}

export type EditContext = { selected: string[]; trackId: string; range?: Range }

/** Only the selected clip bodies or their exact overlap with a range may be
 * edited. Every operation below is synchronous inside one immutable edit. */
export function sequenceScope(song: Song, s: Sequence, context: EditContext) {
  if (!validSequence(s)) throw Error('Choose a name and at least one valid operation.')
  const range = s.scope === 'clips' ? undefined : context.range
  if (s.scope !== 'clips' && (!range || range.start < 0 || range.start >= range.end))
    throw Error('Drag across the ruler to select the time to edit.')
  const selected =
    s.scope === 'track'
      ? (song.tracks
          .find((t) => t.id === context.trackId)
          ?.clips.filter(visibleClip)
          .map((c) => c.id) ?? [])
      : context.selected
  const entries = clipSelection(song, selected)
  if (!entries.length || entries.length !== new Set(selected).size)
    throw Error('Select the audio clips to edit first.')
  const picks = entries.filter(
    ({ clip }) => !range || (clip.start < range.end && clip.start + clip.length > range.start),
  )
  if (!picks.length) throw Error('The selected time does not overlap the target clips.')
  const changesLinks = s.steps.some((k) => ['gain', 'level', 'reverse'].includes(k.op))
  const allGroups = new Set<string>()
  let cuts = 0
  for (const { clip, track } of picks) {
    if (track.locked || track.frozen || !visibleTrack(song, track) || !visibleClip(clip))
      throw Error('Show, unlock or unfreeze ' + track.name + ' before editing.')
    if (clip.kind !== 'audio' || clip.picture)
      throw Error('Choose audio without linked picture. Check ' + track.name + '.')
    const cut = range ? Number(clip.start < range.start) + Number(clip.start + clip.length > range.end) : 0
    cuts += cut
    if (!cut && clip.group && changesLinks && !s.steps.some((k) => k.op === 'unlink'))
      allGroups.add(clip.group)
    if (clip.take && s.steps.some((k) => k.op === 'mute' || k.op === 'unmute' || k.op === 'nudge'))
      throw Error('Finish take editing before muting or moving a pass with a sequence.')
  }
  if (allGroups.size) {
    const chosen = new Set(picks.map((p) => p.clip.id))
    for (const t of song.tracks)
      for (const list of [t, ...(t.playlists ?? [])])
        for (const c of list.clips)
          if (c.group && allGroups.has(c.group) && !chosen.has(c.id))
            throw Error('A linked copy is outside this selection. Select it too or include Unlink copies.')
  }
  return {
    ids: picks.map((p) => p.clip.id),
    tracks: [...new Set(picks.map((p) => p.track.name))],
    range,
    cuts,
  }
}

export function applySequence(song: Song, assets: Project['assets'], s: Sequence, context: EditContext) {
  const { ids, range } = sequenceScope(song, s, context)
  let focus = ids
  if (range) {
    // Split at the right boundary first so the focused left piece retains
    // its identity. The second split selects only newly isolated interiors.
    splitIntent(song, ids, range.end)?.apply(song, assets)
    const leading = splitIntent(song, ids, range.start)
    if (leading) {
      leading.apply(song, assets)
      focus = ids.map((key) => leading.descendants.get(key) ?? key)
    }
  }
  const chosen = clipSelection(song, focus)
  if (chosen.length !== focus.length) throw Error('Clip selection changed. Try the edit again.')
  const tempo = new TempoMap(song.tempo)
  for (const { clip } of chosen) {
    if (clip.kind !== 'audio') throw Error('An audio clip is required.')
    for (const step of s.steps) {
      const value = step.value ?? 0
      switch (step.op) {
        case 'gain':
        case 'level': {
          const gain = step.op === 'gain' ? clip.gainDb + value : value
          if (gain < -120 || gain > 48) throw Error('Edit exceeds the clip gain range on ' + clip.name + '.')
          clip.gainDb = gain
          break
        }
        case 'fade': {
          const frames = Math.min(Math.floor(clip.length / 2), Math.round((value * song.rate) / 1000))
          delete clip.fadeRange
          clip.fadeIn = clip.fadeOut = frames
          clip.fadeShape = 'smooth'
          break
        }
        case 'nudge':
          if (clip.start + value < 0 || clip.start + clip.length + value > 1e12)
            throw Error('The move would cross the project boundary.')
          moveClip(clip, clip.start + value, tempo)
          break
        case 'reverse':
          reverseClip(clip)
          break
        case 'mute':
          clip.muted = true
          break
        case 'unmute':
          clip.muted = false
          break
        case 'unlink':
          delete clip.group
          break
      }
    }
  }
  return focus
}

export function runSequence(u: Studio, s: Sequence) {
  if (u.timingLocked || u.stretches.busy || u.writer.active || u.editing)
    throw Error('Finish the current edit, recording or preview before running a sequence.')
  if (!u.writable()) return
  const before = u.project.head
  let focus: string[] = []
  u.edit(s.name, (song) => {
    focus = applySequence(song, u.project.assets, s, u)
  })
  if (before !== u.project.head) {
    u.selected = focus
    u.trackId = clipSelection(u.song, focus)[0].track.id
    u.noteSelection = []
    u.alert(s.name + ' · ' + focus.length + (focus.length === 1 ? ' clip' : ' clips'))
    u.notify()
  }
}
