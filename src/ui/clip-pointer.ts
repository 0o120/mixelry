import { replaceClip } from '../clip-replace'
import type { PointerEvent } from 'react'
import type { Studio } from '../studio'
import { RATE, type Clip, type Track } from '../model'
import { clipTransfer } from '../clip-move'
import { rangeDragIds } from '../range-edit'
import { beginStretch } from './stretch'
import { edgeDrag } from './edgeDrag'
import { beginTimePointer } from './time-pointer'
import { slide } from '../slide'
import { matchedClips } from '../folders'
import { clamp, findClip, sliceClip, slip, clipSelection } from '../domain'
/** A zoom can exchange the row canvas for individual controls, or a
 * vertical scroll can mount the next row. Restore focus after that paint. */
export function focusVisibleClip(track: string, clip: string) {
  requestAnimationFrame(() => {
    const row = document.querySelector<HTMLElement>('[data-track="' + CSS.escape(track) + '"]')
    const target =
      row?.querySelector<HTMLElement>('[data-clip-id="' + CSS.escape(clip) + '"]') ??
      row?.querySelector<HTMLElement>('.dense-clips')
    target?.focus({ preventScroll: true })
  })
}

export function beginClipDrag(
  e: PointerEvent<HTMLElement>,
  u: Studio,
  t: Track,
  c: Clip,
  w: number,
  dense = false,
) {
  const ppf = u.pps / RATE,
    left = (c.start - u.origin) * ppf,
    end = left + c.length * ppf
  const active = u.selected.includes(c.id)
  if (e.button !== 0) return
  if (u.edgePreview) return
  e.currentTarget.focus({ preventScroll: true })
  const control = e.ctrlKey || e.metaKey
  const hit = e.currentTarget.getBoundingClientRect()
  const toLeft = e.clientX - hit.left - (dense ? left : 0),
    toRight = dense ? hit.left + end - e.clientX : hit.right - e.clientX
  // A very short clip still needs a draggable center. At overview
  // magnifications Ctrl keeps an edge available without consuming a click.
  const narrow = end - left < 23
  const radius = narrow ? Math.max(0, Math.floor((end - left) / 4)) : 7
  const atEdge =
    !control && end - left < 8
      ? undefined
      : left >= 0 && toLeft <= radius && (end > w || toLeft <= toRight)
        ? 'start'
        : end <= w && toRight <= radius
          ? 'end'
          : undefined
  const pointed = (e.target as HTMLElement).dataset.grip
  const grip = narrow ? atEdge : (pointed ?? atEdge)
  const title = dense ? e.clientY - hit.top < 13 : !!(e.target as Element).closest('.clip-title')
  if (!grip && !title && !(control && !e.altKey && end - left < 8 && left >= 0 && end <= w))
    return beginTimePointer(e, u, false, t.id, c.id)
  const before = u.selectionSnapshot()
  const { region, clips: old } = before
  u.clearEditRange()
  u.pointed = u.pasteRow = undefined
  if (control && !e.altKey) {
    const edge =
      atEdge ??
      (narrow && end - left < 8 && left >= 0 && end <= w ? (toLeft <= toRight ? 'start' : 'end') : grip)
    if (edge === 'start' || edge === 'end') return beginStretch(e, u, t, c, edge)
  }
  if (
    (grip === 'start' || grip === 'end') &&
    !e.altKey &&
    ((active && u.selected.length > 1) ||
      u.stretches.has(c.id) ||
      (c.kind === 'audio' && c.stretchSource) ||
      (grip === 'end' && u.edgeRepeat && !(c.kind === 'audio' && c.picture) && !u.timingLocked))
  )
    return beginStretch(e, u, t, c, grip, true)
  const toggle = !grip && !e.altKey && (control || e.shiftKey)
  const copying = !grip && e.altKey && !control
  const fixedTime = e.shiftKey && (copying || control)
  const sliding =
    e.shiftKey && e.altKey && (control || grip === 'start' || grip === 'end') && c.kind === 'audio'
  const rangeIds =
    region && title && !grip && !(control && e.altKey) ? rangeDragIds(u.arrangement, region, c) : undefined
  // A click selects this title alone. Only promote the range to whole
  // clips when the pointer has crossed the drag threshold below.
  if (sliding || rangeIds) u.select(t.id, c.id)
  else if (!active) u.select(t.id, c.id, toggle && control && !e.shiftKey)
  else {
    u.trackId = t.id
    u.notify()
  }
  if (t.locked || !u.selected.includes(c.id) || !u.selectionEditable()) {
    if (toggle && active) u.select(t.id, c.id, true)
    return
  }
  const arrangement = u.arrangement
  const linked = matchedClips(arrangement, t, c.id).filter((k) => u.selected.includes(k))
  const originals = linked.map((key) => findClip(arrangement, key)!.clip)
  const origin = u.origin
  const ids = rangeIds ?? u.selected
  const motion = !grip && !sliding ? clipTransfer(arrangement, ids, t.id, u.map, copying) : undefined
  const primary = motion?.selected[ids.indexOf(c.id)] ?? c.id
  let transferred = false
  let earliest = c.start
  for (const item of clipSelection(arrangement, ids)) earliest = Math.min(earliest, item.clip.start)
  let moved = false
  edgeDrag(
    e,
    u,
    (m) => {
      const dx = m.clientX - e.clientX
      if (!moved && Math.abs(dx) < 2 && Math.abs(m.clientY - e.clientY) < 3) return
      moved = true
      const delta = Math.round(dx / ppf) + u.origin - origin
      const free = sliding ? (m.ctrlKey || m.metaKey) && !!grip : m.shiftKey
      const dest = document.elementFromPoint(m.clientX, m.clientY)?.closest<HTMLElement>('[data-track]')
        ?.dataset.track
      if (sliding) {
        const anchor = grip === 'end' ? c.start + c.length : c.start
        const amount = u.snapped(anchor + delta, free, anchor, ids) - anchor
        u.preview(grip ? 'Roll cut' : 'Slide clip', (s) =>
          slide(
            s,
            linked,
            amount,
            grip === 'start' ? 'left' : grip === 'end' ? 'right' : 'slide',
            u.project.assets,
          ),
        )
      } else if (grip === 'start' || grip === 'end') {
        const a = u.snapped(c.start + delta, free, c.start, ids),
          b = u.snapped(c.start + c.length + delta, free, c.start + c.length, ids)
        try {
          const range = {
            start: grip === 'start' ? Math.min(c.start + c.length - 1, a) : c.start,
            end: grip === 'end' ? Math.max(c.start + 1, b) : c.start + c.length,
          }
          const parts = originals.map((clip) => sliceClip(clip, range, u.map, u.project.assets, false, true))
          u.snapGuide = !free && u.snapStep !== 0 ? (grip === 'start' ? range.start : range.end) : undefined
          u.preview('Trim clip', (s) => {
            for (const clip of parts) replaceClip(findClip(s, clip.id)!.clip, clip)
          })
        } catch {
          /* Retain the last valid source boundary. */
        }
      } else if (grip === 'in' || grip === 'out') {
        u.preview('Change fade', (s) => {
          for (const key of linked) {
            const a = findClip(s, key)!.clip
            delete a.fadeRange
            if (grip === 'in') a.fadeIn = clamp(c.fadeIn + delta, 0, c.length)
            else a.fadeOut = clamp(c.fadeOut - delta, 0, c.length)
          }
        })
      } else if (e.altKey && control && c.kind === 'audio') {
        u.preview('Slip source', (s) => {
          for (const key of linked) {
            const a = findClip(s, key)!.clip
            if (a.kind === 'audio')
              slip(
                a,
                ((-delta * a.speed * u.project.assets[a.assetId].rate) / RATE) * (a.reverse ? -1 : 1),
                u.project.assets[a.assetId],
              )
          }
        })
      } else {
        const amount = fixedTime
          ? 0
          : Math.max(-earliest, u.snapped(c.start + delta, free, c.start, ids) - c.start)
        u.snapGuide = !free && u.snapStep !== 0 && !fixedTime ? c.start + amount : undefined
        const label = copying ? 'Copy clips' : 'Move clips'
        if (u.stretches.busy && motion) {
          transferred = u.stretches.preview({
            label,
            ids,
            descendants: motion.descendants,
            apply: (s) => motion.transfer(s, amount, dest),
          })
          u.selected = transferred ? motion.selected : ids
          u.notify()
        } else
          u.preview(
            label,
            (s) => {
              transferred = !!motion?.transfer(s, amount, dest)
              u.selected = transferred ? motion!.selected : ids
            },
            rangeIds ? before : undefined,
          )
      }
    },
    (m) => {
      u.snapGuide = undefined
      if (!moved && toggle) {
        u.selected = old
        u.select(t.id, c.id, true)
        return
      }
      if (!moved && !grip && !toggle && !m.shiftKey && !m.ctrlKey && !m.metaKey) {
        if (active && old.length > 1) u.select(t.id, c.id)
      }
      u.stretches.endPreview(true)
      u.commitPreview()
      if (rangeIds && moved && !transferred) {
        u.restoreSelection(before)
        u.notify()
        return
      }
      const movedTo = findClip(u.arrangement, transferred ? primary : c.id)?.track.id
      if (movedTo) {
        u.trackId = movedTo
        u.notify()
      }
    },
    () => {
      u.snapGuide = undefined
      u.restoreSelection(before)
      u.stretches.endPreview(false)
      u.cancel()
    },
    dense || copying || fixedTime ? (e.currentTarget.closest('.timeline') ?? undefined) : undefined,
  )
}
