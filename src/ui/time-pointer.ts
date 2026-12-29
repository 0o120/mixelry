import type { PointerEvent as ReactPointer } from 'react'
import { arrangeRows } from '../folders'
import { RATE } from '../model'
import type { Studio } from '../studio'
import { edgeDrag } from './edgeDrag'

/** The ruler follows the entire visible arrangement. Starting in a lane
 * confines the selection to the row band actually crossed by the pointer. */
export function beginTimePointer(
  e: ReactPointer<HTMLElement>,
  u: Studio,
  ruler = false,
  trackId?: string,
  clipId?: string,
) {
  if (e.button !== 0 || u.scrub.active || u.edgePreview) return
  const timeline = e.currentTarget.closest('.timeline')
  const rulerBox = timeline?.querySelector('.ruler')?.getBoundingClientRect()
  const lanes = timeline?.querySelector<HTMLElement>('.lanes')
  if (!rulerBox || !lanes) return
  // Leave text fields and sliders on blank-lane gestures too, so the
  // next keyboard command applies to the selection just made.
  e.currentTarget.focus({ preventScroll: true })
  const scale = u.pps / RATE
  const frame = (x: number) => u.origin + (x - rulerBox.left) / scale
  const raw = frame(e.clientX)
  const ctrl = e.ctrlKey || e.metaKey
  const start = u.placement(raw, ctrl)
  const saved = u.range,
    prior = u.editRange
  const near = saved ? Math.min(Math.abs(raw - saved.start), Math.abs(raw - saved.end)) * scale : Infinity
  const resize = ruler && saved && (e.shiftKey || (ctrl && near <= 9))
  const a =
    resize && saved
      ? Math.abs(raw - saved.start) <= Math.abs(raw - saved.end)
        ? saved.end
        : saved.start
      : start
  const top = lanes.getBoundingClientRect().top
  const y1 = e.clientY - top + lanes.scrollTop
  const rows = ruler ? [] : arrangeRows(u.arrangement, u.rowHeight).items
  let moved = false
  function draw(m: PointerEvent) {
    if (!moved && Math.abs(m.clientX - e.clientX) < 2) return
    moved = true
    const b = u.placement(frame(m.clientX), m.ctrlKey || m.metaKey)
    const y = m.clientY - top + lanes!.scrollTop
    const scope = ruler
      ? resize
        ? prior?.tracks
        : undefined
      : rows
          .filter((row) => row.y <= Math.max(y1, y) && row.y + row.row > Math.min(y1, y))
          .map((row) => row.t.id)
    u.setEditRange(a === b ? undefined : { start: Math.min(a, b), end: Math.max(a, b) }, scope)
    u.notify()
  }
  edgeDrag(
    e,
    u,
    draw,
    (m) => {
      draw(m)
      if (!moved && resize) {
        u.setEditRange(
          a === start ? undefined : { start: Math.min(a, start), end: Math.max(a, start) },
          prior?.tracks,
        )
      } else {
        if (!ruler) {
          u.select(trackId ?? u.trackId)
          u.pointed = clipId
        }
        u.pasteRow = ruler ? undefined : trackId
        if (!moved || !u.range) {
          u.setEditRange(undefined)
          if (ruler) u.pointed = undefined
          u.seek(start)
        } else if (!resize && !u.playing) {
          u.seek(u.range.start)
        }
      }
      u.notify()
    },
    () => {
      if (prior) u.setEditRange(prior.range, prior.tracks)
      else u.range = saved
      u.notify()
    },
  )
}

export function timeMenu(u: Studio, x: number, y: number, trackId?: string) {
  const area = u.editRange
  if (!area || (area.tracks && (!trackId || !area.tracks.includes(trackId)))) return false
  const rect = document.querySelector('.timeline .ruler')?.getBoundingClientRect()
  if (!rect) return false
  const point = u.origin + ((x - rect.left) * RATE) / u.pps
  if (point < area.range.start || point >= area.range.end) return false
  u.contextMenu = { kind: 'timeline', x, y }
  u.notify()
  return true
}
