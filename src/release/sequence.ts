import { audioClip, extent, newTrack, songTemplate } from '../domain'
import { sameRenderState } from '../engine/edits'
import { RATE, type Asset, type Project, type Revision, type Song } from '../model'
import { defaults, planDelivery, safeName, type Delivery } from '../media/delivery'
import type { Master, Release } from './state'

export type Index = { item: Master; start: number; end: number; overlap: number }
export type Programme = { song: Song; index: Index[]; length: number }
export function freshRelease(source: Song): Release {
  return { title: source.name.slice(0, 160), artist: '', items: [] }
}
export function statusOf(item: Master, project: Project) {
  const link = item.link
  if (!link) return 'Audio file'
  if (project.id !== link.project) return 'Check source'
  if (link.revision === project.head) return 'Current'
  const saved = project.revisions.find((v) => v.id === link.revision)
  const current = project.revisions.find((v) => v.id === project.head)
  if (!saved || !current) return 'Source version unavailable'
  // A longer picture can extend a print with untouched audio tracks.
  return sameRenderState(saved.song, current.song) && extent(saved.song) === extent(current.song)
    ? 'Mix unchanged'
    : 'New mix available'
}

/** Approved renders live in a dedicated graph. Changing the currently open
 * mix, its solos or its master inserts cannot change the album being delivered. */
export function sequence(release: Release, assets: Record<string, Asset>): Programme {
  if (!release.items.length) throw Error('Add a song or a printed master first.')
  const song = songTemplate(release.title || 'Release')
  const index: Index[] = []
  let cursor = 0,
    previousLength = 0,
    previousIn = 0
  for (const [i, item] of release.items.entries()) {
    const asset = assets[item.assetId]
    if (!asset || asset.channels < 1 || asset.channels > 2 || asset.incomplete)
      throw Error('Check the approved audio for “' + item.title + '”.')
    const spacing = i === 0 ? 0 : item.spacing
    const start = cursor + spacing
    const overlap = Math.max(0, -spacing)
    const length = Math.round((asset.frames * RATE) / asset.rate)
    if (length <= overlap || overlap + previousIn > previousLength || (overlap && overlap >= previousLength))
      throw Error(
        'Shorten the overlap before “' +
          item.title +
          '”. Adjacent crossfades cannot meet beyond a song boundary.',
      )
    if (!Number.isSafeInteger(start) || start < 0 || start + length > 1e12 || length < 1)
      throw Error('Choose a shorter or non-empty programme.')
    const track = newTrack('audio', item.title || 'Song ' + (i + 1), i)
    track.id = 'master-' + item.id
    const clip = audioClip(asset, start)
    clip.id = 'print-' + item.id
    clip.gainDb = item.gainDb
    clip.fadeIn = overlap
    clip.fadeShape = 'power'
    if (overlap) song.tracks[i - 1].clips[0].fadeOut = overlap
    track.clips = [clip]
    song.tracks.push(track)
    song.markers.push({ id: item.id, frame: start, name: track.name })
    cursor = start + length
    previousLength = length
    previousIn = overlap
    index.push({ item, start, end: cursor, overlap })
  }
  song.loop = { start: 0, end: cursor }
  return { song, index, length: cursor }
}

export type Format = { bits: 16 | 24 | 32; rate: number; split: boolean; dither: boolean }
export function delivery(release: Release, programme: Programme, format: Format) {
  const { song } = programme
  if (!release.title.trim() || release.items.some((t) => !t.title.trim()))
    throw Error('Add a title for the release and each song.')
  const settings = {
    ...defaults,
    format: 'wav' as const,
    bits: format.bits,
    rate: format.rate,
    dither: format.bits !== 32 && format.dither,
    bwf: true,
  }
  const task: Delivery = {
    mode: format.split && programme.index.length > 1 ? 'markers' : 'mix',
    span: 'full',
    range: { start: 0, end: extent(song) },
    ids: [],
    name: release.title,
    title: release.title,
    artist: release.artist,
    cue: !format.split,
    tails: false,
    album: release.title,
    embedMarkers: true,
  }
  const plan = planDelivery(song, task, settings)
  if (format.split) {
    for (const [i, file] of plan.files.entries()) {
      const t = release.items[i]
      file.options.artist = t.artist || release.artist
      file.options.title = t.title
    }
  } else if (plan.cue) {
    // All labels are local text. Strip quotation marks and path/control
    // characters before creating CUE commands. Audio positions stay exact.
    let i = 0
    plan.cue = plan.cue.replace(/^ {4}TITLE .+$/gm, (line) => {
      const artist = release.items[i++].artist.trim()
      return artist ? line + '\r\n    PERFORMER "' + safeName(artist) + '"' : line
    })
  }
  return { plan, settings }
}

export function printLink(project: Project, revision: Revision, origin: 'file' | 'session' | 'recent') {
  return {
    project: project.id,
    revision: revision.id,
    title: revision.song.name.slice(0, 160),
    portable: origin === 'file',
    ...(origin === 'session' && { session: true as const }),
    tempo: revision.song.tempo,
    meters: revision.song.meters,
  }
}
export function accept(release: Release, item: Master, replacing?: string) {
  if (!replacing) return { ...release, items: [...release.items, item] }
  const index = release.items.findIndex((t) => t.id === replacing)
  if (index < 0) throw Error('The original song has moved. Check the release and try again.')
  const old = release.items[index]
  if (!old.link || old.link.project !== item.link?.project)
    throw Error('This revision is from a different project.')
  const items = release.items.slice()
  items[index] = {
    ...item,
    id: old.id,
    title: old.title,
    artist: old.artist,
    spacing: old.spacing,
    gainDb: old.gainDb,
  }
  return { ...release, items }
}
