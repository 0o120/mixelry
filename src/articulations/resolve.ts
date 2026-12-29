import type { Controller, MidiClip, Note, Song, Track } from '../model'
import { intent, MAX_TECHNIQUE_EVENTS, validateTable, type TechniqueLibrary } from './state'

export type Trigger = {
  clip: string
  channel: number
  pitch: number
  velocity: number
  start: number
  end: number
  target: number
  through: number
}
type Mode = 'software' | 'external' | 'bake'
type Budget = { used: number }
function reserve(budget: Budget) {
  if (++budget.used > MAX_TECHNIQUE_EVENTS)
    throw Error('Too many articulation changes. Split the arrangement before mapping these triggers.')
}
export function currentLibrary(track: Track): TechniqueLibrary | undefined {
  const map = track.instrument?.techniques
  if (!map?.active) return
  validateTable(map)
  return map.libraries.find((l) => l.id === map.active)
}

/** Each selected switch key has a positive, bounded gate. A later lead
 * cannot displace the technique that an earlier attack still needs. */
function orderTriggers(cues: Trigger[], musical: Set<number>) {
  cues.sort((a, b) => a.target - b.target || a.channel - b.channel || a.start - b.start)
  const last = new Map<number, Trigger>()
  const out: Trigger[] = []
  for (const cue of cues) {
    if (musical.has(cue.channel * 128 + cue.pitch))
      throw Error(
        'Switch key ' +
          cue.pitch +
          ' overlaps a musical key on channel ' +
          (cue.channel + 1) +
          '. Use a separate switch channel or pitch.',
      )
    const prior = last.get(cue.channel)
    if (prior) {
      if (cue.target === prior.target) {
        if (cue.pitch !== prior.pitch)
          throw Error(
            'Simultaneous notes request different switch keys. Choose separate channels or one technique.',
          )
        prior.through = Math.max(prior.through, cue.through)
        continue
      }
      if (prior.pitch === cue.pitch && cue.target <= prior.end) {
        prior.through = Math.max(prior.through, cue.through)
        continue
      }
      const latest = Math.min(cue.target, prior.target + 1)
      const offset = Math.max(0, latest - cue.start)
      cue.start += offset
      if (cue.start >= cue.end) cue.end = cue.start + 1
      prior.end = Math.min(prior.end, cue.start)
    }
    last.set(cue.channel, cue)
    out.push(cue)
  }
  return out
}

function baked(clip: MidiClip, keys: Trigger[]) {
  const used = new Set(clip.notes.map((n) => n.id))
  let serial = 0
  const events = keys.map((key) => {
    let id: string
    do id = 'switch-' + (++serial).toString(36)
    while (used.has(id))
    const n: Note = {
      id,
      tick: Math.max(0, key.start - clip.startTick),
      duration: key.end - key.start,
      channel: key.channel,
      pitch: key.pitch,
      velocity: key.velocity,
    }
    return n
  })
  // Earlier order on equal ticks makes a switch at the very beginning
  // of a clip precede its intended attack in a type 1 file.
  return { ...clip, notes: [...events, ...clip.notes].sort((a, b) => a.tick - b.tick) }
}

/** Only the explicit external and baked paths can produce key switches.
 * The built-in software instruments receive controllers and channels only. */
export function resolveTrack(
  t: Track,
  mode: Mode,
  budget: Budget = { used: 0 },
): { track: Track; keys: Trigger[] } {
  const library = currentLibrary(t)
  if (!library?.rules.length || !t.instrument) return { track: t, keys: [] }
  const rules = new Map(library.rules.map((rule) => [intent(rule.name), rule]))
  const candidates: Trigger[] = []
  const musical = new Set<number>()
  let clips = t.clips.map((c) => {
    if (c.kind !== 'midi' || c.muted) return c
    const controllers: Controller[] = []
    const grouped = new Set<string>()
    let changed = false
    const notes = c.notes.map((n) => {
      if (n.tick >= c.lengthTicks) return n
      const rule = n.technique ? rules.get(intent(n.technique)) : undefined
      const channel = (n.channel ?? 0) & 15
      const destination = rule?.type === 'channel' ? rule.channel : channel
      if (mode !== 'software') musical.add(destination * 128 + n.pitch)
      if (!rule) return n
      if (rule.type === 'channel') {
        if (channel === destination) return n
        changed = true
        return { ...n, channel: destination }
      }
      const tick = Math.max(0, n.tick - rule.leadTicks)
      if (rule.type === 'cc') {
        const ccChannel = rule.channel ?? channel
        const signature = [tick, ccChannel, rule.cc, rule.value].join(':')
        if (!grouped.has(signature)) {
          reserve(budget)
          grouped.add(signature)
          controllers.push({ tick, channel: ccChannel, cc: rule.cc, value: rule.value })
        }
      } else if (mode !== 'software') {
        reserve(budget)
        candidates.push({
          clip: c.id,
          channel: rule.channel ?? channel,
          pitch: rule.pitch,
          velocity: rule.velocity,
          start: c.startTick + tick,
          end: c.startTick + Math.min(c.lengthTicks, tick + rule.gateTicks),
          target: c.startTick + n.tick,
          through: c.startTick + Math.min(c.lengthTicks, n.tick + n.duration),
        })
      }
      return n
    })
    if (!changed && !controllers.length) return c
    return {
      ...c,
      notes: changed ? notes : c.notes,
      controllers: controllers.length
        ? [...c.controllers, ...controllers].sort((a, b) => a.tick - b.tick)
        : c.controllers,
    }
  })
  const keys = orderTriggers(candidates, musical)
  if (mode === 'bake' && keys.length) {
    const byClip = new Map<string, Trigger[]>()
    for (const key of keys) {
      const list = byClip.get(key.clip) ?? []
      list.push(key)
      byClip.set(key.clip, list)
    }
    clips = clips.map((c) => {
      const selected = byClip.get(c.id)
      return c.kind === 'midi' && selected ? baked(c, selected) : c
    })
  }
  // A resolved plan cannot remap its own controller events a second time.
  const { techniques: _map, ...instrument } = t.instrument
  return { track: { ...t, instrument, clips }, keys }
}

export function realizeTechniques(song: Song, mode: 'software' | 'bake' = 'software'): Song {
  if (!song.tracks.some((t) => t.instrument?.techniques?.active)) return song
  const budget = { used: 0 }
  return { ...song, tracks: song.tracks.map((t) => resolveTrack(t, mode, budget).track) }
}
