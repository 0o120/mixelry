import { audioClip, cleanName, findTrack, newTrack, songTemplate } from './domain'
import { decode, mixdownWithReport } from './media'
import type { Clip, Job, MediaFile, Song, Track } from './model'
import type { Studio } from './studio'
import { instrumentRoutes } from './history'
import { part } from './session'

export function freezeEligible(s: Song, t: Track) {
  if (t.frozen) return 'This track is already frozen.'
  if (t.locked) return 'Unlock this track before printing.'
  if (t.midiInput) return 'Print or unlink the routed notes before freezing this instrument.'
  if (s.tracks.some((o) => o.midiInput?.trackId === t.id))
    return 'Print linked notes downstream before freezing this MIDI source.'
  if (t.clips.some((c) => c.kind === 'audio' && c.picture))
    return 'Detach the picture first or print to a separate audio track.'
  if (!['audio', 'instrument'].includes(t.kind) || !t.clips.length)
    return 'Choose an audio or instrument track with clips.'
  if (t.automation.some((l) => l.mod) || t.macros?.length)
    return 'Print the output separately to retain modulation dependencies.'
  if (t.effects.some((e) => e.sidechain))
    return 'A sidechain supplies this track. Print its output with the other channels active instead.'
  if (instrumentRoutes(t.instrument).length) return 'Print routed instrument outputs separately.'
  if (
    s.tracks.some(
      (source) =>
        source.output === t.id ||
        source.sends.some((send) => send.to === t.id) ||
        instrumentRoutes(source.instrument).includes(t.id),
    )
  )
    return 'Track receives another channel. Print a routed output instead.'
  return ''
}
const baked = (key: string) => key.startsWith('fx:') || key.startsWith('instrument:') || key === 'trimDb'
export function soloPlan(s: Song, t: Track, clips = t.clips): Song {
  const base = songTemplate(s.name)
  return {
    ...base,
    tempo: s.tempo,
    meters: s.meters,
    tracks: [
      {
        ...t,
        clips,
        output: base.master.id,
        muted: false,
        solo: false,
        sends: [],
        width: 1,
        pan: 0,
        panMode: 'balance',
        panLaw: 0,
        gainDb: 0,
        automation: t.automation.filter((l) => baked(l.param)),
      },
    ],
  }
}
export async function printFile(u: Studio, t: Track, job: Job, clips?: Clip[], routed = false) {
  const s = u.song
  if (!routed) {
    const why = freezeEligible(s, t)
    if (why) throw Error(why)
  }
  const plan = routed ? s : soloPlan(s, t, clips)
  const range = clips?.length
    ? {
        start: Math.min(...clips.map((c) => c.start)),
        end: Math.max(...clips.map((c) => c.start + c.length)),
      }
    : undefined
  const { blob } = await mixdownWithReport(
    plan,
    u.sources,
    { format: 'wav', bits: 32, rate: s.rate, tail: true, range, ...(routed ? { tap: t.id } : {}) },
    part(job, 0, 2),
  )
  const file = await decode(blob, cleanName(t.name) + ' print.wav', part(job, 1, 2))
  job.signal?.throwIfAborted()
  return { file, start: range?.start ?? 0 }
}
export function freeze(t: Track, file: MediaFile, permanent = false) {
  if (t.kind !== 'audio' && t.kind !== 'instrument') throw Error('Only source tracks can be frozen.')
  const original = {
    clips: t.clips,
    effects: t.effects,
    kind: t.kind as 'audio' | 'instrument',
    instrument: t.instrument,
    automation: t.automation.filter((l) => baked(l.param)),
    trimDb: t.trimDb,
    polarity: t.polarity,
  }
  t.kind = 'audio'
  t.clips = [audioClip(file.asset)]
  t.effects = []
  t.automation = t.automation.filter((l) => !baked(l.param))
  t.trimDb = 0
  t.polarity = false
  delete t.instrument
  if (!permanent) {
    t.frozen = original
    t.locked = true
  }
}
export function printTrack(u: Studio, key: string, mode: 'freeze' | 'commit' | 'route' | 'clips') {
  const t = findTrack(u.song, key)
  if (!t || !u.writable()) return
  if (u.capture.armed.has(key)) return u.warn('Disarm the input before printing this track.')
  const clips = mode === 'clips' ? t.clips.filter((c) => u.selected.includes(c.id)) : undefined
  if (clips && !clips.length) return u.warn('Select clips on the source track.')
  const label =
    mode === 'freeze'
      ? 'Freeze track'
      : mode === 'commit'
        ? 'Commit track'
        : mode === 'route'
          ? 'Print channel output'
          : 'Bounce selection'
  return u.work(label, async (job) => {
    const { file, start } = await printFile(u, t, job, clips, mode === 'route')
    let placed = ''
    u.edit(
      label,
      (s) => {
        if (mode === 'freeze' || mode === 'commit') {
          const current = findTrack(s, key)!
          freeze(current, file, mode === 'commit')
        } else {
          const next = newTrack('audio', t.name + ' print', s.tracks.length)
          next.clips.push(audioClip(file.asset, start))
          next.muted = true
          placed = next.id
          s.tracks.push(next)
        }
      },
      [file],
    )
    if (placed) {
      u.select(placed, findTrack(u.song, placed)?.clips[0].id)
      u.alert('Printed to a muted audio track. Unmute to audition alongside the original.')
    } else u.select(key, findTrack(u.song, key)?.clips[0].id)
  })
}

/** Render only selected clip material. Track trim, level and inserts remain
 * live and therefore must not be printed into the replacement source.
 * A group of tracks is published only after every job succeeds. */
export async function consolidate(u: Studio) {
  if (!u.writable() || !u.selected.length || !u.selectionEditable()) return
  const keys = new Set(u.selected)
  const groups = u.song.tracks.flatMap((t) => {
    const clips = t.clips.filter((c) => keys.has(c.id))
    if (!clips.length) return []
    const range = { start: Infinity, end: 0 }
    for (const c of clips) {
      range.start = Math.min(range.start, c.start)
      range.end = Math.max(range.end, c.start + c.length)
    }
    return [{ t, clips, range }]
  })
  if (!groups.length) return
  for (const { t, clips } of groups) {
    if (t.kind !== 'audio' || clips.some((c) => c.kind !== 'audio' || c.picture))
      return u.warn('Select audio clips without linked picture. Print instrument tracks first.')
    if (clips.some((c) => c.muted)) return u.warn('Exclude muted clips before consolidating.')
    if (clips.some((c) => c.kind === 'audio' && c.take))
      return u.warn('Choose a comp and bounce to another track to retain the take lanes.')
  }
  const project = u.project,
    s = u.song,
    sources = u.sources
  return u.work('Consolidate audio clips', async (job) => {
    const printed: { file: MediaFile; key: string; start: number }[] = []
    for (const [i, { t, clips, range }] of groups.entries()) {
      const plan = songTemplate(s.name)
      plan.tempo = s.tempo
      plan.meters = s.meters
      const isolated = newTrack('audio', t.name)
      isolated.clips = clips
      plan.tracks = [isolated]
      const render = await mixdownWithReport(
        plan,
        sources,
        { format: 'wav', bits: 32, rate: s.rate, range, tail: false },
        part(job, i * 2, groups.length * 2),
      )
      const file = await decode(
        render.blob,
        cleanName(t.name) + ' consolidated.wav',
        part(job, 1 + i * 2, groups.length * 2),
      )
      job.signal?.throwIfAborted()
      if (file.asset.frames !== range.end - range.start)
        throw Error('The consolidated audio length changed. The original clips are still active.')
      printed.push({ file, key: t.id, start: range.start })
    }
    if (project !== u.project || u.song !== s)
      throw Error('The arrangement changed during rendering. Select the clips and retry.')
    const next: string[] = []
    u.edit(
      'Consolidate audio clips',
      (d) => {
        for (const p of printed) {
          const t = findTrack(d, p.key)!
          const replacement = audioClip(p.file.asset, p.start)
          const first = t.clips.findIndex((c) => keys.has(c.id))
          t.clips = t.clips.filter((c) => !keys.has(c.id))
          t.clips.splice(first, 0, replacement)
          next.push(replacement.id)
        }
      },
      printed.map((p) => p.file),
    )
    if (project.head !== u.project.head) {
      u.trackId = printed[0].key
      u.selected = next
      u.alert('Consolidated ' + keys.size + ' clips · track settings and original history retained')
    }
  })
}
