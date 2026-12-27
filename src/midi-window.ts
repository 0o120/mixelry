import type { TempoMap } from './engine/time'
import type { Controller, MidiClip, MidiHidden, MidiWindow, Note, Pattern } from './model'

type Events = Pick<Pattern, 'notes' | 'controllers'>
type Cut = NonNullable<MidiHidden['cuts']>[number]
const close = (a: number, b: number) =>
  Math.abs(a - b) <= Math.max(1e-9, Math.max(Math.abs(a), Math.abs(b)) * Number.EPSILON * 8)

/** Available handle in whole project frames at this clip's current location.
 * Moving the clip or changing tempo leaves its musical extents intact. */
export function midiRoom(c: MidiClip, side: 'start' | 'end', map: TempoMap) {
  const win = c.midiWindow
  if (!win) return 0
  if (side === 'start') {
    if (!win.before) return 0
    const first = map.tickToFrame(Math.max(0, c.startTick - win.before))
    return Math.max(0, c.start - first)
  }
  if (!win.after) return 0
  const end = map.tickToFrame(c.startTick + c.lengthTicks + win.after)
  return Math.max(0, Math.min(1e12, end) - c.start - c.length)
}

/** Stable merge without an intermediate copy of every event. Original
 * insertion order matters for simultaneous repeated notes and controls. */
function merge<T, H extends { index: number }>(
  visible: T[],
  hidden: H[] | undefined,
  get: (item: H) => T,
  visit: (v: T, hidden: boolean, index: number) => void,
) {
  let i = 0,
    j = 0
  while (i < visible.length || j < (hidden?.length ?? 0)) {
    const index = i + j
    if (hidden && j < hidden.length && (hidden[j].index <= index || i >= visible.length))
      visit(get(hidden[j++]), true, index)
    else visit(visible[i++], false, index)
  }
}

/** Only a surviving note with its clipped endpoints can reclaim a tail.
 * Pitch, channel, release and expression always come from the current note. */
function intact(note: Note, cut: Cut, before: number, length: number) {
  const begin = Math.max(cut.tick, before)
  return (
    close(note.tick + before, begin) &&
    close(note.duration + begin, Math.min(cut.tick + cut.duration, before + length))
  )
}

type Slice = {
  before: number
  length: number
  from: number
  to: number
  width: number
  origin: number
  total: number
  retain: boolean
}
function crop(p: Events, hidden: MidiHidden | undefined, w: Slice) {
  const { before, length, from, to, origin, total, retain } = w
  if (!retain && from >= before && to <= before + length) hidden = undefined
  const notes: Note[] = [],
    controllers: Controller[] = []
  const keep: MidiHidden = {}
  const cuts = hidden?.cuts && new Map(hidden.cuts.map((c) => [c.id, c]))
  merge(
    p.notes,
    hidden?.notes,
    (n) => n.note,
    (note, stored, index) => {
      const cut = stored ? undefined : cuts?.get(note.id)
      const original = cut && intact(note, cut, before, length) ? cut : undefined
      const tick = original?.tick ?? (stored ? note.tick : note.tick + before)
      const duration = original?.duration ?? note.duration
      const end = tick + duration
      if (tick >= to || end <= from) {
        if (retain && tick < total)
          (keep.notes ??= []).push({ index, note: { ...note, tick: tick - origin, duration } })
        return
      }
      const left = Math.max(from, tick)
      const clipped = tick < from || end > to
      const span = clipped ? Math.min(to, end) - left : duration
      if (!(span > 0)) return
      notes.push({
        ...note,
        tick: !stored && !original && before === from ? note.tick : left - from,
        duration: span,
      })
      if (retain && clipped) (keep.cuts ??= []).push({ id: note.id, tick: tick - origin, duration })
    },
  )
  merge(
    p.controllers,
    hidden?.controllers,
    (n) => n.event,
    (event, stored, index) => {
      const tick = stored ? event.tick : event.tick + before
      // A file can carry a controller exactly on its terminal boundary.
      // Keep a split-boundary event on the right only. Final restoration
      // includes the terminal event even after fractional tick arithmetic.
      if (retain && to === total && close(tick, to)) {
        controllers.push({ ...event, tick: w.width })
      } else if (tick >= from && tick < to) {
        controllers.push({ ...event, tick: !stored && before === from ? event.tick : tick - from })
      } else if (retain && (tick <= total || close(tick, total))) {
        const items = (keep.controllers ??= [])
        items.push({ index, event: { ...event, tick: tick - origin } })
      }
    },
  )
  return { notes, controllers, hidden: keep.notes || keep.controllers || keep.cuts ? keep : undefined }
}

/** The optional sparse window stores only inaudible material. A complete
 * extension dissolves it. Generated partial views can explicitly opt out. */
export function sliceMidiWindow(c: MidiClip, next: MidiClip, map: TempoMap, retain: boolean): MidiClip {
  const old = c.midiWindow
  const before = old?.before ?? 0,
    after = old?.after ?? 0
  const left = close(c.startTick, before) ? 0 : c.startTick - before
  const end = c.startTick + c.lengthTicks
  const right = end + after
  const nextEnd = next.start + next.length
  const restoreLeft = !!before && next.start < c.start && left >= 0 && map.tickToFrame(left) === next.start
  const restoreRight = !!after && nextEnd > c.start + c.length && map.tickToFrame(right) === nextEnd
  const startTick = restoreLeft ? left : next.startTick
  const endTick = restoreRight
    ? right
    : nextEnd === c.start + c.length
      ? end
      : next.startTick + next.lengthTicks
  const from = restoreLeft ? 0 : next.start === c.start ? before : before + (startTick - c.startTick)
  const previousEnd = before + c.lengthTicks
  const to = restoreRight
    ? previousEnd + after
    : nextEnd === c.start + c.length
      ? previousEnd
      : before + (endTick - c.startTick)
  const origin = Math.min(0, from),
    total = Math.max(previousEnd + after, to)
  const window: MidiWindow = { before: from - origin, after: total - to }
  const store = retain && (window.before > 0 || window.after > 0)
  const slice = { before, length: c.lengthTicks, from, to, width: endTick - startTick, origin, total, retain }
  const active = crop(c, old?.active, slice)
  next.startTick = startTick
  next.lengthTicks = slice.width
  next.notes = active.notes
  next.controllers = active.controllers
  if (store) {
    if (active.hidden) window.active = active.hidden
    next.midiWindow = window
  } else delete next.midiWindow
  if (c.variations)
    next.variations = c.variations.map((v) => {
      const view = crop(v, v.midiHidden, slice)
      const variation = { ...v, notes: view.notes, controllers: view.controllers }
      if (store && view.hidden) variation.midiHidden = view.hidden
      else delete variation.midiHidden
      return variation
    })
  return next
}

/** Map both endpoints in absolute project time, including portions before
 * the clip origin. Hidden ticks remain nonnegative inside the new window. */
export function stretchMidiWindow(c: MidiClip, next: MidiClip, retime: (tick: number) => number): MidiClip {
  const old = c.midiWindow
  if (!old) return next
  const left = old.before,
    right = left + c.lengthTicks
  // At a rounded musical boundary an entire note can be shorter than
  // the edit's minimum duration. Keep it on its original side instead of
  // stretching it into the active interval or silently dropping its ID.
  const unit = (x: number) => Math.max(1e-6, x * Number.EPSILON * 8)
  const before = left ? Math.max(unit(0), -retime(-left)) : 0
  const end = before + next.lengthTicks
  const after = old.after ? Math.max(unit(end), retime(c.lengthTicks + old.after) - next.lengthTicks) : 0
  const total = end + after
  if (!Number.isFinite(total) || total > 1e12)
    throw Error('The hidden MIDI range would be too long. Choose a shorter duration.')
  function project(tick: number) {
    if (close(tick, left)) return before
    if (close(tick, right)) return end
    const result = before + retime(tick - left)
    if (tick < left) return Math.max(0, Math.min(before, result))
    if (tick > right) return Math.max(end, Math.min(total, result))
    return Math.max(before, Math.min(end, result))
  }
  function scale(hidden: MidiHidden | undefined, p: Events) {
    if (!hidden || (!before && !after)) return
    const out: MidiHidden = {}
    if (hidden.notes)
      out.notes = hidden.notes.map(({ index, note }) => {
        const earlier = note.tick < left
        const from = earlier ? 0 : end,
          to = earlier ? before : total
        const tick = Math.max(from, Math.min(project(note.tick), to - unit(to)))
        const duration = Math.min(to - tick, Math.max(unit(to), project(note.tick + note.duration) - tick))
        return { index, note: { ...note, tick, duration } }
      })
    if (hidden.controllers)
      out.controllers = hidden.controllers.map(({ index, event }) => {
        const at = project(event.tick)
        const tick = event.tick < left ? Math.min(at, before - unit(before)) : Math.max(end, at)
        return { index, event: { ...event, tick } }
      })
    if (hidden.cuts?.length) {
      const cuts = new Map(hidden.cuts.map((cut) => [cut.id, cut]))
      for (const note of p.notes) {
        const cut = cuts.get(note.id)
        if (!cut || !intact(note, cut, left, c.lengthTicks)) continue
        const tick = project(cut.tick)
        const duration = Math.max(1e-6, project(cut.tick + cut.duration) - tick)
        const items = (out.cuts ??= [])
        items.push({ id: cut.id, tick, duration })
      }
    }
    return out.notes || out.controllers || out.cuts ? out : undefined
  }
  if (before || after) {
    const active = scale(old.active, c)
    next.midiWindow = active ? { before, after, active } : { before, after }
  } else delete next.midiWindow
  for (const [i, pattern] of (next.variations ?? []).entries()) {
    const prior = c.variations![i]
    const hidden = scale(prior.midiHidden, prior)
    if (hidden) pattern.midiHidden = hidden
    else delete pattern.midiHidden
  }
  return next
}

/** A duplicate gets independent event identities. Cut notes must follow
 * the duplicate's visible IDs, including when the old fragment was erased. */
export function copyMidiHidden(hidden: MidiHidden, ids: Map<string, string>, newId: () => string) {
  const copy: MidiHidden = {}
  if (hidden.notes)
    copy.notes = hidden.notes.map(({ index, note }) => ({ index, note: { ...note, id: newId() } }))
  if (hidden.controllers)
    copy.controllers = hidden.controllers.map(({ index, event }) => ({ index, event: { ...event } }))
  if (hidden.cuts)
    for (const cut of hidden.cuts) {
      const id = ids.get(cut.id)
      if (id) (copy.cuts ??= []).push({ ...cut, id })
    }
  return copy
}
