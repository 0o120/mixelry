import { id } from './domain'
import { copyMidiHidden } from './midi-window'
import type { Clip, MidiClip, Pattern, Track } from './model'

/** Store inactive takes as clip lists. Swapping never copies PCM, changes
 * routing or materializes the source files a second time. */
export function switchPlaylist(t: Track, index: number, action: 'new' | 'duplicate' | 'switch') {
  if (t.locked || t.frozen || !['audio', 'instrument'].includes(t.kind))
    throw Error('Unlock or unfreeze a source track before changing its playlist.')
  const inactive = (t.playlists ??= [])
  if (action === 'switch' && (!Number.isInteger(index) || index < 0 || index >= inactive.length))
    throw Error('Choose an existing playlist.')
  const next =
    action === 'switch'
      ? inactive.splice(index, 1)[0]
      : {
          id: id(),
          name: 'Playlist ' + (inactive.length + 2),
          clips: action === 'duplicate' ? copyClips(t.clips) : [],
        }
  inactive.push({ id: t.playlistId ?? id(), name: t.playlistName ?? 'Playlist 1', clips: t.clips })
  t.playlistId = next.id
  t.playlistName = next.name
  t.clips = next.clips
}
export function copyClips(clips: Clip[]) {
  const groups = new Map<string, string>()
  return clips.map((c) => {
    const copy = { ...c, id: id() }
    delete copy.group
    if (copy.kind === 'audio' && copy.take) {
      const old = copy.take.group
      if (!groups.has(old)) groups.set(old, id())
      copy.take = { ...copy.take, group: groups.get(old)! }
    }
    return copy
  })
}
export function switchPattern(c: MidiClip, index: number, action: 'new' | 'duplicate' | 'switch') {
  const choices = (c.variations ??= [])
  if (action === 'switch' && !choices[index]) throw Error('Choose an existing pattern.')
  const next: Pattern =
    action === 'switch'
      ? choices.splice(index, 1)[0]
      : {
          name: 'Pattern ' + (choices.length + 2),
          notes: action === 'duplicate' ? c.notes.map((n) => ({ ...n, id: id() })) : [],
          controllers: action === 'duplicate' ? c.controllers.map((e) => ({ ...e })) : [],
        }
  const window = c.midiWindow
  if (action === 'duplicate' && window?.active) {
    const ids = new Map(c.notes.map((n, i) => [n.id, next.notes[i].id]))
    next.midiHidden = copyMidiHidden(window.active, ids, id)
  }
  choices.push({
    name: c.patternName ?? 'Pattern 1',
    notes: c.notes,
    controllers: c.controllers,
    ...(window?.active ? { midiHidden: window.active } : {}),
  })
  if (window)
    c.midiWindow = {
      before: window.before,
      after: window.after,
      ...(next.midiHidden ? { active: next.midiHidden } : {}),
    }
  c.notes = next.notes
  c.controllers = next.controllers
  c.patternName = next.name
}
export function removeCurrentPattern(c: MidiClip) {
  if (!c.variations?.length) throw Error('Keep one pattern in the part.')
  switchPattern(c, c.variations.length - 1, 'switch')
  c.variations.pop()
}
