import { useLayoutEffect, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { clamp, snap } from '../domain'
import type { Range } from '../model'
import type { Placement, HitSettings } from '../transient-guide'
import { canvasContext, drag, useSize, type Props } from './common'

type StripProps = Props & {
  range: Range
  positions: Placement[]
  cfg: HitSettings
  kick: string
  index: number
  focus: (index: number) => void
  move: (index: number, frame: number) => void
}
export function TransientStrip({ u, range, positions, cfg, kick, index, focus, move }: StripProps) {
  const { ref, w, h } = useSize<HTMLCanvasElement>()
  const [dragged, setDragged] = useState<{ index: number; frame: number }>()
  const duration = range.end - range.start
  const at = positions[index]
  useLayoutEffect(() => {
    if (!ref.current || w < 1 || h < 1) return
    const g = canvasContext(ref.current, w, h)
    const x = (frame: number) => ((frame - range.start) * w) / duration
    g.fillStyle = '#101318'
    g.fillRect(0, 0, w, h)
    const mid = Math.round(h / 2)
    const first = Math.ceil(u.map.frameToTick(range.start) / cfg.grid)
    const last = Math.floor(u.map.frameToTick(range.end) / cfg.grid)
    const stride = Math.max(1, Math.ceil(((last - first) * 5) / w))
    for (let i = first; i <= last; i += stride) {
      g.fillStyle = i % 4 ? '#20242c' : '#363d48'
      g.fillRect(Math.round(x(u.map.tickToFrame(i * cfg.grid))), 0, 1, h)
    }
    for (const r of cfg.protected) {
      g.fillStyle = '#e9bb6929'
      g.fillRect(x(r.start), 0, x(r.end) - x(r.start), h)
      g.fillStyle = '#edc471'
      g.fillRect(x(r.start), 0, x(r.end) - x(r.start), 2)
    }
    g.fillStyle = '#414651'
    g.fillRect(0, mid, w, 1)
    for (let i = 0; i < positions.length; i++) {
      const hit = positions[i]
      const origin = Math.round(x(hit.hit.frame))
      const dest = Math.round(x(i === dragged?.index ? dragged.frame : hit.at))
      const color = hit.protected
        ? '#e3bd76'
        : !hit.hit.selected
          ? '#8491a2'
          : hit.limited
            ? '#ffb769'
            : '#c0f376'
      for (const member of hit.hit.members) {
        const top = member.track === kick
        const strength = Math.max(4, Math.round((mid - 10) * member.strength))
        g.fillStyle = top ? '#79d6ce' : '#b6a0fc'
        g.fillRect(Math.floor(x(member.frame)), mid, 2, top ? -strength : strength)
      }
      if (hit.hit.members.length > 1 || hit.hit.weak || hit.hit.close) {
        g.fillStyle = '#ffd793'
        g.fillRect(origin - 2, h - 6, 5, 4)
      }
      g.fillStyle = g.strokeStyle = color
      if (hit.delta || i === dragged?.index) {
        g.fillRect(Math.min(origin, dest), mid - 1, Math.abs(dest - origin), 2)
        g.fillRect(dest, h * 0.22, 1, h * 0.56)
      }
      g.beginPath()
      g.arc(dest, mid, i === index ? 4 : 2.5, 0, Math.PI * 2)
      if (hit.hit.selected) g.fill()
      else g.stroke()
    }
    const current = dragged ?? (at ? { index, frame: at.at } : undefined)
    if (current) {
      const x0 = Math.round(x(current.frame))
      g.fillStyle = '#f3f6fa'
      g.fillRect(x0, 0, 1, h)
      const label = current.index + 1 + ' · ' + current.frame + ' fr'
      g.font = '10px "IBM Plex Mono", monospace'
      const width = g.measureText(label).width + 10,
        left = clamp(x0 + 3, 0, w - width)
      g.fillStyle = '#313945'
      g.fillRect(left, 1, width, 16)
      g.fillStyle = '#fff'
      g.fillText(label, left + 5, 12)
    }
  }, [u.map, range.start, range.end, positions, cfg, dragged, ref, w, h, duration, kick, index, at])
  function begin(e: ReactPointerEvent<HTMLCanvasElement>) {
    if (e.button || !positions.length) return
    const box = e.currentTarget.getBoundingClientRect()
    const frame = (x: number) => Math.round(range.start + ((x - box.left) * duration) / box.width)
    const raw = frame(e.clientX)
    let nearest = 0,
      dist = Infinity
    for (let i = 0; i < positions.length; i++) {
      const p = positions[i],
        gap = Math.min(Math.abs(p.at - raw), Math.abs(p.hit.frame - raw))
      if (gap < dist) {
        dist = gap
        nearest = i
      }
    }
    const selected = positions[nearest]
    const first = e.clientX
    let next: number | undefined
    function change(p: PointerEvent) {
      if (selected.protected || Math.abs(p.clientX - first) < 2) {
        next = undefined
        setDragged(undefined)
        return
      }
      const raw = frame(p.clientX)
      next = clamp(
        p.shiftKey ? raw : snap(raw, u.map, cfg.grid),
        Math.max(range.start, selected.hit.frame - cfg.maxMove),
        Math.min(range.end - 1, selected.hit.frame + cfg.maxMove),
      )
      setDragged({ index: nearest, frame: next })
    }
    drag(
      e,
      change,
      (p) => {
        change(p)
        setDragged(undefined)
        if (next !== undefined) move(nearest, next)
        else focus(nearest)
      },
      () => setDragged(undefined),
    )
  }
  return (
    <canvas
      ref={ref}
      className="drum-guide"
      role="slider"
      tabIndex={0}
      title="Click a hit · Drag to the grid · Shift for free timing · Arrow keys to visit hits · Shift and arrows to nudge"
      aria-label="Grouped transient guide"
      aria-valuemin={1}
      aria-valuemax={Math.max(1, positions.length)}
      aria-valuenow={at ? index + 1 : 1}
      aria-valuetext={
        at
          ? 'Hit ' +
            (index + 1) +
            ' of ' +
            positions.length +
            ', source frame ' +
            at.hit.frame +
            ', target ' +
            at.at
          : 'No detected hits'
      }
      onPointerDown={begin}
      onKeyDown={(e) => {
        if (!at) return
        const step =
          e.key === 'ArrowRight' || e.key === 'ArrowUp'
            ? 1
            : e.key === 'ArrowLeft' || e.key === 'ArrowDown'
              ? -1
              : 0
        if (!step && e.key !== 'Home' && e.key !== 'End') return
        e.preventDefault()
        e.stopPropagation()
        if (step && e.shiftKey && !at.protected)
          move(
            index,
            clamp(
              at.at + step,
              Math.max(range.start, at.hit.frame - cfg.maxMove),
              Math.min(range.end - 1, at.hit.frame + cfg.maxMove),
            ),
          )
        else
          focus(
            step ? clamp(index + step, 0, positions.length - 1) : e.key === 'Home' ? 0 : positions.length - 1,
          )
      }}
    />
  )
}
