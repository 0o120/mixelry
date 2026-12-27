import { useEffect, useLayoutEffect, useRef, type KeyboardEvent, type PointerEvent } from 'react'
import { createPortal } from 'react-dom'
import { clamp, clock } from '../../domain'
import { RATE, type AudioClip, type Range } from '../../model'
import { drag, useSize, type Props } from '../../ui/common'
import { hzAt, spectralY, type SpectralSettings, type Tile } from '../spectrum'
import { frequencyZoom, rectangle, type Band } from './viewport'
import type { Preview } from '../gpu'

type Point = { frame: number; hz: number; x: number; y: number; timeOnly?: boolean }
type CanvasProps = Props & {
  c: AudioClip
  show: SpectralSettings
  floor: number
  preview?: Preview
  from: number
  to: number
  band: Band
  time: Range
  profile?: Range
  clicks: boolean
  showBand: boolean
  resize: (width: number, height: number) => void
  changeDisplay: (value: SpectralSettings) => void
  changeBand: (value: Band) => void
  clearSelection: () => void
  enter: () => void
}

const colors = [
  [10, 12, 20],
  [31, 26, 57],
  [55, 40, 109],
  [106, 59, 150],
  [173, 64, 122],
  [238, 100, 70],
  [255, 180, 92],
  [255, 250, 196],
]
const bitmap = new WeakMap<HTMLCanvasElement, ImageData>()
function paint(el: HTMLCanvasElement, tile: Tile, floor: number) {
  const { columns: w, rows: h } = tile
  if (el.width !== w) el.width = w
  if (el.height !== h) el.height = h
  const g = el.getContext('2d')
  if (!g) return
  const old = bitmap.get(el)
  const image = old?.width === w && old.height === h ? old : g.createImageData(w, h)
  bitmap.set(el, image)
  for (let i = 0; i < w * h; i++) {
    const p = clamp((tile.values[i] - floor) / (0 - floor), 0, 1) * (colors.length - 1)
    const j = Math.min(colors.length - 2, Math.floor(p))
    for (let k = 0; k < 3; k++)
      image.data[i * 4 + k] = colors[j][k] + (colors[j + 1][k] - colors[j][k]) * (p - j)
    image.data[i * 4 + 3] = 255
  }
  g.putImageData(image, 0, 0)
}

export function Canvas({
  u,
  c,
  show,
  floor,
  preview,
  from,
  to,
  band,
  time,
  profile,
  clicks,
  showBand,
  resize,
  changeDisplay,
  changeBand,
  clearSelection,
  enter,
}: CanvasProps) {
  const { ref, w, h } = useSize<HTMLDivElement>()
  const canvas = useRef<HTMLCanvasElement>(null)
  const vertical = useRef<HTMLElement>(null),
    horizontal = useRef<HTMLElement>(null)
  const marker = useRef<HTMLElement>(null)
  const guide = useRef<HTMLElement>(null)
  const timeline = document.querySelector<HTMLElement>('.timeline')
  const layer = timeline?.querySelector<HTMLElement>('.cursor-layer')
  const output = useRef<HTMLOutputElement>(null)
  const cursor = useRef<Point | undefined>(undefined)
  const anchor = useRef<Point | undefined>(undefined)
  const tile = preview?.tile
  const span = to - from
  const bounds = rectangle(show, from, to, time, clicks ? { lo: 0, hi: 24000 } : band)
  const print = profile ? rectangle(show, from, to, profile, { lo: 0, hi: 24000 }) : undefined
  const editRange = (start: number, end: number) => {
    if (start === end) return
    u.range = { start: c.start + Math.min(start, end), end: c.start + Math.max(start, end) }
    u.notify()
  }
  function point(clientX: number, clientY: number): Point {
    const rect = ref.current!.getBoundingClientRect()
    const x = clamp((clientX - rect.left) / Math.max(1, rect.width), 0, 1),
      y = clamp((clientY - rect.top) / Math.max(1, rect.height), 0, 1)
    return { frame: Math.round(from + span * x), hz: Math.round(hzAt(show, y)), x, y }
  }
  function inspect(p?: Point) {
    if (guide.current) {
      const x = p ? ((c.start + p.frame - u.origin) * u.pps) / RATE : -1
      guide.current.hidden = x < 0 || x >= u.width || span <= 0
      if (!guide.current.hidden) guide.current.style.transform = 'translateX(' + x + 'px)'
    }
    if (!vertical.current || !horizontal.current || !output.current) return
    cursor.current = p
    const hidden = !p || span <= 0
    vertical.current.hidden = output.current.hidden = hidden
    horizontal.current.hidden = hidden || !!p?.timeOnly
    if (!p || hidden) return
    vertical.current.style.left = 100 * p.x + '%'
    horizontal.current.style.top = 100 * p.y + '%'
    let level = ''
    if (tile && !p.timeOnly) {
      const row = clamp(Math.floor(p.y * tile.rows), 0, tile.rows - 1)
      const col = clamp(Math.floor(p.x * tile.columns), 0, tile.columns - 1)
      const db = tile.values[row * tile.columns + col]
      level = ' · ' + (preview?.backend === 'WebGPU' && db < -90 ? 'below −90' : db.toFixed(1)) + ' dBFS'
    }
    output.current.textContent =
      clock(c.start + p.frame) +
      ' · ' +
      (c.start + p.frame).toLocaleString() +
      ' fr' +
      (p.timeOnly ? '' : ' · ' + p.hz.toLocaleString() + ' Hz' + level)
  }
  useLayoutEffect(() => {
    if (tile && canvas.current) paint(canvas.current, tile, floor)
  }, [tile, floor])
  useLayoutEffect(() => {
    if (w > 1 && h > 1) resize(w, h)
  }, [w, h, resize])
  useLayoutEffect(() => {
    const p = cursor.current
    if (!p) return
    const x = (p.frame - from) / span,
      y = spectralY(show, p.hz)
    inspect(x >= 0 && x <= 1 && y >= 0 && y <= 1 ? { ...p, x, y } : undefined)
  }, [tile, from, to, show, u.origin, u.pps, c.start])
  useEffect(() => {
    const ruler = timeline?.querySelector<HTMLElement>('.ruler')
    if (!timeline || !ruler || span <= 0) return
    function leave() {
      if (cursor.current?.timeOnly) inspect()
    }
    function hover(event: globalThis.PointerEvent) {
      if (!(event.target instanceof Element) || !event.target.closest('.ruler,.lanes')) return leave()
      const pixel = event.clientX - ruler!.getBoundingClientRect().left
      const frame = Math.round(u.origin + (pixel * RATE) / u.pps) - c.start
      if (pixel < 0 || pixel >= u.width || frame < from || frame >= to) return leave()
      inspect({ frame, x: (frame - from) / span, hz: 0, y: 0, timeOnly: true })
    }
    timeline.addEventListener('pointermove', hover)
    timeline.addEventListener('pointerleave', leave)
    return () => {
      timeline.removeEventListener('pointermove', hover)
      timeline.removeEventListener('pointerleave', leave)
    }
  }, [timeline, u, c.start, from, to, span])
  useEffect(() => {
    let raf = 0,
      prior = -1
    function position() {
      const frame = u.cursor()
      if (frame !== prior && marker.current) {
        prior = frame
        const x = (frame - c.start - from) / span
        marker.current.hidden = span <= 0 || x < 0 || x >= 1
        if (!marker.current.hidden) marker.current.style.left = 100 * x + '%'
      }
      raf = requestAnimationFrame(position)
    }
    position()
    return () => cancelAnimationFrame(raf)
  }, [u, c.start, from, span])
  function zoom(factor: number, at: Point) {
    const absolute = c.start + at.frame
    u.zoom(factor, ((absolute - u.origin) * u.pps) / RATE)
    u.scroll(Math.max(0, absolute - (at.x * u.width * RATE) / u.pps))
  }
  useEffect(() => {
    const surface = ref.current
    if (!surface) return
    function wheel(event: WheelEvent) {
      if (span <= 0) return
      const pointAtCursor = point(event.clientX, event.clientY)
      const factor = Math.exp(-clamp(event.deltaY, -240, 240) / 300)
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault()
        zoom(factor, pointAtCursor)
      } else if (event.altKey) {
        event.preventDefault()
        changeDisplay(frequencyZoom(show, pointAtCursor.y, factor))
      } else if (event.deltaX || event.shiftKey) {
        event.preventDefault()
        const pixels = event.deltaX || event.deltaY
        u.scroll(clamp(u.origin + (pixels * RATE) / u.pps, 0, c.start + c.length - 1))
      }
    }
    surface.addEventListener('wheel', wheel, { passive: false })
    return () => surface.removeEventListener('wheel', wheel)
  }, [ref, u, c.start, c.length, from, span, show, changeDisplay])

  function begin(event: PointerEvent<HTMLDivElement>) {
    if (span <= 0 || event.button !== 0) return
    ref.current?.focus({ preventScroll: true })
    const start = point(event.clientX, event.clientY),
      prior = u.range,
      priorBand = band
    const timeOnly = event.shiftKey || clicks
    const bandOnly = event.altKey && !clicks
    let moved = false
    drag(
      event,
      (m) => {
        const end = point(m.clientX, m.clientY)
        if (!moved && Math.hypot(event.clientX - m.clientX, event.clientY - m.clientY) < 2) return
        moved = true
        inspect(end)
        if (!timeOnly && Math.abs(m.clientY - event.clientY) >= 2 && start.hz !== end.hz)
          changeBand({ lo: Math.min(start.hz, end.hz), hi: Math.max(start.hz, end.hz) })
        if (!bandOnly && Math.abs(m.clientX - event.clientX) >= 2) editRange(start.frame, end.frame)
      },
      () => {
        if (!moved) {
          if (event.shiftKey) editRange(clamp(u.cursor() - c.start, 0, c.length), start.frame)
          u.seek(c.start + start.frame)
          inspect(start)
        }
      },
      () => {
        changeBand(priorBand)
        u.range = prior
        inspect(start)
        u.notify()
      },
    )
  }

  function focusPosition(): Point {
    const frame = clamp(u.cursor() - c.start, from, Math.max(from, to - 1))
    const hz = clamp((band.lo + band.hi) * 0.5, show.minHz, show.maxHz)
    return { frame, hz: Math.round(hz), x: (frame - from) / Math.max(1, span), y: spectralY(show, hz) }
  }
  function keys(e: KeyboardEvent) {
    if (u.job || span <= 0) return
    const old = cursor.current ?? focusPosition()
    if (!e.shiftKey) anchor.current = undefined
    if (e.shiftKey && !anchor.current) anchor.current = old
    const horizontal = ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)
    if (horizontal) {
      const amount = e.ctrlKey || e.metaKey ? 1 : Math.max(1, Math.round(span / Math.max(1, w)))
      const frame = clamp(
        e.key === 'Home'
          ? 0
          : e.key === 'End'
            ? c.length - 1
            : old.frame + (e.key === 'ArrowRight' ? amount : -amount),
        0,
        c.length - 1,
      )
      if (e.shiftKey && anchor.current) editRange(anchor.current.frame, frame)
      u.seekVisible(c.start + frame)
      inspect({ ...old, frame, x: clamp((frame - from) / span, 0, 1) })
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      const dir = e.key === 'ArrowUp' ? 1 : -1
      const resolution = e.ctrlKey || e.metaKey ? 1 : Math.max(1, Math.round(RATE / show.fft))
      const hz = clamp(old.hz + dir * resolution, show.minHz, show.maxHz)
      if (e.shiftKey && anchor.current && hz !== anchor.current.hz)
        changeBand({
          lo: Math.min(hz, anchor.current.hz),
          hi: Math.max(hz, anchor.current.hz),
        })
      inspect({ ...old, hz, y: spectralY(show, hz) })
    } else if (['+', '=', '-'].includes(e.key)) {
      const factor = e.key === '-' ? 0.5 : 2
      if (e.altKey) changeDisplay(frequencyZoom(show, old.y, factor))
      else zoom(factor, old)
    } else if (e.key === 'Enter') enter()
    else if (['Escape', 'Backspace', 'Delete'].includes(e.key)) {
      if (u.pairOwner === 'spectral') u.endAudition('spectral')
      else clearSelection()
    } else return
    e.preventDefault()
    e.stopPropagation()
  }
  return (
    <div
      ref={ref}
      className="spectral-tile"
      tabIndex={0}
      role="region"
      aria-label="Spectrogram editor"
      title="Drag time and frequency · Shift-drag time · Alt-drag frequency · Ctrl-wheel time zoom · Alt-wheel frequency zoom · Arrow keys inspect"
      onPointerDown={begin}
      onPointerMove={(event) => inspect(point(event.clientX, event.clientY))}
      onPointerLeave={() => inspect()}
      onFocus={() => inspect(focusPosition())}
      onBlur={() => {
        inspect()
        anchor.current = undefined
      }}
      onKeyDown={keys}
      onKeyUp={(e) => {
        if (e.key === 'Shift') anchor.current = undefined
      }}
    >
      {span <= 0 ? (
        <p>Move into the clip or choose Fit.</p>
      ) : (
        <>
          <canvas
            ref={canvas}
            className={tile ? '' : 'spectral-stale'}
            role="img"
            aria-label={
              c.name +
              ' spectrum, ' +
              show.fft +
              ' points, ' +
              show.window +
              ' window, ' +
              clock(c.start + from) +
              ' to ' +
              clock(c.start + to)
            }
          />
          {[50, 100, 250, 500, 1000, 2000, 4000, 8000, 16000]
            .filter((v) => v > show.minHz && v < show.maxHz)
            .filter((_, i) => h > 260 || i % 2 === 0)
            .map((hz) => (
              <span key={hz} style={{ top: spectralY(show, hz) * 100 + '%' }}>
                {hz >= 1000 ? hz / 1000 + 'k' : hz}
              </span>
            ))}
          {(u.range || showBand) && bounds && <i className="frequency-box" style={bounds} />}
          {print && <i className="noise-range" style={print} />}
          <i className="cross-v" ref={vertical} hidden />
          <i className="cross-h" ref={horizontal} hidden />
          <i className="clip-cursor spectrum-position" ref={marker} />
          {layer &&
            createPortal(<i ref={guide} aria-hidden="true" className="spectral-guide" hidden />, layer)}
          <output
            ref={output}
            hidden
            aria-live="off"
            aria-label="Spectrogram cursor"
            className="spectrum-reading"
          />
        </>
      )}
    </div>
  )
}
