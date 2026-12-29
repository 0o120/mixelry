import { audioClip, clock, newProject, newTrack, songTemplate } from '../domain'
import type { MediaFile, Asset } from '../model'
import { checkJSON, checkProjectShape, checkRevision } from '../storage/validate'
import { check, LIMIT } from './common'
import type { AafIncoming, AafMedia, AafSequence, LocalAudio } from './types'

const normalize = (name: string) => name.normalize('NFC').toLowerCase()
export function mismatch(media: AafMedia, candidate: Pick<Asset, 'rate' | 'channels' | 'bits' | 'frames'>) {
  if (media.rate && candidate.rate !== media.rate) return 'wrong sample rate'
  if (media.channels && candidate.channels !== media.channels) return 'wrong channel count'
  if (media.frames && candidate.frames !== media.frames) return 'wrong full-file duration'
  if (media.bits && candidate.bits && candidate.bits !== media.bits) return 'wrong bit depth'
  return ''
}

/** Match only a unique visible basename among explicit file selections.
 * A second candidate or a second source with that name needs a user choice. */
export function matchAudio(sources: AafMedia[], local: LocalAudio[], manual: ReadonlyMap<string, string>) {
  const result = new Map<string, LocalAudio>()
  const counts = new Map<string, number>()
  for (const source of sources)
    if (!source.embedded && source.hint) {
      const key = normalize(source.hint)
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
  for (const source of sources) {
    if (source.embedded) continue
    const override = manual.get(source.key)
    const expected = source.hint && normalize(source.hint)
    const pool =
      override !== undefined
        ? local.filter((item) => item.id === override)
        : expected && counts.get(expected) === 1
          ? local.filter((item) => normalize(item.file.name) === expected)
          : []
    if (pool.length === 1 && !mismatch(source, pool[0])) result.set(source.key, pool[0])
  }
  return result
}

export function placementReport(sequence: AafSequence, shift = 0) {
  const { clock: tc } = sequence
  const text = [
    'AAF placement · ' + sequence.name,
    tc
      ? 'Sequence zero · ' + tc.label + ' · ' + tc.rate.toFixed(6) + ' fps' + (tc.drop ? ' · drop frame' : '')
      : 'Sequence timecode not supplied',
    'Project zero offset · ' + (sequence.lead + shift) + ' samples at 48 kHz',
    'Positions and lengths are in project samples. Source offsets and handles use the native audio rate.',
  ]
  for (const warning of sequence.issues)
    text.push(warning.track + ' @ ' + clock(warning.frame + shift) + ' · ' + warning.reason)
  const media = new Map(sequence.media.map((m) => [m.key, m]))
  for (const track of sequence.tracks) {
    text.push(
      '',
      track.name +
        ' · slot ' +
        track.slot +
        ' · ' +
        track.rate +
        ' edit units/s' +
        (track.pan === -1 ? ' · pan left' : track.pan === 1 ? ' · pan right' : ''),
    )
    for (const clip of track.regions) {
      const source = media.get(clip.source)!
      const before = source.rate ? clip.offsetSeconds * source.rate : undefined
      const after =
        source.rate && source.frames && before !== undefined
          ? Math.max(0, source.frames - before - (clip.length * source.rate) / 48000)
          : undefined
      const region =
        before === undefined
          ? 'source ' + clip.offsetSeconds + ' s'
          : 'source ' +
            +before.toFixed(5) +
            ' · head ' +
            +before.toFixed(5) +
            (after === undefined ? '' : ' · tail ' + +after.toFixed(5))
      text.push(
        [
          source.name,
          source.embedded ? 'embedded' : 'linked',
          clock(clip.start + shift),
          'start ' + (clip.start + shift),
          'length ' + clip.length,
          region,
          clip.gainPoints ? clip.gainPoints.length + ' gain points' : clip.gainDb.toFixed(3) + ' dB',
          'fades ' + clip.fadeIn + ' / ' + clip.fadeOut,
          clip.channel === undefined ? '' : 'channel ' + (clip.channel + 1),
        ]
          .filter(Boolean)
          .join(' · '),
      )
    }
  }
  return text.join('\n') + '\n'
}

export function assemble(
  sequence: AafSequence,
  verified: Map<string, MediaFile>,
  atClock: boolean,
): AafIncoming {
  const shift = atClock ? (sequence.clock?.origin ?? 0) - sequence.lead : 0
  check(!atClock || (sequence.clock && shift >= 0), 'Cannot place pre-roll before timecode zero.')
  const song = songTemplate(sequence.name)
  const project = newProject(song)
  const blobs = new Map<string, Blob>(),
    prepared = new Map<string, MediaFile>()
  const material = new Map<string, Asset>()
  const resolved = sequence.media.map((source) => {
    const file = verified.get(source.key)
    check(file, 'A required original is missing.')
    const { asset } = file
    const reason = mismatch(source, asset)
    check(!reason, 'Media mismatch for ' + source.name + ' · ' + reason + '.')
    project.assets[asset.id] = asset
    blobs.set(asset.id, file.blob)
    prepared.set(asset.id, file)
    material.set(source.key, asset)
    return { ...source, rate: asset.rate, channels: asset.channels, frames: asset.frames }
  })
  const tc = sequence.clock
  if (tc || sequence.lead) {
    const name = 'AAF start' + (tc ? ' · ' + tc.label : '')
    song.markers.push({ id: crypto.randomUUID(), name, frame: sequence.lead + shift })
    song.notes = name + (tc ? ' · ' + tc.rate.toFixed(6) + ' fps' + (tc.drop ? ' · drop frame' : '') : '')
  }
  for (const [i, input] of sequence.tracks.entries()) {
    const track = newTrack('audio', input.name, i)
    if (input.pan !== undefined) track.pan = input.pan
    for (const item of input.regions) {
      const asset = material.get(item.source)!
      const exact = item.offsetSeconds * asset.rate
      const offset = Math.abs(exact - Math.round(exact)) < 1e-6 ? Math.round(exact) : exact
      check(
        offset >= 0 &&
          offset < asset.frames &&
          offset + (item.length * asset.rate) / 48000 <= asset.frames + 1 + asset.rate / 48000,
        'The region on ' +
          input.name +
          ' @ ' +
          clock(item.start) +
          ' extends beyond its media. Relink the untrimmed original.',
      )
      check(
        item.start + shift >= 0 && item.start + item.length + shift <= LIMIT.time,
        'An AAF edit exceeds the timeline.',
      )
      const clip = audioClip(asset, item.start + shift)
      clip.offset = offset
      clip.length = item.length
      clip.gainDb = item.gainDb
      if (item.gainPoints)
        clip.automation = [{ param: 'gainDb', points: item.gainPoints.map((p) => ({ ...p })) }]
      if (item.fadeRange) clip.fadeRange = { ...item.fadeRange }
      clip.fadeIn = item.fadeIn
      clip.fadeOut = item.fadeOut
      if (item.power) clip.fadeShape = 'power'
      if (item.channel !== undefined) {
        check(item.channel < asset.channels, 'Unavailable AAF channel.')
        clip.channel = item.channel
      }
      track.clips.push(clip)
    }
    song.tracks.push(track)
  }
  checkJSON(project)
  checkProjectShape(project)
  checkRevision(project.revisions[0], project.assets)
  const checked = { ...sequence, media: resolved }
  const report = placementReport(checked, shift)
  const notices = sequence.issues.map((i) => i.track + ' @ ' + clock(i.frame + shift) + ' · ' + i.reason)
  return { project, blobs, prepared, report, sequence: checked, shift, notices }
}
