import { readMidi, placeMidi } from './smf'
import type { Studio } from './studio'
import type { Job } from './model'
/** Signature-based entry point for authoring formats outside audio decode. */
export async function importSpecial(
  u: Studio,
  files: File[],
  start: number,
  _trackId: string | undefined,
  job: Job,
): Promise<boolean> {
  const type = await files[0].slice(0, 4).text()
  job.signal?.throwIfAborted()
  if (type === 'MThd') {
    if (files.length !== 1) throw Error('Open each Standard MIDI File separately to preserve its tempo map.')
    if (files[0].size > 32 * 1024 * 1024)
      throw Error('This MIDI file exceeds 32 MiB. Split the performance into smaller songs.')

    const song = readMidi(new Uint8Array(await files[0].arrayBuffer()))
    job.signal?.throwIfAborted()
    u.open()
    u.edit('Import MIDI', (s) => placeMidi(s, song, start))
    const track = u.song.tracks.at(-1)
    if (track?.kind === 'instrument') {
      u.dock = 'piano'
      u.select(track.id, track.clips[0]?.id)
    }
    return true
  }
  if (await (await import('./media/packs')).importPacks(u, files, start, job)) return true
  return (await import('./media/video')).importPicture(u, files, start, job, _trackId)
}
