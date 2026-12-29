import { findTrack, newTrack, routeSafe, routes } from './domain'
import { effectSpecs } from './engine/effects'
import type { Song, Track } from './model'

export type Wire = {
  from: string
  to: string
  kind: 'main' | 'send' | 'sidechain' | 'notes' | 'modulation' | 'pad' | 'cue'
  text: string
  audio: boolean
  dependency: boolean
}
export function connections(s: Song) {
  const wires: Wire[] = []
  function add(from: string, to: string, kind: Wire['kind'], text: string) {
    const audio = kind === 'main' || kind === 'send' || kind === 'pad'
    wires.push({
      from,
      to,
      kind,
      text,
      audio,
      dependency: audio || kind === 'sidechain' || kind === 'modulation',
    })
  }
  for (const t of [...s.tracks, s.master]) {
    if (t.id !== 'master') add(t.id, t.output, 'main', 'Main output')
    for (const route of t.sends)
      add(t.id, route.to, 'send', (route.pre ? 'Pre' : 'Post') + ' · ' + Number(route.db.toFixed(2)) + ' dB')
    if (t.midiInput)
      add(t.midiInput.trackId, t.id, 'notes', 'MIDI · ' + (t.midiInput.generator?.mode ?? 'Link'))
    for (const e of t.effects)
      if (e.sidechain) {
        const name = Object.hasOwn(effectSpecs, e.type) ? effectSpecs[e.type].name : e.type
        add(e.sidechain, t.id, 'sidechain', 'Key · ' + name + (e.enabled ? '' : ' · off'))
      }
    for (const l of t.automation)
      if (l.mod) {
        const mode = l.mod.source
        add(
          l.mod.trackId,
          t.id,
          mode === 'follower' ? 'modulation' : 'notes',
          mode === 'cc' ? 'CC ' + (l.mod.cc ?? 1) : mode === 'notes' ? 'Note envelope' : 'Audio follower',
        )
      }
    const pads = new Map<string, string[]>()
    routes(t.instrument, (outputs) => {
      for (const [pitch, dest] of Object.entries(outputs)) {
        const keys = pads.get(dest) ?? []
        keys.push(pitch)
        pads.set(dest, keys)
      }
    })
    for (const [id, keys] of pads) add(t.id, id, 'pad', 'Pad ' + keys.join(', '))
    const cue = s.cue?.tracks[t.id]
    if (cue) add(t.id, '/cue', 'cue', 'Monitor · ' + (cue.pre ? 'Pre' : 'Post') + ' · ' + cue.db + ' dB')
    const second = s.cueB?.tracks[t.id]
    if (second)
      add(t.id, '/cueB', 'cue', 'Monitor B · ' + (second.pre ? 'Pre' : 'Post') + ' · ' + second.db + ' dB')
  }
  return wires
}

/** Adding a send to an upstream processor could close an audio or
 * detector loop. MIDI links are checked separately by their own graph. */
export function upstream(wires: Wire[], id: string) {
  const parents = new Map<string, Set<string>>()
  for (const w of wires)
    if (w.dependency) {
      if (!parents.has(w.to)) parents.set(w.to, new Set())
      parents.get(w.to)!.add(w.from)
    }
  const result = new Set<string>([id])
  for (const key of result) for (const p of parents.get(key) ?? []) result.add(p)
  return result
}

export function removeSend(t: Track, dest: string) {
  t.sends = t.sends.filter((v) => v.to !== dest)
  const param = 'send:' + dest + ':db'
  t.automation = t.automation.filter((l) => l.param !== param)
  for (const m of t.macros ?? []) m.targets = m.targets.filter((target) => target.param !== param)
}
export function addSend(s: Song, from: string, dest: string, db = -12, pre = false) {
  const source = findTrack(s, from),
    target = findTrack(s, dest)
  if (
    !source ||
    !target ||
    source === target ||
    source === s.master ||
    !['return', 'bus'].includes(target.kind)
  )
    throw Error('Choose a bus or return on another channel.')
  if (source.sends.some((v) => v.to === dest)) throw Error('This send already exists.')
  if (!Number.isFinite(db) || db < -120 || db > 12) throw Error('Choose a send level from −120 to +12 dB.')
  source.sends.push({ to: dest, pre, db })
  if (!routeSafe(s)) {
    source.sends.pop()
    throw Error('That send would create a feedback loop.')
  }
}
export function submix(s: Song, sourceIds: string[], name: string) {
  const channels = s.tracks.filter((t) => sourceIds.includes(t.id))
  if (!channels.length) throw Error('Select channels for the new bus.')
  const outputs = new Set(channels.map((t) => t.output))
  if (outputs.size > 1) throw Error('Selected outputs differ. Choose channels feeding the same destination.')
  if (channels.some((t) => t.locked)) throw Error('Unlock the selected channels first.')
  const bus = newTrack('bus', name.trim() || 'Submix', s.tracks.length)
  bus.output = channels[0].output
  s.tracks.push(bus)
  for (const t of channels) t.output = bus.id
  if (!routeSafe(s)) throw Error('Cannot insert a submix at this position.')
  return bus.id
}
