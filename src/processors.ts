import { findTrack, fx } from './domain'
import { removeInsert } from './equalizer'
import { effectSpecs } from './engine/effects'
import { instrumentSpecs, makeInstrument } from './engine/instruments'
import { pluginVersion, runtimeState } from './processor-state'
import type { Song, Track, Effect, Instrument } from './model'

type Location = { kind: 'effect'; id: string } | { kind: 'instrument'; layers: number[] }
export type ProcessorIssue = {
  key: string
  location: Location
  trackId: string
  name: string
  type: string
  status: 'missing' | 'unreadable' | 'upgrade'
  version?: number
  latest?: number
  active: boolean
}
const previous = new WeakMap<Track, ProcessorIssue[]>()

function requirements(track: Track): ProcessorIssue[] {
  const list: ProcessorIssue[] = []
  function inspect(node: Effect | Instrument, location: Location) {
    const key = location.kind === 'effect' ? location.id : 'voice-' + location.layers.join('-')
    const known = Object.hasOwn(location.kind === 'effect' ? effectSpecs : instrumentSpecs, node.type)
    const current = known && runtimeState(node)
    if (current === node) return
    const v = pluginVersion(node.type)
    list.push({
      key: track.id + '/' + key,
      location,
      trackId: track.id,
      name: track.name,
      type: node.type,
      status: !known ? 'missing' : current ? 'upgrade' : 'unreadable',
      version: node.stateVersion,
      latest: v,
      active: !('enabled' in node) || node.enabled,
    })
  }
  function instrument(node: Instrument, path: number[]) {
    inspect(node, { kind: 'instrument', layers: path })
    node.layers?.forEach((v, i) => instrument(v, [...path, i]))
  }
  for (const fx of track.effects) inspect(fx, { kind: 'effect', id: fx.id })
  if (track.instrument) instrument(track.instrument, [])
  return list
}
export function processorIssues(song: Song) {
  const out: ProcessorIssue[] = []
  for (const t of [...song.tracks, song.master]) {
    let items = Object.isFrozen(t) ? previous.get(t) : undefined
    if (!items) {
      items = requirements(t)
      if (Object.isFrozen(t)) previous.set(t, items)
    }
    out.push(...items)
  }
  return out
}
export function safeMode(song: Song) {
  return (
    song.master.effects.some((f) => f.safeBypass) ||
    song.tracks.some((t) => t.effects.some((f) => f.safeBypass))
  )
}

export function switchSafeMode(song: Song) {
  const safe = safeMode(song)
  for (const track of [...song.tracks, song.master])
    for (const e of track.effects) {
      if (safe) {
        if (e.safeBypass) e.enabled = true
        delete e.safeBypass
      } else if (e.enabled) {
        e.enabled = false
        e.safeBypass = true
      }
    }
}

function migrate(node: Effect | Instrument) {
  const state = runtimeState(node)
  if (!state || state === node) throw Error('This state cannot be migrated by the bundled processor.')
  node.params = state.params
  node.stateVersion = state.stateVersion
}
function voiceAt(track: Track, path: number[]) {
  let node = track.instrument
  for (const index of path) node = node?.layers?.[index]
  if (!node) throw Error('That instrument is no longer in the selected version.')
  return node
}

export function resolveProcessor(s: Song, issue: ProcessorIssue, replacement?: string) {
  const track = findTrack(s, issue.trackId)
  if (!track) throw Error('The channel was removed.')
  if (track.locked) throw Error('Unlock or unfreeze the track before replacing a processor.')
  if (safeMode(s)) throw Error('Restore the safe-mode bypasses before changing processors.')
  const location = issue.location
  if (location.kind === 'effect') {
    const index = track.effects.findIndex((f) => f.id === location.id)
    const old = track.effects[index]
    if (!old || old.type !== issue.type) throw Error('This effect changed in another edit.')
    if (old.locked) throw Error('Unlock this insert first.')
    if (replacement) {
      const next = fx(replacement)
      next.enabled = old.enabled
      if (old.parallel) next.parallel = old.parallel
      removeInsert(track, old.id)
      track.effects.splice(index, 0, next)
    } else {
      migrate(old)
      if (issue.type === 'tremolo' && issue.version === 0) {
        const before = 'fx:' + old.id + ':depthPercent',
          after = 'fx:' + old.id + ':depth'
        if (
          track.automation.some((l) => l.param === after) &&
          track.automation.some((l) => l.param === before)
        )
          throw Error('Resolve duplicate depth lanes before conversion.')
        for (const l of track.automation)
          if (l.param === before) {
            l.param = after
            for (const p of l.points) p.value /= 100
            if (l.mod) l.mod.depth /= 100
            if (l.lfo) l.lfo.depth /= 100
          }
        for (const macro of track.macros ?? [])
          for (const t of macro.targets)
            if (t.param === before) {
              t.param = after
              t.amount /= 100
            }
      }
    }
  } else {
    const old = voiceAt(track, location.layers)
    if (old.type !== issue.type) throw Error('This instrument changed in another edit.')
    if (!replacement) {
      migrate(old)
      return
    }
    if (!Object.hasOwn(instrumentSpecs, replacement)) throw Error('Choose a bundled instrument.')
    const next = makeInstrument(replacement)
    if (old.layers) next.layers = old.layers
    if (old.outputs) next.outputs = old.outputs
    if (location.layers.length) {
      const parent = voiceAt(track, location.layers.slice(0, -1))
      parent.layers![location.layers.at(-1)!] = next
    } else {
      track.instrument = next
      const controls = instrumentSpecs[next.type]?.params ?? {}
      const compatible = (param: string) =>
        !param.startsWith('instrument:') || Object.hasOwn(controls, param.slice(11))
      track.automation = track.automation.filter((l) => compatible(l.param))
      for (const m of track.macros ?? []) m.targets = m.targets.filter((v) => compatible(v.param))
    }
  }
}
