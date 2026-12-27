import type { Instrument } from '../model'

/** One key per pad, in the same order as the drum editor. Multiple
 * velocity layers are allowed. This predicate loads no audio or DSP. */
export const padPitches = [36, 38, 42, 46, 37, 39, 44, 49, 41, 45, 47, 50, 51, 54, 56, 70] as const
export const bankIds = {
  studio: 'mixelry-studio-hits-v1',
  close: 'mixelry-close-room-v1',
  sub: 'mixelry-sub-pulse-v1',
  circuit: 'mixelry-circuit-v1',
  brush: 'mixelry-soft-brush-v1',
  wood: 'mixelry-woodwork-v1',
  metal: 'mixelry-foundry-v1',
  arena: 'mixelry-arena-v1',
} as const
export type KitKey = keyof typeof bankIds
const pads = new Set<number>(padPitches)
export function isDrumKit(instrument?: Instrument) {
  const zones = instrument?.zones
  if (instrument?.type !== 'sampler' || !zones || zones.length < pads.size) return false
  const mapped = new Set<number>()
  for (const zone of zones) {
    if (zone.low !== zone.high || zone.low !== zone.root || !pads.has(zone.low)) return false
    mapped.add(zone.low)
  }
  return mapped.size === pads.size
}
