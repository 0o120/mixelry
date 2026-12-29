import { clamp, mapSource, musicalTick, rescaleClipAutomation, sliceClip } from './domain'
import type { TempoMap } from './engine/time'
import { stretchMidiWindow } from './midi-window'
import {
  RATE,
  type AudioClip,
  type Clip,
  type MidiClip,
  type Pattern,
  type StretchSource,
  type Project,
} from './model'

export type Edge = 'start' | 'end'
export type EdgePreview = {
  displayRatio?: number
  clips: Map<string, Clip>
  ratio: number
  length: number
  trim?: boolean
  repeat?: import('./edge-loops').EdgeLoop
  side: Edge
  x: number
  y: number
}
const cleanTick = (x: number) => (Math.abs(x - Math.round(x)) < 1e-7 ? Math.round(x) : x)

/** Project frames are authoritative for edge edits. Resolve each note edge
 * independently through the tempo map to preserve timing through ramps. */
function midi(c: MidiClip, start: number, length: number, map: TempoMap): MidiClip {
  const startTick = musicalTick(map, start),
    endTick = musicalTick(map, start + length)
  const lengthTicks = cleanTick(endTick - startTick)
  const oldLeft = map.exactFrame(c.startTick),
    oldWidth = map.exactFrame(c.startTick + c.lengthTicks) - oldLeft
  if (lengthTicks <= 0 || oldWidth <= 0) throw Error('Choose a longer MIDI clip.')
  function signed(tick: number) {
    if (!tick) return 0
    if (tick === c.lengthTicks) return lengthTicks
    const f = (map.exactFrame(c.startTick + tick) - oldLeft) / oldWidth
    return cleanTick(map.frameToTick(start + length * f) - startTick)
  }
  const retime = (tick: number) => Math.max(0, signed(tick))
  const scale = (p: Pick<Pattern, 'notes' | 'controllers'>) => ({
    notes: p.notes.map((n) => {
      const tick = retime(n.tick)
      const duration = cleanTick(retime(n.tick + n.duration) - tick)
      return { ...n, tick, duration: Math.max(1e-6, duration) }
    }),
    controllers: p.controllers.map((e) => ({ ...e, tick: retime(e.tick) })),
  })
  return stretchMidiWindow(
    c,
    {
      ...c,
      ...scale(c),
      start,
      startTick,
      lengthTicks,
      variations: c.variations?.map((v) => ({ ...v, ...scale(v) })),
    },
    signed,
  )
}
export function resized(c: Clip, start: number, length: number, map: TempoMap): Clip {
  if (start === c.start && length === c.length) return c
  const ratio = length / c.length
  const result: Clip =
    c.kind === 'midi'
      ? midi(c, start, length, map)
      : {
          ...c,
          start,
          speed: c.speed / ratio,
          ...(c.warp ? { warp: c.warp.map((p) => ({ ...p, frame: p.frame * ratio })) } : {}),
          ...(c.startTick !== undefined
            ? {
                startTick: musicalTick(map, start),
                lengthTicks: musicalTick(map, start + length) - musicalTick(map, start),
              }
            : {}),
        }
  rescaleClipAutomation(result, length)
  result.length = length
  result.fadeIn = clamp(Math.round(c.fadeIn * ratio), 0, length)
  result.fadeOut = clamp(Math.round(c.fadeOut * ratio), 0, length)
  delete result.group
  return result
}
export function stretchBounds(clips: Clip[], side: Edge) {
  let hi = 16,
    lo = 1 / 16
  for (const c of clips) {
    hi = Math.min(hi, (side === 'start' ? c.start + c.length : 1e12 - c.start) / c.length)
    lo = Math.max(lo, 1 / c.length)
  }
  return { lo, hi }
}
export function scaleAtEdge(clips: Clip[], anchor: Clip, side: Edge, destination: number, map: TempoMap) {
  const size = side === 'start' ? anchor.start + anchor.length - destination : destination - anchor.start
  const { lo, hi } = stretchBounds(clips, side)
  const ratio = clamp(size / anchor.length, lo, hi)
  const results = new Map<string, Clip>()
  for (const c of clips) {
    const length = Math.max(1, Math.round(c.length * ratio))
    const start = side === 'start' ? c.start + c.length - length : c.start
    results.set(c.id, resized(c, start, length, map))
  }
  return { clips: results, ratio, length: results.get(anchor.id)!.length }
}
export function stretchRoot(c: AudioClip): AudioClip {
  const r = c.stretchSource
  if (
    !r ||
    r.rendered !== c.assetId ||
    r.renderedLength !== c.length ||
    Math.abs(c.offset - (r.renderOffset ?? 0)) > 1e-7 ||
    c.speed !== 1 ||
    c.warp?.length
  )
    return c
  return {
    ...c,
    assetId: r.assetId,
    length: r.length,
    offset: r.offset,
    speed: r.speed,
    warp: r.warp,
    stretchSource: undefined,
  }
}
/** Change the source only after all selected renders have completed. A
 * return to the original duration can attach the exact original slice. */
export function printedClip(
  preview: AudioClip,
  source: AudioClip,
  assetId?: string,
  renderOffset = 0,
): AudioClip {
  const c = { ...preview }
  if (!assetId) {
    c.assetId = source.assetId
    c.offset = source.offset
    c.speed = source.speed
    if (source.warp?.length) c.warp = source.warp.map((point) => ({ ...point }))
    else delete c.warp
    delete c.stretchSource
  } else {
    const ref: StretchSource = {
      assetId: source.assetId,
      rendered: assetId,
      renderedLength: c.length,
      ...(renderOffset ? { renderOffset } : {}),
      length: source.length,
      speed: source.speed,
      offset: source.offset,
      ...(source.warp?.length ? { warp: source.warp.map((point) => ({ ...point })) } : {}),
    }
    c.assetId = assetId
    c.speed = 1
    c.offset = renderOffset
    c.stretchSource = ref
    delete c.warp
  }
  return c
}

type Assets = Project['assets']

/** Convert the visible window of a printed stretch back to native source
 * coordinates. This is a view for the drag/preview, never a replacement
 * for the finished high-quality audio. The unclipped warp remains in the
 * source reference even if a later cut removed an anchor. */
export function sourceWindow(c: AudioClip, assets: Assets, forTrim = false): AudioClip {
  const r = c.stretchSource
  if (!r || r.rendered !== c.assetId) return c
  const rate = assets[r.assetId]?.rate
  if (!rate || rate !== assets[c.assetId]?.rate)
    throw Error('Relink the original recording before changing this clip.')
  const scale = r.length / r.renderedLength
  const root = { ...c, assetId: r.assetId, offset: r.offset, speed: r.speed, length: r.length, warp: r.warp }
  const position = (frame: number) =>
    (((mapSource(c, rate, frame) - (r.renderOffset ?? 0)) * RATE) / rate) * scale
  const source = (frame: number) => mapSource(root, rate, position(frame))
  const view: AudioClip = {
    ...c,
    assetId: r.assetId,
    offset: Math.max(0, source(0)),
    speed: c.speed * r.speed * scale,
  }
  delete view.stretchSource
  delete view.warp
  if (r.warp?.length || c.warp?.length) {
    const frames = new Set<number>([0, c.length, ...(c.warp ?? []).map((p) => p.frame)])
    // At a trim boundary the previously hidden root anchors still
    // determine both the newly exposed timing and the source limit.
    // Retain them temporarily and let sliceClip cut the new exact window.
    const pins = c.warp
    let i = 1
    for (const pin of r.warp ?? []) {
      const native = (r.renderOffset ?? 0) + ((pin.frame / scale) * rate) / RATE
      let at = ((native - c.offset) * RATE) / (c.speed * rate)
      if (pins && pins.length > 1) {
        while (i < pins.length - 1 && pins[i].source < native) i++
        const a = pins[i - 1],
          b = pins[i]
        at = a.frame + ((native - a.source) * (b.frame - a.frame)) / (b.source - a.source)
      }
      if (Math.abs(at) < 1e-6 || Math.abs(at - c.length) < 1e-6) continue
      if (forTrim || (at > 0 && at < c.length)) frames.add(at)
    }
    let last = -Infinity
    view.warp = []
    for (const frame of [...frames].sort((a, b) => a - b)) {
      if (frame - last < 1e-6 && frame !== c.length) continue
      view.warp.push({ frame, source: source(frame) })
      last = frame
    }
  }
  return view
}

/** Rebuild a source slice at its pre-stretch length. Its exact native
 * endpoints are invariant, including cuts between two project samples. */
export function originalSlice(c: AudioClip, view: AudioClip) {
  const r = c.stretchSource
  const ratio = r && r.rendered === c.assetId ? r.length / r.renderedLength : 1
  if (!r && c.speed === 1) return view
  // Undo the player's rate as well as the print's duration change. This
  // keeps the native endpoints fixed on a varispeed clip or a partial cut.
  const length = Math.max(1, Math.round(view.length * c.speed * ratio))
  const result = { ...view, length, speed: (view.speed * view.length) / length }
  if (view.warp) result.warp = view.warp.map((p) => ({ ...p, frame: (p.frame * length) / view.length }))
  delete result.stretchSource
  delete result.linkedStretch
  return result
}

export function originalInput(c: AudioClip, assets: Assets) {
  const whole = stretchRoot(c)
  if (whole !== c) return whole
  return originalSlice(c, sourceWindow(c, assets))
}

/** Limit an overshooting pointer to real audio on the correct side of
 * the original tape, even for reversed material. */
export function trimRoom(c: AudioClip, side: Edge, assets: Assets) {
  const a = assets[c.assetId]
  const atStart = (side === 'start') !== !!c.reverse
  const pins = c.warp
  const i = atStart ? 1 : (pins?.length ?? 0) - 1
  const slope =
    pins && pins.length > 1
      ? (pins[i].source - pins[i - 1].source) / (pins[i].frame - pins[i - 1].frame)
      : (c.speed * a.rate) / RATE
  if (!(slope > 0 && Number.isFinite(slope))) return 0
  const first = pins?.[0],
    last = pins?.at(-1)
  const distance = atStart
    ? (first?.source ?? c.offset) / slope - (first?.frame ?? 0)
    : (a.frames - (last?.source ?? mapSource(c, a.rate, c.length))) / slope +
      (last?.frame ?? c.length) -
      c.length
  return Math.max(0, Math.floor(distance + 1e-6))
}
export function trimWindow(c: AudioClip, side: Edge, dest: number, map: TempoMap, assets: Assets) {
  const view = sourceWindow(c, assets, true)
  const room = trimRoom(view, side, assets)
  const end = c.start + c.length
  const range =
    side === 'start'
      ? { start: clamp(dest, Math.max(0, c.start - room), end - 1), end }
      : { start: c.start, end: clamp(dest, c.start + 1, Math.min(1e12, end + room)) }
  return range.start === c.start && range.end === end
    ? sourceWindow(c, assets)
    : (sliceClip(view, range, map, assets) as AudioClip)
}
