import { GripVertical } from 'lucide-react'
import type { PointerEvent } from 'react'
import { clamp } from '../domain'
import type { Track } from '../model'
import { arrangeRows } from '../folders'
import { adjacentTrack, placeTrack, targetAt, type Destination } from '../track-order'
import { drag, type Props } from './common'

export function TrackOrder({ u, t, index }: Props & { t: Track; index: number }) {
  const blocked = () => u.files.readOnly || !!u.audition || u.timingLocked || u.writer.active || !!u.job
  function commit(to: Destination | undefined, area: HTMLElement) {
    if (!to || t.locked || blocked()) return
    const before = u.project.head
    u.edit('Move track', (s) => placeTrack(s, t.id, to))
    if (before === u.project.head) return
    const layout = arrangeRows(u.song, u.rowHeight)
    const placed = layout.items.find((item) => item.t.id === t.id)
    if (!placed) return
    if (placed.y < area.scrollTop) area.scrollTop = placed.y
    else if (placed.y + placed.row > area.scrollTop + area.clientHeight)
      area.scrollTop = Math.max(0, placed.y + placed.row - area.clientHeight)
    u.alert(
      'Moved ' +
        placed.t.name +
        ' to channel ' +
        (placed.index + 1) +
        (placed.t.folder ? ' · ' + placed.t.folder : ' · Top level'),
    )
    requestAnimationFrame(() => {
      for (const node of area.querySelectorAll<HTMLButtonElement>('.track-order')) {
        if (node.dataset.order === t.id) {
          node.focus({ preventScroll: true })
          return
        }
      }
    })
  }
  function settings() {
    if (u.trackId !== t.id) u.select(t.id)
    u.open('track')
  }
  function begin(event: PointerEvent<HTMLButtonElement>) {
    if (event.button !== 0 || !event.isPrimary || blocked()) return
    const area = event.currentTarget.closest<HTMLElement>('.lanes')
    const guide = area?.querySelector<HTMLElement>('.order-guide')
    if (!area || !guide) return
    if (t.locked) {
      u.warn('Unlock ' + t.name + ' to move it.')
      return
    }
    event.currentTarget.focus({ preventScroll: true })
    const source = u.song
    const layout = arrangeRows(source, u.rowHeight)
    const original = area.scrollTop
    let moving = false,
      raf = 0,
      y = event.clientY,
      x = event.clientX
    function valid() {
      return !!area?.isConnected && source === u.song && !blocked()
    }
    function locate() {
      if (!area || !guide || !valid()) return
      const box = area.getBoundingClientRect()
      const cursor = y - box.top
      const off = x < box.left - 12 || x > box.right + 12 || cursor < -36 || cursor > box.height + 36
      const result = off
        ? undefined
        : targetAt(layout, area.scrollTop + clamp(cursor, 0, area.clientHeight - 1))
      const self =
        result &&
        (result.destination.kind === 'after' || result.destination.kind === 'before') &&
        result.destination.track === t.id
      guide.hidden = !result || !!self
      if (!result || self) return
      guide.style.top = result.line + 'px'
      guide.classList.toggle('above', result.line - area.scrollTop > area.clientHeight - 39)
      const title = t.name + ' · ' + result.description
      if (guide.firstElementChild!.textContent !== title) guide.firstElementChild!.textContent = title
      return result.destination
    }
    function scroll() {
      if (!valid() || !area || !moving) return
      const box = area.getBoundingClientRect(),
        position = y - box.top
      const direction =
        position < 32 ? position - 32 : position > box.height - 32 ? position - box.height + 32 : 0
      if (
        direction &&
        position >= -36 &&
        position <= box.height + 36 &&
        x >= box.left - 12 &&
        x <= box.right + 12
      ) {
        const old = area.scrollTop
        area.scrollTop += Math.sign(direction) * Math.min(21, 1 + Math.abs(direction) * 0.55)
        if (old !== area.scrollTop) locate()
      }
      raf = requestAnimationFrame(scroll)
    }
    function clear() {
      cancelAnimationFrame(raf)
      if (guide) guide.hidden = true
    }
    drag(
      event,
      (e) => {
        x = e.clientX
        y = e.clientY
        if (!moving) {
          if (Math.hypot(x - event.clientX, y - event.clientY) < 5) return
          moving = true
          raf = requestAnimationFrame(scroll)
        }
        locate()
      },
      (e) => {
        x = e.clientX
        y = e.clientY
        const destination = moving ? locate() : undefined
        clear()
        if (!valid()) return
        if (!moving) settings()
        else if (destination) commit(destination, area)
        else area.scrollTop = original
      },
      () => {
        clear()
        area.scrollTop = original
      },
      area,
    )
  }
  return (
    <button
      type="button"
      className="track-order"
      data-order={t.id}
      aria-label={'Move track ' + t.name + ' · ' + String(index + 1).padStart(2, '0')}
      aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown Alt+ArrowLeft"
      aria-description="Reorder within the folder with Alt and Up or Down. Alt and Left moves up a folder. Enter opens track settings."
      title={
        t.locked
          ? 'Track locked · Open track settings'
          : 'Drag to reorder or move into a folder · Alt + Up or Down to reorder · Alt + Left to move out'
      }
      onClick={(e) => {
        if (!e.detail || t.locked) settings()
      }}
      onPointerDown={begin}
      onKeyDown={(e) => {
        if (!e.altKey || !['ArrowUp', 'ArrowDown', 'ArrowLeft'].includes(e.key)) return
        e.preventDefault()
        e.stopPropagation()
        if (t.locked) return u.warn('Unlock ' + t.name + ' to move it.')
        const to =
          e.key === 'ArrowLeft'
            ? t.folder
              ? { kind: 'up' as const }
              : undefined
            : adjacentTrack(u.song, t, e.key === 'ArrowUp' ? -1 : 1)
        if (!to) {
          u.alert('No track in that direction at this folder level.')
          return
        }
        const area = e.currentTarget.closest<HTMLElement>('.lanes')
        if (area) commit(to, area)
      }}
    >
      <span aria-hidden="true">{String(index + 1).padStart(2, '0')}</span>
      <GripVertical />
    </button>
  )
}
