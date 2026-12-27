import { clamp } from './domain'
import type { MidiClip, Note } from './model'

export const VELOCITY = -99,
  RELEASE = -98,
  CHANCE = -97
export function expressionRange(cc: number) {
  if (cc === -1) return [-8192, 8191] as const
  if (cc === VELOCITY) return [1, 127] as const
  if (cc === CHANCE) return [0, 100] as const
  return [0, 127] as const
}
export function noteValue(n: Note, cc: number) {
  if (cc === RELEASE) return n.releaseVelocity ?? 0
  if (cc === CHANCE) return Math.round((n.probability ?? 1) * 100)
  return n.velocity
}
export function editExpression(
  clip: MidiClip,
  cc: number,
  channel: number,
  step: number,
  values: Map<number, number>,
  selected?: Set<string>,
) {
  if (!values.size) return
  const [min, max] = expressionRange(cc)
  const level = (v: number) => Math.round(clamp(v, min, max))
  if (cc <= CHANCE) {
    for (const n of clip.notes) {
      if (selected?.size && !selected.has(n.id)) continue
      const value = values.get(Math.round(n.tick / step) * step)
      if (value === undefined) continue
      if (cc === VELOCITY) n.velocity = level(value)
      else if (cc === RELEASE) n.releaseVelocity = level(value)
      else n.probability = level(value) / 100
    }
  } else {
    clip.controllers = clip.controllers.filter(
      (e) => e.cc !== cc || e.channel !== channel || !values.has(e.tick),
    )
    for (const [tick, value] of values) clip.controllers.push({ cc, channel, tick, value: level(value) })
    clip.controllers.sort((a, b) => a.tick - b.tick)
  }
}

export function drawStroke(
  values: Map<number, number>,
  from: number,
  to: number,
  value: number,
  step: number,
) {
  const initial = values.get(from) ?? value
  if (step > 0 && to !== from) {
    const delta = Math.sign(to - from) * step
    const count = Math.floor(Math.abs(to - from) / step)
    if (count > 65536) throw Error('Zoom in before drawing this controller range.')
    for (let i = 1; i <= count; i++) {
      const at = from + i * delta
      values.set(at, Math.round(initial + ((value - initial) * (at - from)) / (to - from)))
    }
  }
  values.set(to, Math.round(value))
}
