import type { Effect, Song, Track } from '../model'

const continuouslyAdjustable = new Set([
  'eq',
  'lowpass',
  'highpass',
  'notch',
  'lowShelf',
  'highShelf',
  'vocalTune',
])

export type MixerMove = {
  id: string
  gainDb: number
  trimDb: number
  polarity: boolean
  pan: number
  panRight: number
  width: number
  sends: number[]
  levels: { id: string; gainDb: number }[]
  effects?: Effect[]
}

/** Fader gestures retain clip, insert and automation references in the
 * immutable editor. Keep the graph and all its delay memories alive while
 * moving compatible controls. Structural edits fall back to a new plan. */
function trackMove(a: Track, b: Track, changes: MixerMove[]) {
  if (a === b) return true
  if (
    a.id !== b.id ||
    a.kind !== b.kind ||
    a.clips.length !== b.clips.length ||
    a.instrument !== b.instrument ||
    a.patch?.pressure !== b.patch?.pressure ||
    a.midiInput !== b.midiInput ||
    a.effects.length !== b.effects.length ||
    a.automation !== b.automation ||
    a.output !== b.output ||
    a.macros !== b.macros ||
    a.muted !== b.muted ||
    a.solo !== b.solo ||
    a.soloSafe !== b.soloSafe ||
    a.panMode !== b.panMode ||
    a.panLaw !== b.panLaw ||
    a.sends.length !== b.sends.length
  )
    return false
  let changed =
    a.gainDb !== b.gainDb ||
    a.pan !== b.pan ||
    a.panRight !== b.panRight ||
    a.width !== b.width ||
    a.trimDb !== b.trimDb ||
    a.polarity !== b.polarity
  let effects: Effect[] | undefined
  if (a.effects !== b.effects) {
    for (let i = 0; i < a.effects.length; i++) {
      const old = a.effects[i],
        fx = b.effects[i]
      if (old === fx) continue
      if (
        old.id !== fx.id ||
        old.type !== fx.type ||
        !continuouslyAdjustable.has(fx.type) ||
        old.stateVersion !== fx.stateVersion ||
        (fx.type === 'vocalTune' && old.params.follow !== fx.params.follow) ||
        !old.enabled ||
        !fx.enabled ||
        old.wet === 0 ||
        fx.wet === 0 ||
        old.sidechain !== fx.sidechain ||
        old.parallel !== fx.parallel ||
        old.assetId !== fx.assetId
      )
        return false
      const prefix = 'fx:' + fx.id + ':'
      if (
        b.automation.some((lane) => !lane.disabled && lane.param.startsWith(prefix)) ||
        b.macros?.some((m) => m.targets.some((t) => t.param.startsWith(prefix)))
      )
        return false
      ;(effects ??= []).push(fx)
      changed = true
    }
  }
  const levels: MixerMove['levels'] = []
  if (a.clips !== b.clips) {
    for (let i = 0; i < a.clips.length; i++) {
      const old = a.clips[i],
        next = b.clips[i]
      if (old === next) continue
      if (old.kind !== 'audio' || next.kind !== 'audio') return false
      if (
        old.id !== next.id ||
        old.start !== next.start ||
        old.length !== next.length ||
        old.assetId !== next.assetId ||
        old.offset !== next.offset ||
        old.speed !== next.speed ||
        old.reverse !== next.reverse ||
        old.warp !== next.warp ||
        old.picture !== next.picture ||
        old.channel !== next.channel ||
        old.channelRight !== next.channelRight ||
        old.fadeIn !== next.fadeIn ||
        old.fadeOut !== next.fadeOut ||
        old.fadeShape !== next.fadeShape ||
        old.fadeRange !== next.fadeRange ||
        old.muted !== next.muted ||
        old.automation !== next.automation
      )
        return false
      if (old.gainDb !== next.gainDb) levels.push({ id: next.id, gainDb: next.gainDb })
    }
    if (levels.length) changed = true
  }
  for (let i = 0; i < a.sends.length; i++) {
    if (a.sends[i].to !== b.sends[i].to || a.sends[i].pre !== b.sends[i].pre) return false
    if (a.sends[i].db !== b.sends[i].db) changed = true
  }
  if (changed)
    changes.push({
      id: b.id,
      gainDb: b.gainDb,
      trimDb: b.trimDb ?? 0,
      polarity: !!b.polarity,
      pan: b.pan,
      panRight: b.panRight ?? 1,
      width: b.width ?? 1,
      sends: b.sends.map((s) => s.db),
      levels,
      effects,
    })
  return true
}
export function mixerMoves(a: Song, b: Song) {
  if (
    a.rate !== b.rate ||
    a.grooves !== b.grooves ||
    a.chords !== b.chords ||
    a.tempo !== b.tempo ||
    a.meters !== b.meters ||
    a.picture !== b.picture ||
    a.vcas !== b.vcas ||
    a.clickSettings !== b.clickSettings ||
    a.loopFade !== b.loopFade ||
    a.loopEnabled !== b.loopEnabled ||
    a.loop.start !== b.loop.start ||
    a.loop.end !== b.loop.end ||
    a.tracks.length !== b.tracks.length
  )
    return
  const changes: MixerMove[] = []
  if (!trackMove(a.master, b.master, changes)) return
  for (let i = 0; i < a.tracks.length; i++) if (!trackMove(a.tracks[i], b.tracks[i], changes)) return
  return changes
}

/** Compare serializable graph values on the control thread. Shared
 * immutable references are skipped. Descriptive names and presentation
 * fields never affect whether a reference can safely inherit DSP state. */
export function sameRenderState(a: Song, b: Song): boolean {
  let visits = 0
  const equal = (x: unknown, y: unknown): boolean => {
    if (x === y) return true
    if (++visits > 500000 || !x || !y || typeof x !== 'object' || typeof y !== 'object') return false
    if (Array.isArray(x) || Array.isArray(y)) {
      if (!Array.isArray(x) || !Array.isArray(y) || x.length !== y.length) return false
      for (let i = 0; i < x.length; i++) if (!equal(x[i], y[i])) return false
      return true
    }
    const left = x as Record<string, unknown>,
      right = y as Record<string, unknown>
    const keys = new Set([...Object.keys(left), ...Object.keys(right)])
    for (const k of keys) {
      // Technique names are lookup keys for instrument mappings.
      if (k === 'name' && left.type !== 'key' && left.type !== 'cc' && left.type !== 'channel') continue
      if (k === 'height' || k === 'icon' || k === 'hidden' || k === 'locked') continue
      // An instrument's numeric color parameter changes the oscillator.
      if (k === 'color' && typeof left[k] !== 'number' && typeof right[k] !== 'number') continue
      if (k === 'notes' && !Array.isArray(left[k]) && !Array.isArray(right[k])) continue
      if (!equal(left[k], right[k])) return false
    }
    return true
  }
  return (
    a.rate === b.rate &&
    equal(a.grooves, b.grooves) &&
    equal(a.chords, b.chords) &&
    equal(a.tempo, b.tempo) &&
    equal(a.tracks, b.tracks) &&
    equal(a.master, b.master) &&
    equal(a.vcas, b.vcas)
  )
}
