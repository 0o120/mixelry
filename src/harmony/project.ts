import { findClip, id } from '../domain'
import { printedPart, type Part } from '../groove/project'
import { realizePart } from '../groove/realize'
import { grooveLibrary } from '../groove/state'
import type { Song } from '../model'
import { followPart, percussion } from './resolve'
import { checkChord, MAX_CHORDS, type ChordChange, type Follow } from './state'

export function editChord(song: Song, event: ChordChange, replace = false) {
  checkChord(event)
  const lane = (song.chords ??= [])
  const old = lane.findIndex((c) => c.id === event.id)
  if (replace ? old < 0 : old >= 0) throw Error('The chord selection changed. Select the event again.')
  if (old < 0 && lane.length >= MAX_CHORDS) throw Error('The chord lane is full. Remove a change first.')
  if (lane.some((c) => c.id !== event.id && c.tick === event.tick))
    throw Error('A chord already starts here. Select it to edit or choose a different tick.')
  const item = old < 0 ? { ...event } : { ...lane.splice(old, 1)[0], ...event }
  const next = lane.findIndex((c) => c.tick > item.tick)
  if (next < 0) lane.push(item)
  else lane.splice(next, 0, item)
}
export function removeChord(song: Song, key: string) {
  if (!song.chords) return
  song.chords = song.chords.filter((c) => c.id !== key)
  if (!song.chords.length) delete song.chords
}
export function chordAt(tick: number, from?: ChordChange): ChordChange {
  return {
    id: id(),
    tick,
    root: from?.root ?? 0,
    quality: from?.quality ?? 'major',
    inversion: from?.inversion ?? 0,
  }
}
function editable(song: Song, key: string) {
  const ref = findClip(song, key)
  if (ref?.clip.kind !== 'midi' || ref.track.locked || ref.track.frozen || percussion(ref.track))
    throw Error('Choose an unlocked melodic MIDI part.')
  return ref.clip
}
export function setFollow(song: Song, key: string, follow: Follow) {
  editable(song, key).harmony = { ...follow }
}
export function overrideNotes(song: Song, key: string, ids: string[], value?: number | 'fixed') {
  const clip = editable(song, key)
  const targets = new Set(ids)
  for (const note of clip.notes)
    if (targets.delete(note.id)) {
      if (value === undefined) delete note.harmonyPitch
      else if (value === 'fixed' || (Number.isInteger(value) && value >= 0 && value <= 127))
        note.harmonyPitch = value
      else throw Error('Choose a MIDI pitch from 0 to 127.')
    }
  if (targets.size) throw Error('Print the generated notes first to edit them individually.')
}
export function proposed(song: Song, part: Part) {
  const source = realizePart({ ...part.clip, muted: false }, grooveLibrary(song.grooves))
  const heard = followPart(source, song.chords ?? [], percussion(part.track))
  const written = new Map(part.clip.notes.map((n) => [n.id, n]))
  return source.notes
    .map((n, i) => ({ input: n, written: written.get(n.id), result: heard.notes[i] }))
    .sort((a, b) => a.input.tick - b.input.tick || a.input.pitch - b.input.pitch)
}

export function harmonyPrint(song: Song, part: Part) {
  const source = printedPart(song, part.clip)
  const heard = followPart(source, song.chords ?? [], percussion(part.track))
  const notes = heard.notes.map(({ harmonyPitch: _override, ...note }) => note)
  return { ...heard, notes }
}

/** Keep groove processing and all other tracks in the comparison. Only
 * the link to the chord lane changes between the two plans. */
export function writtenHarmony(song: Song): Song {
  return {
    ...song,
    tracks: song.tracks.map((t) => {
      if (!t.clips.some((c) => c.kind === 'midi' && c.harmony)) return t
      return {
        ...t,
        clips: t.clips.map((c) => {
          if (c.kind !== 'midi' || !c.harmony) return c
          const { harmony: _follow, ...part } = c
          return part
        }),
      }
    }),
  }
}
