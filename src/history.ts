import { findTrack, id, retime, routeSafe } from './domain'
import type { Clip, Instrument, Lane, Revision, Song, Track } from './model'

export type PickKind = 'track' | 'effects' | 'automation' | 'lane' | 'clip'
export type RestoreSettings = { lane?: string; copyConflicts?: boolean }
export function instrumentRoutes(inst: Instrument | undefined): string[] {
  if (!inst) return []
  return [...Object.values(inst.outputs ?? {}), ...(inst.layers ?? []).flatMap(instrumentRoutes)]
}
export function dependencies(track: Track): string[] {
  return [
    ...new Set([
      track.output,
      ...(track.midiInput ? [track.midiInput.trackId] : []),
      ...track.automation.flatMap((l) => (l.mod ? [l.mod.trackId] : [])),
      ...track.effects.flatMap((e) => (e.sidechain ? [e.sidechain] : [])),
      ...track.sends.map((s) => s.to),
      ...instrumentRoutes(track.instrument),
    ]),
  ].filter((n) => n && n !== 'master')
}
function owned(track: Track) {
  return [
    ...track.clips,
    ...(track.frozen?.clips ?? []),
    ...(track.playlists ?? []).flatMap((list) => list.clips),
  ]
}
function reserved(song: Song, except?: string) {
  const ids = new Set<string>()
  for (const track of [...song.tracks, song.master])
    if (track.id !== except) for (const clip of owned(track)) ids.add(clip.id)
  for (const set of song.liveSets ?? [])
    for (const scene of set.scenes) for (const cell of scene.cells) for (const c of cell.clips) ids.add(c.id)
  return ids
}
function compatible(target: Track, lane: Lane) {
  const param = lane.param
  if (param.startsWith('fx:') && !target.effects.some((fx) => param.startsWith('fx:' + fx.id + ':')))
    throw Error('A referenced effect is missing. Restore the effects chain first.')
  if (param.startsWith('send:') && !target.sends.some((send) => param.startsWith('send:' + send.to + ':')))
    throw Error('This version uses a different send. Restore the track or recreate the missing send.')
  if (param.startsWith('macro:') && !target.macros?.some((m) => 'macro:' + m.id === param))
    throw Error('The macro is missing. Restore the complete track to recover its mappings.')
  if (param.startsWith('instrument:') && !target.instrument)
    throw Error('This lane needs an instrument track. Restore the complete track first.')
}

/** Walk through missing dependencies in one pass. Existing buses and keys
 * remain local, including their current level, plug-ins and automation. */
export function missingTracks(current: Song, saved: Song, source: Track, kind: PickKind, lane?: string) {
  const live = new Set([...current.tracks.map((t) => t.id), source.id, 'master'])
  const table = new Map(saved.tracks.map((t) => [t.id, t]))
  const missing: Track[] = []
  const todo =
    kind === 'track'
      ? dependencies(source)
      : kind === 'clip'
        ? []
        : kind === 'effects'
          ? [
              ...source.effects.flatMap((e) => (e.sidechain ? [e.sidechain] : [])),
              ...source.automation.flatMap((l) =>
                l.param.startsWith('fx:') && l.mod ? [l.mod.trackId] : [],
              ),
            ]
          : source.automation.flatMap((l) =>
              (kind !== 'lane' || l.param === lane) && l.mod ? [l.mod.trackId] : [],
            )
  for (const key of todo) {
    if (live.has(key)) continue
    const t = table.get(key)
    if (!t) throw Error('The saved routing source is missing.')
    live.add(key)
    missing.push(t)
    todo.push(...dependencies(t))
  }
  return missing
}

export function restorePart(
  s: Song,
  source: Song,
  kind: PickKind,
  trackId: string,
  clipId?: string,
  options: RestoreSettings = {},
) {
  const reference = findTrack(source, trackId)
  if (!reference) throw Error('Choose a track from the saved version.')
  const here = findTrack(s, trackId)
  if (here?.locked) throw Error('Unlock or unfreeze the receiving track before restoring it.')
  if (kind !== 'track' && !here) throw Error('Restore the entire track first.')
  const missing = missingTracks(s, source, reference, kind, options.lane)
  const occupied = reserved(s, kind === 'track' ? trackId : undefined)
  const changedTempo = JSON.stringify(s.tempo) !== JSON.stringify(source.tempo)
  let copied = 0
  function ensureFree(c: Clip) {
    if (occupied.has(c.id)) {
      if (!options.copyConflicts)
        throw Error(
          'A saved clip is now on another track or playlist. Select “Keep both copies” to restore it independently.',
        )
      c.id = id()
      delete c.group
      copied++
    }
    occupied.add(c.id)
  }
  function copyTrack(track: Track) {
    const clone = structuredClone(track)
    for (const c of owned(clone)) ensureFree(c)
    if (changedTempo) retime({ ...s, tracks: [clone], liveSets: undefined })
    return clone
  }
  if (kind === 'track') {
    const restored = copyTrack(reference)
    if (trackId === 'master') s.master = restored
    else if (here) s.tracks[s.tracks.findIndex((t) => t.id === trackId)] = restored
    else s.tracks.push(restored)
  } else if (kind === 'effects') {
    here!.effects = structuredClone(reference.effects)
    const fx = structuredClone(reference.automation.filter((a) => a.param.startsWith('fx:')))
    here!.automation = here!.automation.filter((a) => !a.param.startsWith('fx:')).concat(fx)
    for (const macro of here!.macros ?? [])
      macro.targets = macro.targets.filter(
        (t) =>
          !t.param.startsWith('fx:') || here!.effects.some((e) => t.param.startsWith('fx:' + e.id + ':')),
      )
  } else if (kind === 'automation' || kind === 'lane') {
    const lanes = structuredClone(
      reference.automation.filter((l) => kind === 'automation' || l.param === options.lane),
    )
    if (kind === 'lane' && !lanes.length) throw Error('Select a saved automation lane.')
    for (const l of lanes) compatible(here!, l)
    here!.automation =
      kind === 'automation' ? lanes : [...here!.automation.filter((l) => l.param !== options.lane), ...lanes]
  } else {
    const original = reference.clips.find((c) => c.id === clipId)
    if (!original) throw Error('Choose a saved clip.')
    const c = structuredClone(original)
    if (here!.kind !== (c.kind === 'audio' ? 'audio' : 'instrument'))
      throw Error(
        'This track has changed type. Restore the track to recover the matching instrument or audio routing.',
      )
    const index = here!.clips.findIndex((x) => x.id === c.id)
    if (index < 0) ensureFree(c)
    // A selective clip restore must not overwrite another linked part.
    delete c.group
    if (changedTempo)
      retime({ ...s, tracks: [{ ...here!, clips: [c], playlists: undefined }], liveSets: undefined })
    if (index < 0) here!.clips.push(c)
    else here!.clips[index] = c
  }
  for (const dep of missing) s.tracks.push(copyTrack(dep))
  if (!routeSafe(s))
    throw Error(
      'The saved routing conflicts with the current mix. Restore the complete version or reroute the receiving bus.',
    )
  return { added: missing.length, copied }
}

/** Find the closest shared edit, including unnamed autosave revisions. */
export function lineage(revisions: Revision[], a: Revision, b: Revision) {
  const byId = new Map(revisions.map((r) => [r.id, r]))
  const chain = (r: Revision) => {
    const result = new Map<string, number>()
    let cursor: Revision | undefined = r
    while (cursor && !result.has(cursor.id)) {
      result.set(cursor.id, result.size)
      cursor = cursor.parent ? byId.get(cursor.parent) : undefined
    }
    return result
  }
  const current = chain(a),
    saved = chain(b)
  for (const [key, steps] of saved)
    if (current.has(key))
      return { ancestor: byId.get(key)!, fromCurrent: current.get(key)!, fromSaved: steps }
}

export function revisionTips(revisions: Revision[]) {
  const tips = new Set(revisions.map((r) => r.id))
  for (const r of revisions) if (r.parent) tips.delete(r.parent)
  return tips
}
