import { findClip, findTrack, id } from '../domain'
import { expandMidiRoutes } from '../engine/midi-route'
import type { MidiClip, Song, Track } from '../model'
import { writeMidi } from '../smf'
import {
  intent,
  MAX_LIBRARIES,
  MAX_RULES,
  validTechnique,
  validateRule,
  validateTable,
  type TechniqueMap,
  type TechniqueRule,
} from './state'

function owner(song: Song, track: string) {
  const t = findTrack(song, track)
  if (t?.kind !== 'instrument' || t.locked || t.frozen || !t.instrument)
    throw Error('Choose an unlocked instrument first.')
  return t.instrument
}

export function assignTechnique(song: Song, clipId: string, ids: Iterable<string>, name?: string) {
  const ref = findClip(song, clipId)
  if (ref?.clip.kind !== 'midi') throw Error('Choose a MIDI part.')
  owner(song, ref.track.id)
  if (name !== undefined && !validTechnique(name))
    throw Error('Enter a technique name of up to 64 characters.')
  const selected = new Set(ids)
  if (!selected.size) throw Error('Select one or more notes first.')
  for (const n of ref.clip.notes)
    if (selected.delete(n.id)) {
      if (name === undefined) delete n.technique
      else n.technique = name.trim()
    }
  if (selected.size) throw Error('Some selected notes no longer exist. Select the notes again.')
}

export function addLibrary(song: Song, track: string, name: string) {
  if (!validTechnique(name)) throw Error('Enter a library name of up to 64 characters.')
  const instrument = owner(song, track)
  const table: TechniqueMap = (instrument.techniques ??= { libraries: [] })
  if (table.libraries.length >= MAX_LIBRARIES) throw Error('Remove an unused articulation library first.')
  if (table.libraries.some((lib) => intent(lib.name) === intent(name)))
    throw Error('Choose a distinct library name.')
  const key = id()
  table.libraries.push({ id: key, name: name.trim(), rules: [] })
  table.active = key
  return key
}
export function selectLibrary(song: Song, track: string, key: string) {
  const table = owner(song, track).techniques
  if (!table || (key && !table.libraries.some((l) => l.id === key)))
    throw Error('Select an available library.')
  if (key) table.active = key
  else delete table.active
}
export function removeLibrary(song: Song, track: string) {
  const instrument = owner(song, track),
    table = instrument.techniques
  if (!table?.active) return
  table.libraries = table.libraries.filter((l) => l.id !== table.active)
  delete table.active
  if (!table.libraries.length) delete instrument.techniques
}
export function updateRule(song: Song, track: string, rule: TechniqueRule, remove = false) {
  const table = owner(song, track).techniques
  const library = table?.libraries.find((l) => l.id === table.active)
  if (!table || !library) throw Error('Select or add an active instrument library.')
  const found = library.rules.findIndex((r) => intent(r.name) === intent(rule.name))
  if (remove) {
    if (found >= 0) library.rules.splice(found, 1)
  } else {
    const saved = { ...rule, name: rule.name.trim() }
    validateRule(saved)
    if (found >= 0) library.rules[found] = saved
    else {
      if (library.rules.length >= MAX_RULES) throw Error('A library supports up to 128 named techniques.')
      library.rules.push(saved)
    }
  }
  validateTable(table)
}
/** Comparing the same notes on the same instrument isolates the effects
 * of channel and CC mappings. No key switch is sent by the audition. */
export function techniquePlans(song: Song, target: Track, clip: MidiClip) {
  const solo: Song = {
    ...song,
    tracks: song.tracks.map((t) => ({
      ...t,
      clips: t === target ? [{ ...clip, muted: false }] : [],
      muted: false,
      solo: false,
    })),
  }
  const plain: Song = {
    ...solo,
    tracks: solo.tracks.map((t) => {
      if (!t.instrument?.techniques) return t
      const { techniques: _map, ...instrument } = t.instrument
      return { ...t, instrument }
    }),
  }
  return { plain, solo }
}
export function bakeMidi(song: Song) {
  return writeMidi(expandMidiRoutes(song, 'bake'), 1)
}
