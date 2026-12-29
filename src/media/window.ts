import type { Song, Sources, Track } from '../model'
import { tailSamples } from '../engine/graph'
import type { ExportOptions } from './types'
import { linkedExtent } from './video/items'

/** Configure a non-destructive print. A tap leaves all other strips active so
 * sidechains, pre/post sends, inserts and bus inputs retain their context. */
export function printSong(song: Song, options: ExportOptions): Song {
  const { trackIds, dry, tap } = options
  if (tap && trackIds?.length) throw new Error('Choose either a track tap or a selected mix.')
  if (options.masterInput && (tap || trackIds?.length))
    throw new Error('Choose one master input for this stem.')
  if (trackIds && (!trackIds.length || trackIds.some((id) => !song.tracks.some((t) => t.id === id))))
    throw new Error('Choose existing tracks to export.')
  const configure = (track: Track, master = false): Track => {
    const clean = dry || (master && (options.master === false || !!options.masterInput))
    const unity = options.unity || clean
    const bypassPan = clean || options.pan === false
    const automation = !clean && options.automation !== false
    const inserts = !clean && options.inserts !== false
    const sends = !clean && options.sends !== false
    // Removing an automated lane alone is insufficient if a macro can
    // still re-create it. Static synthesis controls stay part of the voice.
    const permitted = (param: string) =>
      !(unity && (param === 'gainDb' || param === 'trimDb')) &&
      !(bypassPan && ['pan', 'panRight', 'width'].includes(param)) &&
      !(!inserts && param.startsWith('fx:')) &&
      !(!sends && param.startsWith('send:'))
    return {
      ...track,
      clips:
        options.clipGain === false || !automation
          ? track.clips.map((c) => ({
              ...c,
              ...(options.clipGain === false ? { gainDb: 0, fadeIn: 0, fadeOut: 0 } : {}),
              automation: !automation ? [] : c.automation?.filter((lane) => lane.param !== 'gainDb'),
            }))
          : track.clips,
      solo: trackIds ? trackIds.includes(track.id) : track.solo,
      soloSafe: trackIds ? false : track.soloSafe,
      effects: inserts ? track.effects : [],
      sends: sends ? track.sends : [],
      gainDb: unity ? 0 : track.gainDb,
      trimDb: unity ? 0 : track.trimDb,
      polarity: clean ? false : track.polarity,
      pan: bypassPan ? 0 : track.pan,
      panMode: bypassPan ? 'balance' : track.panMode,
      panRight: bypassPan ? 1 : track.panRight,
      panLaw: bypassPan ? 0 : track.panLaw,
      width: bypassPan ? 1 : track.width,
      automation: automation ? track.automation.filter((lane) => permitted(lane.param)) : [],
      macros: track.macros
        ?.map((macro) => ({ ...macro, targets: macro.targets.filter((target) => permitted(target.param)) }))
        .filter((m) => m.targets.length),
    }
  }
  return {
    ...song,
    loopEnabled: false,
    cue: undefined,
    cueB: undefined,
    references: undefined,
    vcas: song.vcas?.map((group) => ({
      ...group,
      gainDb: dry || options.unity ? 0 : group.gainDb,
      automation: dry || options.unity || options.automation === false ? [] : group.automation,
      members:
        options.master === false || options.masterInput
          ? group.members.filter((id) => id !== song.master.id)
          : group.members,
    })),
    tracks: song.tracks.map((track) => configure(track)),
    master: configure(song.master, true),
  }
}

/** A selection and its delivery fingerprint must agree on how far back
 * the engine may read. Unknown note generators and clip modulation take
 * the full dependency path. Stateful audio can retain the entire past. */
export function pcmScope(plan: Song) {
  let memory = !!plan.vcas?.length
  for (const t of [...plan.tracks, plan.master]) {
    if (
      t.instrument ||
      t.midiInput ||
      t.clips.some((c) => c.kind !== 'audio' || c.automation?.some((l) => l.mod))
    )
      return 'all'
    if (t.macros?.length || t.effects.some((f) => f.enabled) || t.automation.some((l) => l.mod)) memory = true
  }
  return memory ? 'history' : 'window'
}

/** Returns extra host samples beyond a requested end. A later picture or
 * an already padded selection can contain the entire audio tail. Compute
 * every processor's own duration at the output rate before combining them. */
export function extraSamples(song: Song, rate: number, end: number, sources?: Sources) {
  let last = 0
  for (const track of song.tracks)
    for (const clip of track.clips) last = Math.max(last, clip.start + clip.length)
  if (!last) return 0
  const past = Math.max(0, Math.round((end * rate) / song.rate) - Math.round((last * rate) / song.rate))
  return Math.max(0, tailSamples(song, sources, rate) - past)
}

export function windowFor(song: Song, options: ExportOptions, sources: Sources) {
  const rate = options.rate ?? song.rate
  if (![44100, 48000, 88200, 96000].includes(rate)) throw new Error('Choose 44.1, 48, 88.2 or 96 kHz.')
  let end = 0
  for (const track of song.tracks) {
    for (const clip of track.clips) {
      end = Math.max(end, clip.start + (clip.kind === 'audio' ? linkedExtent(clip) : clip.length))
    }
  }
  for (const picture of song.picture ?? [])
    end = Math.max(end, picture.start + picture.length + Math.max(0, picture.sync))
  const range = options.range ?? { start: 0, end }
  if (
    !Number.isSafeInteger(range.start) ||
    !Number.isSafeInteger(range.end) ||
    range.start < 0 ||
    range.end <= range.start ||
    range.end > 1e12
  )
    throw new Error('Choose a non-empty audio range to render.')
  // Round absolute boundaries once. Adjacent exports therefore concatenate
  // with no duplicated or skipped sample at an output-rate conversion.
  const start = Math.round((range.start * rate) / song.rate)
  const body = Math.round((range.end * rate) / song.rate) - start
  if (!body) throw new Error('The selected range is shorter than one output sample.')

  const extra = (options.tail ?? !options.range) ? extraSamples(song, rate, range.end, sources) : 0
  return { start, body, rate, frames: body + extra, range }
}
