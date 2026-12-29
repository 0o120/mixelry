import { TempoMap } from '../engine/time'
import { PPQ, RATE, type Song, type Tempo, type Meter } from '../model'
import { attr, children, integer, number, one, unit, type Unit } from './xml'
import { requireValid, type ExchangeReport } from './types'

export function at(map: TempoMap, origin: number, t: number, units: Unit) {
  return units === 'seconds' ? origin + t * RATE : map.exactFrame(map.frameToTick(origin) + t * PPQ)
}
export function local(map: TempoMap, origin: number, frame: number, units: Unit) {
  return units === 'seconds'
    ? (frame - origin) / RATE
    : (map.frameToTick(frame) - map.frameToTick(origin)) / PPQ
}
function bpm(n: number) {
  requireValid(n >= 1 && n <= 1000, 'Tempo must be between 1 and 1000 BPM.')
  return n
}
function meter(source: Element, tick: number): Meter {
  return { tick, beats: integer(source, 'numerator', 1, 256), unit: integer(source, 'denominator', 1, 1024) }
}
function points(node: Element, tag: string, parameter: Element | undefined) {
  const target = one(node, 'Target', true)!
  const key = attr(target, 'parameter')
  requireValid(!key || key === attr(parameter, 'id'), 'Automation references the wrong transport parameter.')
  const list = children(node, tag)
  requireValid(
    list.length + 1 === node.childElementCount && list.length <= 4096,
    'Unsupported or oversized transport automation.',
  )
  let last = -1
  return list.map((p) => {
    const time = number(p, 'time')
    requireValid(time >= 0 && time > last, 'Transport automation requires increasing nonnegative times.')
    last = time
    return { node: p, time }
  })
}

export function readTiming(song: Song, root: Element, arrangement: Element, report: ExchangeReport) {
  const transport = one(root, 'Transport')
  const initial = one(transport, 'Tempo')
  const initialMeter = one(transport, 'TimeSignature')
  if (initial) requireValid(attr(initial, 'unit') === 'bpm', 'Transport tempo needs BPM units.')
  const tempo: Tempo[] = [{ bpm: initial ? bpm(number(initial, 'value')) : 120, tick: 0 }]
  const meters: Meter[] = [initialMeter ? meter(initialMeter, 0) : { tick: 0, beats: 4, unit: 4 }]
  const changes = one(arrangement, 'TempoAutomation')
  if (changes) {
    requireValid(attr(changes, 'unit', 'bpm') === 'bpm', 'Unsupported tempo automation units.')
    const units = unit(changes, 'beats')
    let before = 0
    for (const { node, time } of points(changes, 'RealPoint', initial)) {
      const value = bpm(number(node, 'value'))
      const mode = attr(node, 'interpolation', 'hold')
      requireValid(mode === 'hold' || mode === 'linear', 'Unsupported tempo interpolation.')
      const last = tempo[tempo.length - 1]
      let tick = time * PPQ
      if (units === 'seconds') {
        const dt = time - before
        if (dt > 0 && last.ramp && last.bpm !== value) {
          // A ramp linear in seconds differs from mixelry's beat-linear ramp.
          // Piecewise interval averages retain the exact integrated beat count.
          const steps = Math.min(128, Math.max(2, Math.ceil(dt * 10)))
          const delta = (value - last.bpm) / steps
          const start = last.tick,
            initialBpm = last.bpm
          tempo.pop()
          for (let i = 0; i < steps; i++) {
            const tick = start + (dt * (i / steps) * (initialBpm + (delta * i) / 2) * PPQ) / 60
            tempo.push({ tick, bpm: initialBpm + delta * (i + 0.5) })
          }
          tick = start + (dt * (initialBpm + value) * PPQ) / 120
          report.warn(
            'Tempo',
            'A seconds-based linear tempo ramp was approximated with steps. Its endpoint beat count is retained.',
          )
        } else tick = last.tick + (dt * last.bpm * PPQ) / 60
      }
      if (!time) tempo.pop()
      tempo.push({ tick, bpm: value, ...(mode === 'linear' ? { ramp: true } : {}) })
      before = time
      requireValid(tempo.length <= 16000, 'Tempo automation is too dense.')
    }
  } else if (!initial) report.warn('Transport', 'Tempo was absent. The session starts at 120 BPM.')
  song.tempo = tempo
  const map = new TempoMap(tempo)
  const signatures = one(arrangement, 'TimeSignatureAutomation')
  if (signatures) {
    const units = unit(signatures, 'beats')
    for (const { node, time } of points(signatures, 'TimeSignaturePoint', initialMeter)) {
      const tick = units === 'seconds' ? map.frameToTick(time * RATE) : time * PPQ
      if (!time) meters.pop()
      meters.push(meter(node, tick))
    }
  } else if (!initialMeter) report.warn('Transport', 'Meter was absent. The session starts in 4/4.')
  song.meters = meters
  return map
}
