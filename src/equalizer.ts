import { filterCoefficients, effectSpecs, type Coefficients } from './engine/effects'
import { clamp, fx } from './domain'
import type { Effect, Track } from './model'

export const tones = ['highpass', 'lowShelf', 'eq', 'notch', 'highShelf', 'lowpass']
export const isBand = (e: Effect) => tones.includes(e.type) && Object.hasOwn(effectSpecs, e.type)
export const bandName: Record<string, string> = {
  highpass: 'Low cut',
  lowShelf: 'Low shelf',
  eq: 'Bell',
  notch: 'Notch',
  highShelf: 'High shelf',
  lowpass: 'High cut',
}
export function filterBand(type: string, hz?: number, amount = 0) {
  if (!tones.includes(type)) throw Error('Choose an EQ shape.')
  const e = fx(type)
  e.params.freq = clamp(
    Math.round(
      hz ??
        (type === 'highpass'
          ? 60
          : type === 'lowpass'
            ? 14000
            : type === 'highShelf'
              ? 7000
              : type === 'lowShelf'
                ? 110
                : 1000),
    ),
    20,
    20000,
  )
  if ('gain' in e.params) e.params.gain = clamp(Math.round(amount * 10) / 10, -24, 24)
  return e
}
export function removeInsert(track: Track, effectId: string) {
  const prefix = 'fx:' + effectId + ':'
  track.effects = track.effects.filter((e) => e.id !== effectId)
  track.automation = track.automation.filter((l) => !l.param.startsWith(prefix))
  for (const m of track.macros ?? []) m.targets = m.targets.filter((t) => !t.param.startsWith(prefix))
}
export function frequencyX(hz: number, maximum = 20000) {
  return Math.log(clamp(hz, 20, maximum) / 20) / Math.log(maximum / 20)
}
export function xFrequency(x: number, maximum = 20000) {
  return Math.round(20 * (maximum / 20) ** clamp(x, 0, 1))
}
type Branch = { coef: Coefficients; wet: number }
/** Compose the static complex transfer of serial filters and equal-weight
 * parallel branches. Non-EQ members count as unity in the EQ-only trace. */
export function response(effects: Effect[], rate: number) {
  const groups: (Branch | undefined)[][] = []
  for (let i = 0; i < effects.length;) {
    const key = effects[i].parallel
    const group: (Branch | undefined)[] = []
    do {
      const e = effects[i++]
      if (!e.enabled || e.wet === 0 || !Object.hasOwn(effectSpecs, e.type)) continue
      const p = effectSpecs[e.type].params
      if (!isBand(e)) group.push(undefined)
      else
        group.push({
          coef: filterCoefficients(
            e.type,
            rate,
            e.params.freq ?? p.freq.default,
            e.params.q ?? p.q.default,
            e.params.gain ?? 0,
          ),
          wet: clamp(e.wet ?? 1, 0, 1),
        })
    } while (key && i < effects.length && effects[i].parallel === key)
    if (group.some(Boolean)) groups.push(group)
  }
  return (freq: number) => {
    const w = (2 * Math.PI * freq) / rate
    const a = Math.cos(w),
      b = -Math.sin(w),
      aa = 2 * a * a - 1,
      bb = 2 * b * a
    let db = 0
    for (const group of groups) {
      let re = 0,
        im = 0
      for (const branch of group) {
        if (!branch) {
          re++
          continue
        }
        const { wet, coef: c } = branch
        const x = c.b0 + c.b1 * a + c.b2 * aa,
          y = c.b1 * b + c.b2 * bb
        const u = 1 + c.a1 * a + c.a2 * aa,
          v = c.a1 * b + c.a2 * bb
        const denom = u * u + v * v || 1e-26
        re += 1 - wet + (wet * (x * u + y * v)) / denom
        im += (wet * (y * u - x * v)) / denom
      }
      db += 10 * Math.log10(Math.max(1e-20, (re * re + im * im) / (group.length * group.length)))
    }
    return db
  }
}
