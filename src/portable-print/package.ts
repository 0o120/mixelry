import { audioClip, cleanName, head, id, newTrack, songTemplate } from '../domain'
import { RATE, type Asset, type Blobs, type Project, type Revision, type Sources, type Track } from '../model'
import { currentOnly } from '../storage/archive'
import { digestId, finite, integer, record, validateProject } from '../storage/validate'
import { printSong, windowFor } from '../media/window'
import { overview, summary, timingText } from './summary'
import {
  LIMIT_TRACKS,
  sizeFor,
  type Bundle,
  type Capture,
  type Facts,
  type Plan,
  type PrintRevision,
  type Rendered,
} from './types'

const SOURCE = 'print-source-v1-'
const MIX = 'print-mix-v1-'
const missingPair = 'The editable source revision is missing. Ask for the full-history portable file.'
const invalidPair =
  'This print summary does not match its audio and source. Use Versions to inspect the project.'
export function estimate(project: Project, sources: Sources, picks: ReadonlySet<string>): Plan {
  const song = head(project).song
  const options = { format: 'wav', rate: RATE, tail: true } as const
  const { body, frames } = windowFor(printSong(song, options), options, sources)
  if (song.tracks.filter((t) => picks.has(t.id)).length !== picks.size)
    throw Error('The selected channels changed. Review the choice before printing.')
  return { frames, body, count: picks.size + 1, bytes: sizeFor(frames, picks.size + 1) }
}

export function originals(project: Project, blobs: Blobs) {
  const source = currentOnly(project)
  const kept: Blobs = new Map()
  let bytes = 0
  for (const asset of Object.values(source.assets)) {
    const file = blobs.get(asset.id)
    if (!file || asset.size !== file.size)
      throw Error('Missing original ' + asset.name + '. Relink it before packaging.')
    kept.set(asset.id, file)
    bytes += file.size
  }
  return { project: source, blobs: kept, bytes }
}

/** Build an independent two-revision archive. Media hashes and the old
 * source song are shared, but the sender's project is never published to. */
export function assemble(project: Project, blobs: Blobs, result: Rendered, consent = false): Bundle {
  const kept = originals(project, blobs)
  const original = kept.project.revisions[0]
  const song = original.song
  const inventory = overview(song)
  const acknowledged = inventory.affected > 0 || inventory.safe
  if (acknowledged && !consent) throw Error('Review unavailable devices and bypasses before rendering.')
  const { frames, body, latency, truePeakDb, lufs } = result
  sizeFor(frames, result.outputs.length)
  const key = id()
  const source: Revision = {
    ...original,
    id: SOURCE + key,
    parent: null,
    branch: 'Editable source',
    label: 'Original devices',
    snapshot: 'Editable source',
  }
  const playback = songTemplate(cleanName(song.name) + ' · Prints')
  Object.assign(playback, {
    tempo: song.tempo,
    meters: song.meters,
    keys: song.keys,
    chords: song.chords,
    loop: song.loop,
  })
  const outputs: Capture[] = []
  const trackIds = new Map<string, string>()
  const files = kept.blobs
  const assets = kept.project.assets
  for (const [i, item] of result.outputs.entries()) {
    const { blob, ...capture } = item
    const detail = inventory.byId.get(item.source)
    if (!detail || blob.size !== 56 + frames * 8) throw Error('A printed channel is missing or incomplete.')
    const name = i === 0 ? 'Full mix' : cleanName(detail.track.name) + ' · ' + detail.role
    const asset: Asset = assets[item.assetId] ?? {
      id: item.assetId,
      name: cleanName(name) + '.wav',
      size: blob.size,
      bits: 32,
      codec: 'WAV float',
      channels: 2,
      rate: RATE,
      frames,
    }
    if (!files.has(asset.id)) {
      assets[asset.id] = asset
      files.set(asset.id, blob)
    }
    const printed = newTrack('audio', name, i)
    printed.color = detail.track.color
    printed.muted = i !== 0
    printed.clips = [{ ...audioClip(asset), name }]
    printed.notes = [
      i === 0
        ? 'Complete processed stereo mix. Play this track alone.'
        : 'Post-fader inspection print. Audition separately to avoid doubled audio.',
      'Stereo Float32 at 48 kHz · sample 0 · ' + frames + ' samples',
      timingText(item),
      summary(detail),
    ]
      .join('\n')
      .slice(0, 32768)
    playback.tracks.push(printed)
    trackIds.set(item.source, printed.id)
    outputs.push(capture)
  }
  // Region-group scope is part of the edit. Never turn an omitted track
  // into a marker that could accidentally edit the whole print arrangement.
  playback.markers = song.markers.flatMap((m) => {
    if (!m.trackIds) return [m]
    return m.trackIds.every((k) => trackIds.has(k))
      ? [{ ...m, trackIds: m.trackIds.map((k) => trackIds.get(k)!) }]
      : []
  })
  playback.notes = [
    'Portable prints · Only the full mix is active. Other channels are muted and may overlap buses or returns.',
    'Use Portable prints to audition each file or work on an editable source copy.',
    'Choose Download full history to keep both the original setup and your changes.',
    acknowledged ? 'Some devices were unavailable or in safe mode when these prints were created.' : '',
    'All prints start at sample zero and include ' +
      (frames - body) +
      ' tail samples. Graph latency of ' +
      latency +
      ' samples was compensated.',
  ]
    .filter(Boolean)
    .join('\n')
  const portablePrint: Facts = {
    version: 1,
    acknowledged,
    frames,
    body,
    latency,
    outputs,
    ...(lufs === undefined ? {} : { lufs }),
    ...(truePeakDb === undefined ? {} : { truePeakDb }),
  }
  const rendered: PrintRevision = {
    id: MIX + key,
    parent: source.id,
    time: Date.now(),
    label: 'Portable prints',
    snapshot: 'Ready to play',
    branch: 'Prints',
    song: playback,
    note: playback.notes,
    portablePrint,
  }
  const output: Project = {
    ...kept.project,
    id: id(),
    head: rendered.id,
    revisions: [source, rendered],
    assets,
  }
  validateProject(output)
  if (!validFacts(rendered, source, output.assets)) throw Error(invalidPair)
  return { source, rendered, project: output, blobs: files }
}

function neutral(track: Track) {
  return (
    track.gainDb === 0 &&
    !track.trimDb &&
    !track.polarity &&
    track.pan === 0 &&
    (track.width ?? 1) === 1 &&
    !track.panLaw &&
    (!track.panMode || track.panMode === 'balance') &&
    !track.effects.length &&
    !track.sends.length &&
    !track.automation.length &&
    !track.macros?.length &&
    !track.solo &&
    !track.instrument &&
    !track.midiInput
  )
}

// Extension fields in older projects are passive JSON. Treat all of them
// as untrusted and require a match to validated tracks, assets and IDs.
function validFacts(
  rendered: Revision,
  source: Revision,
  assets: Project['assets'],
): rendered is PrintRevision {
  const value = (rendered as Partial<PrintRevision>).portablePrint
  const master = rendered.song.master
  if (
    !value ||
    !record(value) ||
    value.version !== 1 ||
    typeof value.acknowledged !== 'boolean' ||
    !integer(value.frames, 1) ||
    !integer(value.body, 1, value.frames) ||
    !integer(value.latency) ||
    (value.truePeakDb !== undefined && !finite(value.truePeakDb, -1000, 1000)) ||
    (value.lufs !== undefined && !finite(value.lufs, -1000, 1000)) ||
    !Array.isArray(value.outputs) ||
    !value.outputs.length ||
    value.outputs.length > LIMIT_TRACKS + 1 ||
    value.outputs.length !== rendered.song.tracks.length ||
    !neutral(master) ||
    master.clips.length ||
    master.muted ||
    rendered.song.vcas?.length
  )
    return false
  const known = new Set([source.song.master.id, ...source.song.tracks.map((t) => t.id)])
  return value.outputs.every((part, i) => {
    if (
      !record(part) ||
      !known.delete(part.source) ||
      (i === 0) !== (part.source === 'master') ||
      !digestId(part.assetId) ||
      !integer(part.delay, 0, value.latency) ||
      !integer(part.over, 0, value.frames) ||
      !finite(part.peak, 0, 3.403e38) ||
      !integer(part.first, -1, value.frames - 1) ||
      part.over > 0 !== part.peak > 1 ||
      part.first >= 0 !== part.peak > 1e-6 ||
      !(
        (part.first === -1 && part.end === 0) ||
        (integer(part.first, 0, value.frames - 1) && integer(part.end, part.first + 1, value.frames))
      )
    )
      return false
    const asset = assets[part.assetId]
    const track = rendered.song.tracks[i]
    const clip = track.clips[0]
    return (
      asset &&
      asset.rate === RATE &&
      asset.channels === 2 &&
      asset.frames === value.frames &&
      asset.size === 56 + 8 * value.frames &&
      track.kind === 'audio' &&
      neutral(track) &&
      track.output === 'master' &&
      track.muted === (i !== 0) &&
      track.clips.length === 1 &&
      clip.kind === 'audio' &&
      clip.assetId === asset.id &&
      clip.start === 0 &&
      clip.length === value.frames &&
      clip.offset === 0 &&
      !clip.gainDb &&
      !clip.fadeIn &&
      !clip.fadeOut &&
      !clip.muted &&
      !clip.reverse &&
      !clip.warp?.length &&
      !clip.automation?.length &&
      clip.channel === undefined &&
      clip.channelRight === undefined &&
      clip.speed === 1
    )
  })
}

export function recover(project: Project, blobs: Blobs): { bundle?: Bundle; error?: string } {
  const revisions = new Map(project.revisions.map((r) => [r.id, r]))
  let current: Revision | undefined = head(project)
  const visited = new Set<string>()
  while (current && !visited.has(current.id)) {
    visited.add(current.id)
    if (current.id.startsWith(MIX)) {
      const source = current.parent && revisions.get(current.parent)
      if (!source) return { error: missingPair }
      if (source.id !== SOURCE + current.id.slice(MIX.length) || !validFacts(current, source, project.assets))
        return { error: invalidPair }
      return { bundle: { project, blobs, source, rendered: current } }
    }
    current = current.parent ? revisions.get(current.parent) : undefined
  }
  return {}
}

/** Copy the original as its own project. The live recipient project,
 * its print tracks and every later revision stay intact under their ID. */
export function sourceCopy(bundle: Bundle) {
  const archive = originals({ ...bundle.project, head: bundle.source.id }, bundle.blobs)
  const revision = {
    ...archive.project.revisions[0],
    id: id(),
    label: 'Restored source copy',
    branch: 'Restored source',
    parent: null,
  }
  const copy: Project = { ...archive.project, id: id(), head: revision.id, revisions: [revision] }
  validateProject(copy)
  return copy
}
