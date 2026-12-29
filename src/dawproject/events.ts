import { id, newTrack } from '../domain'
import type { TempoMap } from '../engine/time'
import { type Controller, type Note, type MidiClip, type Track, type Lane } from '../model'
import { channelValue, type Registry } from './channels'
import { attr, children, integer, number, one, unit, unexpected, type Unit } from './xml'
import { at } from './timing'
import { type ExchangeReport, requireValid } from './types'

export type Window = {
  begin: number
  end: number
  origin: number
  basis: Unit
  placement?: Unit
  name: string
  enabled: boolean
  track?: Track
  color?: string
  incoming?: [number, number]
  outgoing?: [number, number]
  gain?: number
}
export type Reader = {
  map: TempoMap
  report: ExchangeReport
  registry: Registry
  visit: (n: number) => void
  clip: () => void
  events: (n: number) => void
}
function valuePoint(point: Element, control: number, units: string) {
  const value = number(point, 'value')
  const bend = control === -1
  const normalized = units === 'normalized' || units === 'linear'
  const raw = normalized ? (bend ? value * 16383 - 8192 : value * 127) : value
  const n = Math.round(raw)
  requireValid(n >= (bend ? -8192 : 0) && n <= (bend ? 8191 : 127), 'Invalid MIDI controller value.')
  return n
}
export function controlNumber(target: Element) {
  const kind = attr(target, 'expression')
  if (kind === 'channelController') return integer(target, 'controller', 0, 127)
  if (kind === 'programChange') return -2
  if (kind === 'channelPressure') return -3
  if (kind === 'polyPressure') return 128 + integer(target, 'key', 0, 127)
  if (kind === 'pitchBend') return -1
}
export function expressionNumber(cc: number) {
  if (cc === -1) return { expression: 'pitchBend' }
  if (cc === -2) return { expression: 'programChange' }
  if (cc === -3) return { expression: 'channelPressure' }
  if (cc >= 128 && cc < 256) return { expression: 'polyPressure', key: cc - 128 }
  if (cc >= 0 && cc < 128) return { expression: 'channelController', controller: cc }
}

export function automation(ctx: Reader, node: Element, scope: Window) {
  const { map, report, registry } = ctx
  const target = one(node, 'Target', true)!
  const key = attr(target, 'parameter')
  const parameter = registry.params.get(key)
  const units = unit(node, scope.basis)
  const mode = attr(node, 'unit', parameter?.units ?? '')
  if (!parameter) {
    if (attr(target, 'expression') === 'gain') {
      const items = children(node, 'RealPoint')
      if (items.length === 1 && number(items[0], 'time') === 0) return channelValue(items[0], 'gainDb', mode)
    }
    report.warn(
      scope.name || scope.track?.name || 'Arrangement',
      'Unsupported automation “' + (attr(target, 'expression') || key || 'unknown') + '” was omitted.',
    )
    return
  }
  const { track, param } = parameter
  if (scope.track && scope.track !== track) throw Error('Channel automation is attached to the wrong track.')
  requireValid(
    !track.automation.some((l) => l.param === param),
    'Duplicate channel automation on ' + track.name + '.',
  )
  const lane: Lane = { param, points: [] }
  const items = children(node, 'RealPoint')
  requireValid(items.length + 1 === node.childElementCount, 'Channel automation expects real points.')
  ctx.events(items.length)
  let last = -1,
    hold = false
  for (const p of items) {
    const t = at(map, scope.origin, number(p, 'time'), units)
    requireValid(t >= 0 && t >= last, 'Unordered channel automation.')
    last = t
    const frame = report.frame(t)
    const value = channelValue(p, param, mode)
    const prior = lane.points.at(-1)
    if (prior?.frame === frame) {
      lane.points.pop()
      report.warn(track.name, 'Multiple parameter changes at a sample were reduced to the last value.')
    } else if (prior && hold && frame > prior.frame + 1)
      lane.points.push({ frame: frame - 1, value: prior.value, curve: 0 })
    const interpolation = attr(p, 'interpolation', 'hold')
    requireValid(interpolation === 'hold' || interpolation === 'linear', 'Unsupported channel interpolation.')
    hold = interpolation === 'hold'
    lane.points.push({ frame, value, curve: 0 })
  }
  if (lane.points.length) {
    track.automation.push(lane)
    if (param === 'gainDb' && mode === 'linear' && lane.points.length > 1)
      report.warn(
        track.name,
        'Linear amplitude automation points were converted to dB. The curve between points can differ.',
      )
  }
}

export function readNotes(ctx: Reader, scope: Window, notes: Element[], controllers: Element[]) {
  const { report, map } = ctx
  const track = scope.track
  requireValid(track && track.kind !== 'master', 'A MIDI timeline needs an assigned track.')
  const origin = scope.origin
  const startTick = map.frameToTick(scope.begin)
  const endTick = Number.isFinite(scope.end) ? map.frameToTick(scope.end) : Infinity
  const events: Controller[] = [],
    result: Note[] = []
  let length = 1
  for (const data of notes) {
    unexpected(data, ['Note'], report, track.name)
    const units = unit(data, scope.basis)
    const list = children(data, 'Note')
    ctx.events(list.length)
    for (const p of list) {
      const pos = number(p, 'time'),
        dur = number(p, 'duration')
      requireValid(dur > 0, 'A note must have positive duration.')
      const start = map.frameToTick(at(map, origin, pos, units))
      const stop = map.frameToTick(at(map, origin, pos + dur, units))
      requireValid(Number.isFinite(stop) && Number.isFinite(start) && stop > start, 'Invalid MIDI timing.')
      const channel = integer(p, 'channel', 0, 15),
        pitch = integer(p, 'key', 0, 127)
      const vel = number(p, 'vel', 1),
        rel = number(p, 'rel', 0)
      requireValid(vel >= 0 && vel <= 1 && rel >= 0 && rel <= 1, 'Note velocities must be normalized.')
      if (p.childElementCount) report.warn(track.name, 'Per-note modulation was omitted.')
      if (stop <= startTick || start >= endTick) continue
      if (start < startTick - 1e-6 || stop > endTick + 1e-6)
        report.warn(track.name, 'Notes crossing a clip boundary were trimmed to the audible range.')
      if (!vel) {
        report.warn(track.name, 'Zero-velocity note omitted.')
        continue
      }
      const tick = Math.max(0, start - startTick)
      const duration = Math.min(stop, endTick) - startTick - tick
      if (duration <= 0) continue
      if (
        Math.abs(vel * 127 - Math.round(vel * 127)) > 0.0001 ||
        Math.abs(rel * 127 - Math.round(rel * 127)) > 0.0001
      )
        report.warn(track.name, 'Normalized note velocity was rounded to the nearest MIDI step.')
      result.push({
        id: id(),
        tick,
        duration,
        channel,
        pitch,
        velocity: Math.max(1, Math.round(vel * 127)),
        ...(p.hasAttribute('rel') ? { releaseVelocity: Math.round(rel * 127) } : {}),
      })
      length = Math.max(length, tick + duration)
    }
  }
  for (const data of controllers) {
    const target = one(data, 'Target', true)!
    const cc = controlNumber(target)
    requireValid(cc !== undefined, 'Unknown MIDI expression.')
    const channel = integer(target, 'channel', 0, 15, 0)
    const units = unit(data, scope.basis),
      valueUnits = attr(data, 'unit')
    ctx.events(data.childElementCount - 1)
    for (const p of data.children) {
      if (p.tagName === 'Target') continue
      if (!['RealPoint', 'IntegerPoint', 'EnumPoint'].includes(p.tagName)) {
        report.warn(track.name, 'Unsupported MIDI expression point was omitted.')
        continue
      }
      const t = map.frameToTick(at(map, origin, number(p, 'time'), units))
      requireValid(Number.isFinite(t), 'Invalid MIDI controller time.')
      if (t < startTick - 1e-6 || t >= endTick) continue
      const tick = Math.max(0, t - startTick)
      const value = valuePoint(p, cc, p.tagName === 'RealPoint' ? valueUnits || 'normalized' : 'integer')
      events.push({ channel, tick, cc, value })
      length = Math.max(length, tick + 1)
      if (attr(p, 'interpolation') === 'linear')
        report.warn(track.name, 'Continuous MIDI controller curves became discrete events.')
    }
  }
  if (!result.length && !events.length) return
  const lengthTicks = Number.isFinite(endTick) ? endTick - startTick : length
  const start = report.frame(scope.begin)
  const end = report.frame(map.exactFrame(startTick + lengthTicks))
  requireValid(lengthTicks > 0 && end > start, 'A MIDI clip is shorter than one project sample.')
  ctx.clip()
  const clip: MidiClip = {
    kind: 'midi',
    id: id(),
    name: scope.name || track.name,
    start,
    length: end - start,
    startTick,
    lengthTicks,
    notes: result.sort((a, b) => a.tick - b.tick),
    controllers: events.sort((a, b) => a.tick - b.tick),
    fadeIn: 0,
    fadeOut: 0,
    gainDb: scope.gain ?? 0,
    muted: !scope.enabled,
    ...(scope.color ? { color: scope.color } : {}),
  }
  if (scope.incoming || scope.outgoing) report.warn(track.name, 'MIDI clip fades require a print.')
  if (!track.instrument) {
    if (track.kind === 'audio') track.kind = 'instrument'
    track.instrument = newTrack('instrument', 'Synth').instrument
  }
  track.clips.push(clip)
  report.midiClips++
  report.notes += result.length
  report.controllers += events.length
}
