import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { ChevronDown, ChevronUp, LockKeyhole, Minus, Plus, Scan } from 'lucide-react'
import { clamp, clock } from '../../domain'
import { RATE } from '../../model'
import { names, noteName } from '../../notes'
import { chordIndex, chordLabel } from '../../harmony/resolve'
import { Btn, canvasContext, drag, useSize } from '../../ui/common'
import type { Contour, Pitch } from '../music'
import type { Selected } from './range'
import type { VocalBlock, VocalPlan } from './vocal-state'
import { pitchOf } from './pitchDetection'
import { adjustNote, editedContour, moveNote, timingLimits, type Edge } from './note-edit'

type Props = Selected & {
  data: Contour
  measured?: Pitch[]
  plan: VocalPlan
  current: number
  focus: (index: number, seek?: boolean) => void
  commit: (plan: VocalPlan, index: number) => void
  split: (index: number, frame: number) => void
  undo: (forward: boolean) => void
  stop: () => void
  issue: (text: string) => void
}
const gutter = 42,
  ruler = 24
export function describe(pitch: number) {
  const n = Math.round(pitch),
    cents = Math.round((pitch - n) * 100)
  return noteName(n) + (cents ? ' ' + (cents > 0 ? '+' : '') + cents + ' ct' : '')
}

function drawLine(
  g: CanvasRenderingContext2D,
  points: Pitch[],
  start: number,
  end: number,
  x: (n: number) => number,
  y: (n: number) => number,
  color: string,
) {
  let last = -Infinity
  g.lineWidth = 1.45
  g.strokeStyle = color
  g.beginPath()
  for (const p of points) {
    if (p.frame < start) continue
    if (p.frame > end) break
    if (p.frame - last > 1250) g.moveTo(x(p.frame), y(pitchOf(p)))
    else g.lineTo(x(p.frame), y(pitchOf(p)))
    last = p.frame
  }
  g.stroke()
}

/** Paint only the visible range. Real buttons carry the editable note
 * bounds on top. The two graphs show measured and proposed contours. */
export function VocalGraph({
  u,
  c,
  data,
  measured,
  plan,
  current,
  focus,
  commit,
  split,
  undo,
  stop,
  issue,
}: Props) {
  const duration = data.stop - data.start
  const [length, size] = useState(Math.min(duration, RATE * 8))
  const [origin, scroll] = useState(data.start)
  const [center, up] = useState<number>()
  const [ghost, display] = useState<VocalPlan>()
  const [label, hint] = useState('')
  const moving = useRef(false)
  const { ref, w, h } = useSize<HTMLDivElement>()
  const canvas = useRef<HTMLCanvasElement>(null)
  const shown = ghost ?? plan
  const changes = useMemo(() => editedContour(data, shown), [data, shown])
  const step = (w - gutter) / length
  const start = clamp(origin, data.start, data.stop - length)
  const end = start + length
  const visible = useMemo(() => {
    let bottom = 128,
      top = -1
    for (const n of plan.notes)
      if (n.outEnd > start && n.outStart < end) {
        bottom = Math.min(bottom, n.midi, n.target ?? n.midi)
        top = Math.max(top, n.midi, n.target ?? n.midi)
      }
    if (top < 0) bottom = top = plan.notes[current].midi
    return { rows: Math.max(7, Math.ceil(top - bottom) + 3), mid: Math.round((top + bottom) / 2) }
  }, [plan, current, start, end])
  const row = Math.max(11, Math.min(25, Math.floor((h - ruler) / visible.rows)))
  const low = Math.max(3, Math.floor((h - ruler) / (row * 2)))
  const view = clamp(center ?? visible.mid, low, 127 - low)
  const x = (frame: number) => gutter + (frame - start) * step
  const y = (pitch: number) => ruler + (h - ruler) / 2 + (view - pitch) * row
  const point = (clientX: number) =>
    Math.round(
      clamp(
        start + (clientX - (ref.current?.getBoundingClientRect().left ?? 0) - gutter) / step,
        start,
        end - 1,
      ),
    )
  const cursor = useRef<HTMLElement>(null)
  const lane = u.song.chords
  function zoom(next: number) {
    const span = Math.round(clamp(next, Math.min(duration, 0.25 * RATE), duration))
    const n = plan.notes[current]
    const target = (n.outStart + n.outEnd) / 2
    const mid = target >= start && target <= end ? target : (start + end) / 2
    size(span)
    scroll(clamp(Math.round(mid - span / 2), data.start, data.stop - span))
  }
  useLayoutEffect(() => {
    if (moving.current || h <= ruler) return
    const n = plan.notes[current]
    const target = Math.round(n.target ?? pitchOf(n))
    if (Math.abs(target - view) >= low - 0.4) up(target)
    if (n.outStart >= end || n.outEnd <= start)
      scroll(clamp(Math.round((n.outStart + n.outEnd - length) / 2), data.start, data.stop - length))
  }, [plan, current, h])
  useLayoutEffect(() => {
    function position() {
      if (!cursor.current) return
      const t = u.cursor() - c.start
      cursor.current.style.visibility = t >= start && t < end ? 'visible' : 'hidden'
      cursor.current.style.left = x(t) + 'px'
    }
    position()
    if (!u.playing) return
    const timer = window.setInterval(position, 40)
    return () => window.clearInterval(timer)
  }, [u, u.playing, u.position, start, end, w, c.start])
  useLayoutEffect(() => {
    if (!canvas.current || w <= gutter || h <= ruler) return
    const g = canvasContext(canvas.current, w, h)
    g.fillStyle = '#101419'
    g.fillRect(0, 0, w, h)
    g.font = '10px "IBM Plex Mono",monospace'
    for (let key = 127; key >= 0; key--) {
      const top = y(key) - row / 2
      if (top > h || top + row <= ruler) continue
      const accidental = names[key % 12].includes('♯')
      g.fillStyle =
        key === Math.round(shown.notes[current].target ?? shown.notes[current].midi)
          ? '#24342f'
          : accidental
            ? '#15191f'
            : '#1a2026'
      g.fillRect(gutter, top, w, row)
      g.fillStyle = accidental ? '#252c35' : '#333d47'
      g.fillRect(0, top, gutter - 1, row)
      g.fillStyle = '#101418'
      g.fillRect(0, Math.floor(top), w, 1)
      g.fillStyle = key % 12 ? '#c5d0df' : '#fff'
      if (top + row / 2 > ruler + 4 && top + row / 2 < h - 3) g.fillText(noteName(key), 5, top + row / 2 + 3)
    }
    g.fillStyle = '#242932'
    g.fillRect(0, 0, w, ruler)
    const interval =
      [0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60].find((n) => n * RATE * step >= 82) ?? 60
    const unit = interval * RATE
    g.save()
    g.beginPath()
    g.rect(gutter, 0, w - gutter, h)
    g.clip()
    const ticks: { left: number; label: string }[] = []
    for (let t = Math.ceil((start + c.start) / unit) * unit; t <= end + c.start; t += unit) {
      const left = Math.round(x(t - c.start))
      g.fillStyle = '#34404a'
      g.fillRect(left, 0, 1, h)
      ticks.push({ left: left + 5, label: clock(t) })
    }
    const blocked: { left: number; right: number }[] = []
    if (lane?.length) {
      const tick = u.map.frameToTick(c.start + start)
      let right = gutter
      for (let i = Math.max(0, chordIndex(lane, tick)); i < lane.length; i++) {
        const chord = lane[i]
        const t = u.map.tickToFrame(chord.tick) - c.start
        if (t >= end) break
        const left = Math.max(gutter, Math.round(x(t)))
        if (left < right) continue
        const name = chordLabel(chord),
          width = g.measureText(name).width + 8
        g.fillStyle = '#37462e'
        g.fillRect(left, 0, width, ruler)
        g.fillStyle = '#bce879'
        g.fillRect(left, ruler, 1, h - ruler)
        g.fillText(name, left + 4, 15)
        right = left + width
        blocked.push({ left, right })
      }
    }
    g.fillStyle = '#b5c2cf'
    let prior = -1
    for (const mark of ticks) {
      const right = mark.left + g.measureText(mark.label).width
      if (
        mark.left < prior ||
        right > w ||
        blocked.some((b) => b.left < right + 3 && mark.left < b.right + 3)
      )
        continue
      g.fillText(mark.label, mark.left, 15)
      prior = right + 5
    }
    g.beginPath()
    g.rect(gutter, ruler, w - gutter, h - ruler)
    g.clip()
    drawLine(g, data.points, start, end, x, y, '#90aabb')
    drawLine(g, changes.points, start, end, x, y, '#f7d27a')
    if (measured && !ghost) drawLine(g, measured, start, end, x, y, '#6af9ef')
    g.restore()
  }, [w, h, start, end, row, view, data, changes, measured, ghost, shown, current, c.start, lane, u.map])
  function move(index: number, edge: Edge, amount: number) {
    const next = moveNote(data, plan, index, edge, amount)
    if (next === plan)
      issue('This edge is anchored. Leave room around the note, split it, or check protected neighbors.')
    else commit(next, index)
  }
  function nudge(e: KeyboardEvent<HTMLButtonElement>, index: number) {
    const n = plan.notes[index]
    const horizontal = e.key === 'ArrowLeft' || e.key === 'ArrowRight'
    const vertical = e.key === 'ArrowUp' || e.key === 'ArrowDown'
    if (
      !vertical &&
      !horizontal &&
      e.key !== 'Home' &&
      e.key !== 'End' &&
      !(e.ctrlKey && e.key.toLowerCase() === 'z')
    )
      return
    e.preventDefault()
    e.stopPropagation()
    if (e.ctrlKey && e.key.toLowerCase() === 'z') {
      undo(e.shiftKey)
      return
    }
    const sign = e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 1 : -1
    if ((horizontal && !e.altKey && !e.shiftKey) || e.key === 'Home' || e.key === 'End') {
      const next =
        e.key === 'Home'
          ? 0
          : e.key === 'End'
            ? plan.notes.length - 1
            : clamp(index + sign, 0, plan.notes.length - 1)
      focus(next)
      requestAnimationFrame(() =>
        ref.current
          ?.querySelector<HTMLButtonElement>('[data-note="' + next + '"]')
          ?.focus({ preventScroll: true }),
      )
    } else if (n.protect) issue('Unprotect this note to edit it.')
    else if (vertical) {
      const target = e.shiftKey
        ? Math.round((n.target ?? pitchOf(n)) * 100 + sign) / 100
        : Math.round(n.target ?? n.midi) + sign
      commit(adjustNote(plan, index, { target }), index)
    } else move(index, e.altKey ? (e.shiftKey ? 'end' : 'start') : 'move', sign * 240)
  }
  function grab(e: PointerEvent<HTMLButtonElement>, n: VocalBlock, index: number) {
    if (e.button !== 0) return
    const handle = (e.target as HTMLElement).dataset.edge as Edge | undefined
    const atX = e.clientX,
      atY = e.clientY
    const target = e.currentTarget
    stop()
    moving.current = true
    target.focus({ preventScroll: true })
    focus(index, false)
    let mode: Edge | 'pitch' | undefined = handle,
      next = plan,
      dragged = false
    drag(
      e,
      (event) => {
        const dx = event.clientX - atX,
          dy = event.clientY - atY
        if (!dragged && Math.hypot(dx, dy) < 3) return
        dragged = true
        if (n.protect) {
          hint('Protected · restore or unprotect to edit')
          return
        }
        mode ??= Math.abs(dx) > Math.abs(dy) ? 'move' : 'pitch'
        if (mode === 'pitch') {
          const target = event.altKey
            ? Math.round(((n.target ?? pitchOf(n)) - dy / row) * 100) / 100
            : Math.round((n.target ?? n.midi) - dy / row)
          next = adjustNote(plan, index, { target })
          hint('Target ' + describe(next.notes[index].target!))
        } else {
          const delta = event.shiftKey ? Math.round(dx / step / 480) * 480 : Math.round(dx / step)
          next = moveNote(data, plan, index, mode, delta)
          const bounds = timingLimits(data, plan, index, mode)
          const used = clamp(delta, bounds.low, bounds.high)
          hint(
            (mode === 'move' ? 'Move' : mode === 'start' ? 'Start' : 'End') +
              ' ' +
              (used > 0 ? '+' : '') +
              ((used * 1000) / RATE).toFixed(2) +
              ' ms' +
              (used !== delta ? ' · handle limit' : ''),
          )
        }
        display(next)
      },
      () => {
        moving.current = false
        display(undefined)
        hint('')
        if (!dragged) focus(index)
        else if (next !== plan) commit(next, index)
        else
          issue(
            n.protect
              ? 'Unprotect this note to edit it.'
              : 'This edge is anchored. Leave room around the note or split it first.',
          )
      },
      () => {
        moving.current = false
        display(undefined)
        hint('')
      },
    )
  }
  return (
    <div className="ve-roll">
      <div className="ve-viewport" ref={ref}>
        <canvas
          ref={canvas}
          role="img"
          aria-label="Detected pitch over time"
          onPointerDown={(e) => {
            if (e.button !== 0 || step <= 0) return
            stop()
            u.seekVisible(c.start + point(e.clientX))
          }}
        />
        <div className="ve-keys" role="group" aria-label="Editable vocal notes">
          {shown.notes.map((n, i) => {
            const pitch = n.target ?? pitchOf(n)
            const top = y(pitch) - row * 0.44
            if (n.outStart >= end || n.outEnd <= start || top >= h || top + row < ruler) return null
            const width = Math.max(7, (n.outEnd - n.outStart) * step)
            const text = noteName(Math.round(pitch))
            return (
              <button
                type="button"
                key={i}
                data-note={i}
                className={
                  've-block' + (n.protect ? ' is-protected' : n.target !== undefined ? ' is-tuned' : '')
                }
                style={{ top: top - ruler, height: row * 0.88, left: x(n.outStart) - gutter, width }}
                aria-label={'Note ' + (i + 1) + ' · ' + text + (n.protect ? ' · protected' : '')}
                aria-pressed={current === i}
                tabIndex={i === current ? 0 : -1}
                title={
                  describe(pitch) +
                  ' · ' +
                  clock(n.outStart + c.start) +
                  ' – ' +
                  clock(n.outEnd + c.start) +
                  ' · Drag pitch or timing, double-click to split'
                }
                onPointerDown={(e) => grab(e, plan.notes[i], i)}
                onKeyDown={(e) => nudge(e, i)}
                onDoubleClick={(e) => split(i, point(e.clientX))}
                onClick={(e) => {
                  if (e.detail === 0) focus(i)
                }}
              >
                {width >= 24 && !n.protect && <i data-edge="start" aria-hidden="true" />}
                {width >= 44 && (
                  <span>
                    {n.protect && <LockKeyhole />}
                    {text}
                  </span>
                )}
                {width >= 24 && !n.protect && <i data-edge="end" aria-hidden="true" />}
              </button>
            )
          })}
        </div>
        <i ref={cursor} className="ve-cursor" />
        <span aria-live="polite" className="ve-ghost">
          {label}
        </span>
      </div>
      <div className="ve-zoom">
        <Btn title="Show lower pitches" disabled={view <= low} onClick={() => up(view - 4)}>
          <ChevronDown />
        </Btn>
        <Btn title="Show higher pitches" disabled={view >= 127 - low} onClick={() => up(view + 4)}>
          <ChevronUp />
        </Btn>
        <Btn title="Zoom notes out" disabled={length >= duration} onClick={() => zoom(length * 2)}>
          <Minus />
        </Btn>
        <input
          type="range"
          aria-label="Pitch view start"
          aria-valuetext={clock(start + c.start)}
          min={data.start}
          max={data.stop - length}
          value={start}
          disabled={length === duration}
          onChange={(e) => scroll(Number(e.target.value))}
        />
        <Btn title="Zoom notes in" disabled={length <= 0.25 * RATE} onClick={() => zoom(length / 2)}>
          <Plus />
        </Btn>
        <Btn
          title="Center selected note"
          onClick={() => {
            const n = plan.notes[current]
            up(Math.round(n.target ?? pitchOf(n)))
            const width = Math.min(duration, Math.max(RATE * 0.35, (n.outEnd - n.outStart) * 2))
            size(width)
            scroll(clamp(Math.round((n.outStart + n.outEnd - width) / 2), data.start, data.stop - width))
          }}
        >
          <Scan />
        </Btn>
        <Btn
          title="Fit all notes"
          onClick={() => {
            size(duration)
            scroll(data.start)
            up(undefined)
          }}
        >
          Fit
        </Btn>
      </div>
    </div>
  )
}
