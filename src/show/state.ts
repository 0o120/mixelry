import type { Asset } from '../model'
import { validRelease, type Master } from '../release/state'

export type ShowCue = Master & {
  notes: string
  after: 'hold' | 'advance'
  patchId?: string
  carry?: boolean
  bpm?: number
}
export type Show = { name: string; items: ShowCue[] }

export function validShow(set: Show, assets: Record<string, Asset>) {
  return (
    !!set &&
    validRelease({ title: set.name, artist: '', items: set.items }, assets) &&
    set.items.every(
      (c) =>
        typeof c.notes === 'string' &&
        c.notes.length <= 512 &&
        ['advance', 'hold'].includes(c.after) &&
        (c.patchId === undefined ||
          (typeof c.patchId === 'string' && c.patchId.length > 0 && c.patchId.length <= 256)) &&
        (c.bpm === undefined || (Number.isFinite(c.bpm) && c.bpm >= 20 && c.bpm <= 400)) &&
        (c.carry === undefined || typeof c.carry === 'boolean'),
    )
  )
}
