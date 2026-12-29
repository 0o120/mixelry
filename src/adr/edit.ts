import { audioClip, cleanName, findTrack, id, newTrack, songTemplate, sourceFrame } from '../domain'
import { RATE, type Asset, type AudioClip, type Song } from '../model'
import type { ExportOptions } from '../media/types'
import { placeTake, type TakePlan } from '../takes'
import { MAX_SPOTS, MAX_TAKES, type AdrLine, type AdrLink, type AdrTake, type Spot } from './state'
import { toBwf } from './timecode'

export function requiredLine(song: Song, key: string) {
  const line = song.adr?.lines.find((item) => item.id === key)
  if (!line) throw Error('Choose an existing dialogue line.')
  return line
}
export function resolveLink(song: Song, item: AdrLink) {
  const track = findTrack(song, item.trackId)
  const clip = track?.clips.find((c) => c.id === item.clipId)
  return track?.kind === 'audio' && clip?.kind === 'audio' && clip.assetId === item.assetId
    ? { track, clip }
    : undefined
}
export function resolveTake(song: Song, line: AdrLine, take: AdrTake) {
  const found = resolveLink(song, take)
  if (!found || found.clip.start !== line.start || found.clip.length > line.end - line.start) return
  return found
}
export function availableTake(song: Song, line: AdrLine) {
  const take = line.takes.find((t) => t.id === line.approved)
  const found = take && resolveTake(song, line, take)
  return found && !found.clip.muted ? found : undefined
}
/** A cut can keep part of an audible take while invalidating approval.
 * One index for the whole sheet avoids a project scan for each take. */
export function dialogueStatus(song: Song) {
  const refs = new Map(
    song.tracks.flatMap((t) => t.clips.map((clip) => [clip.id, { clip, track: t }] as const)),
  )
  const heard = new Set<string>()
  const labels = new Map<string, string>()
  for (const line of song.adr?.lines ?? []) {
    let review = false
    for (const take of line.takes) {
      const ref = refs.get(take.clipId)
      if (
        !ref ||
        ref.track.kind !== 'audio' ||
        ref.track.id !== take.trackId ||
        ref.clip.kind !== 'audio' ||
        ref.clip.assetId !== take.assetId ||
        ref.clip.start !== line.start ||
        ref.clip.length > line.end - line.start
      ) {
        review = true
        continue
      }
      const approved = line.approved === take.id
      if (approved && !ref.clip.muted) heard.add(take.id)
      else if (approved || !ref.clip.muted) review = true
    }
    labels.set(
      line.id,
      review ? 'Review' : line.approved ? 'Approved' : line.takes.length ? 'Recorded' : 'Open',
    )
  }
  return { heard, labels }
}
export function takeDestination(song: Song, line: AdrLine, avoid?: string) {
  function existing(other: AdrLine) {
    for (const take of other.takes) {
      const link = resolveLink(song, take)
      if (link && !link.track.locked && !link.track.frozen && link.track.id !== avoid) return link.track.id
    }
  }
  const exact = existing(line)
  if (exact) return exact
  for (const other of song.adr?.lines ?? []) {
    if (other.actor !== line.actor || other.character !== line.character) continue
    const target = existing(other)
    if (target) return target
  }
  return id()
}

function addTake(
  song: Song,
  line: AdrLine,
  trackId: string,
  asset: Asset,
  plan: TakePlan | { sourceOffset: number },
) {
  if (!asset.channels) throw Error('A dialogue take requires audio.')
  if (line.takes.length >= MAX_TAKES) throw Error('This line has reached ' + MAX_TAKES + ' takes.')
  let track = findTrack(song, trackId)
  if (!track) {
    track = newTrack('audio', cleanName('ADR · ' + line.character), song.tracks.length)
    track.id = trackId
    song.tracks.push(track)
  }
  if (track.kind !== 'audio' || track.locked || track.frozen)
    throw Error('The dialogue track is no longer editable.')
  if (
    'routes' in plan &&
    (plan.routes.length !== 1 ||
      plan.routes[0].id !== trackId ||
      plan.loop ||
      plan.replace ||
      plan.punch?.start !== line.start ||
      plan.punch.end !== line.end)
  )
    throw Error('The recording destination changed.')
  let clip: AudioClip
  if ('sourceOffset' in plan) {
    clip = audioClip(asset, line.start)
    clip.offset = plan.sourceOffset
    clip.length = Math.min(
      line.end - line.start,
      Math.max(1, Math.round(((asset.frames - plan.sourceOffset) * RATE) / asset.rate)),
    )
    track.clips.push(clip)
  } else {
    clip = placeTake(song, asset, plan, { [asset.id]: asset })[0]
  }
  if (clip.start !== line.start || !track.clips.some((c) => c.id === clip.id))
    throw Error('The recording missed the cue. Recover the original audio from Projects.')
  clip.name = cleanName(line.code + ' · ' + line.character + ' · ' + (line.takes.length + 1))
  clip.muted = true
  const take = { id: id(), trackId, clipId: clip.id, assetId: asset.id, rating: 0 }
  line.takes.push(take)
  return clip
}

export function saveRecordedTake(draft: Song, lineId: string, asset: Asset, plan: TakePlan) {
  return addTake(draft, requiredLine(draft, lineId), plan.routes[0].id, asset, plan)
}

/** Align source sample zero to the line or use its original BWF clock.
 * An early native recording keeps its lead-in as a non-destructive handle. */
export function importTake(song: Song, lineId: string, asset: Asset, useStamp = false) {
  const line = requiredLine(song, lineId)
  const sheet = song.adr!
  const trackId = takeDestination(song, line)
  const reference = asset.metadata?.timeReference ?? ''
  if (useStamp && !/^\d{1,20}$/.test(reference))
    throw Error('This source has no valid BWF stamp. Align at In instead.')
  // Subtract on the native clock. Converting both endpoints through a 48 kHz
  // timeline would lose odd 96 kHz samples at the beginning of a handle.
  const offset = useStamp ? toBwf(line.start, asset.rate, sheet.rate, sheet.origin) - Number(reference) : 0
  if (!Number.isSafeInteger(offset) || offset < 0 || offset >= asset.frames)
    throw Error('The BWF source does not cover the cue in point. Check the origin or align at In.')
  return addTake(song, line, trackId, asset, { sourceOffset: offset })
}
export function approve(song: Song, lineId: string, takeId?: string) {
  const line = requiredLine(song, lineId)
  const target = line.takes.find((t) => t.id === takeId)
  if (takeId !== undefined && (!target || !resolveTake(song, line, target)))
    throw Error('This take moved or changed. Restore the original before approving it.')
  const changes: { clip: AudioClip; muted: boolean }[] = []
  for (const take of line.takes) {
    const ref = resolveTake(song, line, take)
    if (!ref) continue
    const muted = take.id !== takeId
    if (!!ref.clip.muted === muted) continue
    if (ref.track.locked || ref.track.frozen)
      throw Error('Unlock the dialogue tracks before changing approval.')
    changes.push({ clip: ref.clip, muted })
  }
  for (const { clip, muted } of changes) clip.muted = muted
  if (takeId === undefined) delete line.approved
  else line.approved = takeId
}

export function rateTake(song: Song, lineId: string, takeId: string, rating: number) {
  const take = requiredLine(song, lineId).takes.find((t) => t.id === takeId)
  if (!take || !Number.isInteger(rating) || rating < 0 || rating > 5)
    throw Error('Choose a take and rate it from zero to five.')
  take.rating = rating
}

/** Rehearse against the arrangement without an earlier choice in the cue.
 * Listen to an alternate by itself, bypassing unrelated processing. */
export function guideSong(song: Song, line: AdrLine): Song {
  const mute = new Set(line.takes.filter((t) => resolveTake(song, line, t)).map((t) => t.clipId))
  return {
    ...song,
    loopEnabled: false,
    tracks: song.tracks.map((t) =>
      t.clips.some((c) => mute.has(c.id))
        ? { ...t, clips: t.clips.map((c) => (mute.has(c.id) ? { ...c, muted: true } : c)) }
        : t,
    ),
  }
}
export function takeSong(song: Song, line: AdrLine, take: AdrTake): Song {
  const ref = resolveTake(song, line, take)
  if (!ref) throw Error('The original take moved, was replaced or is no longer in this arrangement.')
  const dry = songTemplate(line.code)
  const track = newTrack('audio', line.character)
  track.clips = [{ ...ref.clip, muted: false }]
  dry.tracks = [track]
  dry.tempo = song.tempo
  dry.meters = song.meters
  return dry
}
export function printChoice(song: Song, line: AdrLine) {
  const chosen = line.takes.find((t) => t.id === line.approved)
  if (!song.adr || !chosen || !availableTake(song, line))
    throw Error('Approve an available take before printing.')
  const plan = takeSong(song, line, chosen)
  const options: ExportOptions = {
    format: 'wav',
    rate: RATE,
    bits: 32,
    channels: 2,
    bwf: true,
    bwfOrigin: toBwf(0, RATE, song.adr.rate, song.adr.origin),
    range: { start: line.start, end: line.end },
    title: cleanName(line.code + ' · ' + line.character),
    broadcast: { description: cleanName(line.code + ' · ' + line.character) },
    embedMarkers: false,
  }
  return { plan, options }
}

export function sourceSync(clip: AudioClip, asset: Asset, frame: number) {
  if (
    asset.id !== clip.assetId ||
    frame < clip.start ||
    frame >= clip.start + clip.length ||
    !Number.isSafeInteger(frame)
  )
    throw Error('Set the playhead inside the source clip.')
  const source = sourceFrame(clip, asset.rate, frame - clip.start)
  if (!Number.isFinite(source) || source < 0 || source >= asset.frames)
    throw Error('The sync point is outside the source recording.')
  return source
}

/** Invert the monotone time map in source space. The anchor remains native
 * and is unaffected by moving or trimming visible handles. */
export function localSync(clip: AudioClip, asset: Asset, source: number) {
  if (asset.id !== clip.assetId || !Number.isFinite(source) || source < 0 || source >= asset.frames)
    throw Error('Choose a native sample inside the source recording.')
  let forward = ((source - clip.offset) * RATE) / (clip.speed * asset.rate)
  const points = clip.warp
  if (points && points.length >= 2) {
    if (points.some((p, i) => i > 0 && p.source <= points[i - 1].source))
      throw Error('The effect has ambiguous warp anchors. Use a strictly increasing source map.')
    let a = 0,
      b = points.length - 1
    while (b > a + 1) {
      const mid = Math.floor((a + b) / 2)
      if (points[mid].source > source) b = mid
      else a = mid
    }
    const p = points[a],
      q = points[b]
    forward = p.frame + ((source - p.source) * (q.frame - p.frame)) / (q.source - p.source)
  }
  if (!Number.isFinite(forward) || forward < -1e-6 || forward >= clip.length)
    throw Error('This trim excludes the sync point. Restore the handle or choose another sample.')
  const local = Math.min(clip.length - 1, Math.max(0, Math.round(forward)))
  return clip.reverse ? clip.length - 1 - local : local
}

export function spotEffect(
  song: Song,
  trackId: string,
  clipId: string,
  asset: Asset,
  source: number,
  frame: number,
) {
  const sheet = song.adr
  if (!sheet) throw Error('Set the picture clock first.')
  const track = findTrack(song, trackId)
  const clip = track?.clips.find((c) => c.id === clipId)
  if (!track || track.locked || track.frozen || clip?.kind !== 'audio' || track.kind !== 'audio')
    throw Error('Choose an unlocked audio clip.')
  if (
    clip.picture ||
    clip.take ||
    clip.group ||
    clip.startTick !== undefined ||
    clip.lengthTicks !== undefined
  )
    throw Error('Use an unlinked, time-based effect clip without a take group or attached picture.')
  if (sheet.lines.some((l) => l.takes.some((t) => t.clipId === clipId)))
    throw Error('Use an effect clip outside the dialogue takes.')
  if (!Number.isSafeInteger(frame) || frame < 0 || frame > 1e12) throw Error('Choose a valid effect target.')
  const start = frame - localSync(clip, asset, source)
  if (start < 0) throw Error('Trim the lead-in so the clip begins at or after project zero.')
  const spots = (sheet.spots ??= [])
  let spot = spots.find(
    (item) => item.clipId === clipId && item.trackId === trackId && item.assetId === asset.id,
  )
  if (!spot) {
    if (spots.length >= MAX_SPOTS) throw Error('The sheet has reached ' + MAX_SPOTS + ' effects.')
    spot = { id: id(), trackId, clipId, assetId: asset.id, frame, source }
    spots.push(spot)
  } else {
    spot.frame = frame
    spot.source = source
  }
  clip.start = start
  return spot
}
export function syncError(song: Song, assets: Record<string, Asset>, spot: Spot) {
  const ref = resolveLink(song, spot)
  if (!ref) return
  try {
    return ref.clip.start + localSync(ref.clip, assets[spot.assetId], spot.source) - spot.frame
  } catch {
    return
  }
}
