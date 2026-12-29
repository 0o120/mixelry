import { findTrack, fx, update } from '../domain'
import { runtimeState } from '../processor-state'
import { safeMode } from '../processors'
import type { Effect, Range, Song, Track } from '../model'
import { VOCAL, voiceSettings, projectTone, type VoiceSettings } from './settings'

export type VocalTarget = { track: string; insert: string }
export function targetFor(track: Track, requested?: string): VocalTarget {
  const existing = track.effects.find((e) => e.type === VOCAL && (!requested || e.id === requested))
  return { track: track.id, insert: existing?.id ?? '' }
}
export function vocalTracks(song: Song) {
  return [...song.tracks, song.master].filter(
    (t) => t.kind === 'audio' || t.effects.some((e) => e.type === VOCAL),
  )
}
export function tuneBlock(song: Song, target: VocalTarget) {
  const t = findTrack(song, target.track)
  if (!t) return 'Choose an audio track.'
  if (t.frozen) return 'Unfreeze this track before tuning it.'
  if (t.locked) return 'Unlock this track before tuning it.'
  if (safeMode(song)) return 'Exit processor safe mode to edit inserts.'
  const e = t.effects.find((f) => f.id === target.insert && f.type === VOCAL)
  if (target.insert && !e) return 'The insert has changed. Choose a track again.'
  if (e?.locked) return 'Unlock this insert in the mixer.'
  if (e && !runtimeState(e)) return 'This insert needs a compatible version of Vocal tune.'
  if (!target.insert && t.effects.some((e) => e.type === VOCAL))
    return 'Choose an existing Vocal tune insert.'
  return ''
}
export function tuneSettings(song: Song, target: VocalTarget, atTick: number) {
  const current = findTrack(song, target.track)?.effects.find((e) => e.id === target.insert)
  const settings = voiceSettings(current)
  if (!current) {
    const key = projectTone(song, atTick)
    if (key) Object.assign(settings.params, key)
  }
  return settings
}
export function newTune() {
  return fx(VOCAL)
}
/** New correction goes before spatial and time effects. Preserve slot ID,
 * routing, parallel group and automation on later edits. */
export function putTune(song: Song, target: VocalTarget, template: Effect, settings: VoiceSettings) {
  const blocked = tuneBlock(song, target)
  if (blocked) throw Error(blocked)
  const t = findTrack(song, target.track)!
  const e = t.effects.find((f) => f.id === target.insert)
  const { params, wet } = voiceSettings(settings)
  if (e) {
    e.enabled = true
    for (const [key, value] of Object.entries(params)) e.params[key] = value
    e.wet = wet
  } else {
    if (template.type !== VOCAL || t.effects.some((e) => e.id === template.id))
      throw Error('Choose a new insert.')
    t.effects.unshift({ ...template, params, wet })
  }
}
export function withoutTune(song: Song, target: VocalTarget, solo: boolean) {
  return update(song, (s) => {
    const t = findTrack(s, target.track)
    if (!t) return
    const e = t.effects.find((f) => f.id === target.insert && f.type === VOCAL)
    if (e) e.enabled = false
    if (solo && t.kind === 'audio') {
      for (const track of s.tracks) track.solo = track.id === t.id
      t.muted = false
    }
  })
}
export function tuneRange(
  track: Track | undefined,
  selected: string | undefined,
  selection?: Range,
): Range | undefined {
  if (!track) return
  if (selection && selection.start >= 0 && selection.end > selection.start) return selection
  const c = track.clips.find((c) => c.id === selected) ?? track.clips.find((c) => !c.muted) ?? track.clips[0]
  if (c) return { start: c.start, end: c.start + c.length }
}
export function setNote(mask: number, index: number) {
  return mask ^ (1 << index) || mask
}
