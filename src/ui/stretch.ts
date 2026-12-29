import type { PointerEvent } from 'react'
import { midiRoom } from '../midi-window'
import { planLoop } from '../edge-loops'
import type { EdgePreview } from '../stretch-edit'
import { clamp, clipSelection, sliceClip, id } from '../domain'
import { RATE, type Clip, type Track } from '../model'
import { matchedClips } from '../folders'
import { scaleAtEdge, stretchRoot, trimRoom, sourceWindow, type Edge } from '../stretch-edit'
import { stretchSelection } from '../stretch-command'
import type { Studio } from '../studio'
import { edgeDrag } from './edgeDrag'
import { clipTiming } from '../clip-time'

export function stretchInputs(u: Studio, ids: string[]) {
  if (!ids.length) throw Error('Select at least one clip to stretch.')
  if (u.timingLocked || u.job) throw Error('Finish recording or processing before stretching clips.')
  if (u.audition) throw Error('Finish previewing versions before stretching clips.')
  if (u.files.readOnly) throw Error(u.files.readOnlyReason)
  const refs = clipSelection(u.arrangement, ids)
  if (refs.length !== ids.length) throw Error('Select clips in the active arrangement first.')
  for (const item of refs) {
    if (item.track.locked) throw Error('Unlock or exclude ' + item.track.name + ' before stretching.')
    if (item.clip.kind === 'audio') {
      if (item.clip.picture) throw Error('Detach the linked picture before stretching its audio.')
      if (!u.sources[item.clip.stretchSource?.assetId ?? stretchRoot(item.clip).assetId])
        throw Error('Relink the source for ' + item.clip.name + ' before stretching.')
    }
  }
  return refs.map((r) => u.stretches.current(r.clip))
}

/** The waveform follows the pointer. On release the monitor uses the
 * native source until the worker supplies the complete high-quality file. */
export function beginStretch(
  e: PointerEvent<HTMLElement>,
  u: Studio,
  t: Track,
  c: Clip,
  side: Edge,
  trim = false,
) {
  e.preventDefault()
  e.stopPropagation()
  if (!u.writable()) return
  if (u.job || u.timingLocked || u.edgePreview)
    return u.warn('Finish the current operation before stretching clips.')
  if (u.writer.armed) u.writer.disarm()
  u.commitPreview()
  const prior = u.selected,
    track = u.trackId,
    notes = u.noteSelection,
    origin = u.origin
  const ids = trim
    ? prior.includes(c.id)
      ? [...new Set([c.id, ...prior])]
      : matchedClips(u.arrangement, t, c.id)
    : e.shiftKey
      ? [...new Set([c.id, ...prior])]
      : [c.id]
  let initial: Clip[]
  try {
    initial = stretchInputs(u, ids)
  } catch (error) {
    return u.warn(error)
  }
  if (initial.some((c) => c.kind === 'audio' && (!trim || c.stretchSource)))
    void import('../engine/stretch')
      .then((m) => m.warmStretch())
      .catch(() => {
        /* explicit render reports loading failures */
      })
  const anchor = side === 'start' ? c.start : c.start + c.length
  const ppf = u.pps / RATE
  const project = u.project
  u.selected = ids
  u.trackId = t.id
  if (prior[0] !== c.id) u.noteSelection = []
  const host = e.currentTarget.closest('.timeline') ?? e.currentTarget
  if (!trim) host.classList.add('stretch-drag')
  if (u.stretches.busy)
    u.edgePreview = {
      clips: new Map(initial.map((c) => [c.id, c])),
      ratio: 1,
      length: c.length,
      side,
      trim,
      x: e.clientX,
      y: e.clientY,
    }
  u.notify()
  let moved = false
  let previous: number | undefined
  const restore = () => {
    host.classList.remove('stretch-drag')
    u.edgePreview = undefined
    u.snapGuide = undefined
    if (project === u.project) {
      u.selected = prior
      u.trackId = track
      u.noteSelection = notes
      u.scroll(origin)
    }
    u.notify()
  }
  // A normal trim moves the selected edges by the same frame distance.
  // The shortest available handle bounds the complete selection.
  const windows = trim
    ? initial.map((v) => (v.kind === 'audio' ? sourceWindow(v, u.project.assets, true) : v))
    : []
  let shorten = Infinity,
    extend = Infinity
  for (const v of windows) {
    shorten = Math.min(shorten, v.length - 1)
    extend = Math.min(extend, side === 'start' ? v.start : 1e12 - v.start - v.length)
    if (v.kind === 'audio') extend = Math.min(extend, trimRoom(v, side, u.project.assets))
  }
  const hiddenFrames = c.kind === 'midi' ? midiRoom(c, 'end', u.map) : 0
  const loopIds: string[] = [],
    link = c.group ?? id()
  function trimAt(dest: number, bypass: boolean) {
    const canLoop =
      !bypass &&
      side === 'end' &&
      u.edgeRepeat &&
      initial.length === 1 &&
      (c.kind === 'audio' || hiddenFrames > 0 || c.notes.length > 0 || c.controllers.length > 0)
    const amount = (dest - anchor) * (side === 'start' ? -1 : 1)
    const change = clamp(
      amount,
      -shorten,
      canLoop && c.kind === 'midi' ? Math.min(hiddenFrames, extend) : extend,
    )
    const clips = new Map<string, Clip>()
    if (!change) for (const v of initial) clips.set(v.id, v)
    else
      for (const v of windows) {
        const start = side === 'start' ? v.start - change : v.start
        const end = side === 'end' ? v.start + v.length + change : v.start + v.length
        clips.set(v.id, sliceClip(v, { start, end }, u.map, u.project.assets, false, true))
      }
    const body = clips.get(c.id)!
    const repeat =
      canLoop && dest > body.start + body.length
        ? planLoop(body, t.id, dest, u.map, u.project.assets, loopIds, link)
        : undefined
    return { clips, repeat, length: repeat ? dest - c.start : body.length, ratio: 1 }
  }
  function update(m: globalThis.PointerEvent) {
    if (project !== u.project) return
    const dx = m.clientX - e.clientX
    if (!moved && Math.abs(dx) < 2) return
    moved = true
    const delta = Math.round(dx / ppf) + u.origin - origin
    const dest = delta === 0 ? anchor : u.snapped(anchor + delta, trim ? m.shiftKey : m.altKey, anchor, ids)
    if (previous === dest && u.edgePreview?.x === m.clientX && u.edgePreview.y === m.clientY) return
    try {
      const result: Pick<EdgePreview, 'clips' | 'ratio' | 'length' | 'repeat'> =
        !trim && previous === dest && u.edgePreview
          ? u.edgePreview
          : trim
            ? trimAt(dest, m.shiftKey)
            : scaleAtEdge(initial, c, side, dest, u.map)
      previous = dest
      const anchorClip = result.clips.get(c.id)!
      u.snapGuide =
        u.snapStep !== 0 && !(trim ? m.shiftKey : m.altKey)
          ? (result.repeat?.end ?? anchorClip.start + (side === 'end' ? anchorClip.length : 0))
          : undefined
      const displayRatio =
        c.kind === 'audio' && initial.length === 1
          ? (clipTiming(c).stretch * result.length) / c.length
          : result.ratio
      u.edgePreview = { ...result, displayRatio, side, trim, x: m.clientX, y: m.clientY }
      u.notify()
    } catch (error) {
      u.edgePreview = undefined
      u.snapGuide = undefined
      u.warn(error)
    }
  }
  edgeDrag(
    e,
    u,
    update,
    (m) => {
      host.classList.remove('stretch-drag')
      update(m)
      u.snapGuide = undefined
      const preview = u.edgePreview
      if (!preview || !moved || project !== u.project) {
        restore()
        if (!moved && project === u.project) {
          if (!trim) u.select(t.id, c.id, true)
          else if (!prior.includes(c.id)) u.select(t.id, c.id)
        }
        return
      }
      void stretchSelection(u, initial, preview)
        .then((ok) => {
          if (!ok && u.project === project && u.selected === ids && !u.edgePreview) restore()
        })
        .catch((e) => {
          restore()
          u.warn(e)
        })
    },
    restore,
    host,
  )
}
