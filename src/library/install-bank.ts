import { midiClip, newTrack } from '../domain'
import type { Song } from '../model'
import type { Studio } from '../studio'
import { creditFor, padSampler, sampleCount, type Bank, type Hit } from './banks'
import { catalog, collect } from './catalog'

/** Installation is a single edit. No MIDI events, implicit playback or
 * timeline clips are created when the user only collects media. */
export function applyKit(song: Song, bank: Bank, at?: number, single?: Hit) {
  const credit = creditFor(bank.key)
  const entries = single ? [single] : bank.hits
  collect(
    song,
    entries.map((hit) => hit.file.asset.id),
    credit.name,
    credit.license,
  )
  for (const hit of entries) {
    const item = catalog(song, hit.file.asset.id)
    item.tags ??= [...hit.tags]
  }
  if (at === undefined) return
  if (single || bank.hits.length !== sampleCount(bank.key))
    throw new Error('Prepare all drum pads before mapping this kit.')
  const track = newTrack('instrument', credit.name, song.tracks.length)
  track.instrument = padSampler(bank)
  track.notes = [credit.origin, credit.license].join('\n')
  track.clips.push(midiClip(song, Math.max(0, Math.round(at)), credit.name))
  song.tracks.push(track)
  return { track: track.id, clip: track.clips[0].id }
}

export function installBank(u: Studio, bank: Bank, mode: 'collect' | 'map' | Hit) {
  if (!u.writable()) throw new Error('Open an editable project before adding a kit.')
  if (u.capture.busy || u.midi.recording || u.live.recording)
    throw new Error('Finish recording before installing samples.')
  const single = typeof mode === 'object' ? mode : undefined
  const contents = single ? [single] : bank.hits
  const fresh = contents.map((hit) => hit.file).filter((f) => !u.library.has(f.asset.id))
  const location = mode === 'map' ? u.cursor() : undefined
  let selection: ReturnType<typeof applyKit>
  u.edit(
    mode === 'map' ? 'Create drum track' : single ? 'Collect percussion hit' : 'Collect percussion kit',
    (s) => {
      selection = applyKit(s, bank, location, single)
    },
    fresh,
  )
  if (contents.some((hit) => !u.library.has(hit.file.asset.id)))
    throw new Error('Could not collect the selected samples.')
  if (mode === 'map') {
    if (!selection || !u.song.tracks.some((t) => t.id === selection?.track))
      throw new Error('Could not create the drum track.')
    u.open()
    u.dock = 'piano'
    u.select(selection.track, selection.clip)
    u.alert('16 drum pads ready. Draw hits in the drum grid or play the sampler.')
  }
  return { added: fresh.length, duplicates: contents.length - fresh.length }
}
