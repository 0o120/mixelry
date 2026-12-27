import { newProject, songTemplate, thaw } from './domain'
import { validateProject } from './storage/validate'
import type { Instrument, Song, Track } from './model'

function prepareInstrument(i: Instrument, single: boolean) {
  if (single) delete i.outputs
  if (i.assetId || i.zones?.length) throw Error('Use a portable project for a sample-based instrument.')
  for (const l of i.layers ?? []) prepareInstrument(l, single)
}
export function templateTrack(original: Track, single = true) {
  const t = structuredClone(original)
  thaw(t)
  delete t.playlists
  delete t.playlistName
  delete t.playlistId
  t.clips = []
  t.automation = []
  t.muted = t.solo = t.locked = t.hidden = false
  if (t.instrument) prepareInstrument(t.instrument, single)
  for (const f of t.effects) {
    if (f.assetId) throw Error('A rack with an impulse response needs a portable project.')
    if (single) delete f.sidechain
  }
  if (single) {
    t.output = 'master'
    t.sends = []
    delete t.midiInput
    delete t.group
    delete t.folder
    delete t.faderGroup
  }
  return t
}
export function templateSong(s: Song) {
  const t = songTemplate(s.name)
  t.tempo = [{ ...s.tempo[0], ramp: false }]
  t.meters = [{ ...s.meters[0] }]
  t.keys = s.keys?.filter((k) => k.tick === 0)
  t.tracks = s.tracks.map((t) => templateTrack(t, false))
  t.master = templateTrack(s.master, false)
  return t
}
export function validTemplate(s: Song) {
  try {
    validateProject(newProject(s))
    return true
  } catch {
    return false
  }
}
