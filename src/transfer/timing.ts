import { musicalTick, rescaleClipAutomation } from '../domain'
import { TempoMap } from '../engine/time'
import type { Clip, Lane, MidiHidden, Pattern, Song } from '../model'

export type Placement = { basis: 'seconds' | 'beats'; offset: number }

/** Preserve audio sample rate and duration. Musical placement moves audio
 * starts only. MIDI can preserve its grid or its performance in seconds. */
export function transferTiming(
  source: Song,
  current: Song,
  placement: Placement,
  signed = false,
  sourceMap = new TempoMap(source.tempo),
  targetMap = new TempoMap(current.tempo),
) {
  const { basis, offset } = placement
  if (!Number.isSafeInteger(offset) || (!signed && offset < 0) || Math.abs(offset) > 1e12)
    throw Error('Choose a valid destination start.')
  const same =
    source.tempo === current.tempo ||
    (!signed && JSON.stringify(source.tempo) === JSON.stringify(current.tempo))
  const shift = basis === 'beats' ? musicalTick(targetMap, offset) : 0
  const tick = (n: number) => targetMap.frameToTick(sourceMap.exactFrame(n) + offset)
  const at = (frame: number) =>
    basis === 'seconds' ? frame + offset : targetMap.tickToFrame(sourceMap.frameToTick(frame) + shift)
  const lanes = (lanes?: Lane[]) => {
    if (!offset && (same || basis === 'seconds')) return
    for (const lane of lanes ?? []) for (const point of lane.points) point.frame = at(point.frame)
  }
  function clip(c: Clip) {
    if (!offset && same) return
    const original = c.start,
      length = c.length
    const startTick = c.startTick ?? musicalTick(sourceMap, c.start)
    const start = basis === 'beats' ? targetMap.tickToFrame(startTick + shift) : original + offset
    c.start = start
    if (c.kind === 'audio') {
      if (c.startTick !== undefined) {
        c.startTick = basis === 'beats' ? startTick + shift : musicalTick(targetMap, start)
        if (c.lengthTicks !== undefined) c.lengthTicks = targetMap.frameToTick(start + length) - c.startTick
      }
    } else if (basis === 'beats') {
      c.startTick = startTick + shift
      const size = Math.max(1, targetMap.tickToFrame(c.startTick + c.lengthTicks) - start)
      rescaleClipAutomation(c, size)
      c.fadeIn = (c.fadeIn * size) / length
      c.fadeOut = (c.fadeOut * size) / length
      c.length = size
    } else {
      const nextTick = tick(startTick)
      const win = c.midiWindow
      const base = startTick - (win?.before ?? 0)
      const localBase = tick(base)
      const time = (value: number) => tick(startTick + value) - nextTick
      const stored = (value: number) => tick(base + value) - localBase
      const remap = (event: { tick: number; duration?: number }, map: (v: number) => number) => {
        const old = event.tick
        event.tick = map(old)
        if (event.duration !== undefined) event.duration = map(old + event.duration) - event.tick
      }
      const mapPart = (part: Pick<Pattern, 'notes' | 'controllers'>, hidden?: MidiHidden) => {
        for (const n of part.notes) remap(n, time)
        for (const p of part.controllers) remap(p, time)
        for (const cut of hidden?.cuts ?? []) remap(cut, stored)
        for (const n of hidden?.notes ?? []) remap(n.note, stored)
        for (const p of hidden?.controllers ?? []) remap(p.event, stored)
      }
      mapPart(c, win?.active)
      for (const part of c.variations ?? []) mapPart(part, part.midiHidden)
      if (win) {
        win.before = nextTick - localBase
        win.after = time(c.lengthTicks + win.after) - time(c.lengthTicks)
      }
      c.startTick = Math.max(0, nextTick)
      c.lengthTicks = time(c.lengthTicks)
    }
    if (c.start < 0 || c.start + c.length > 1e12)
      throw Error('An imported clip would exceed the project timeline.')
  }
  return {
    clip,
    lanes,
    same,
    chordTick: (value: number) => (basis === 'beats' ? value + shift : tick(value)),
  }
}
