import { useRef, useState, type PointerEvent } from 'react'
import { clamp, findClip } from '../domain'
import { envelope } from '../engine/math'
import { insertPoint } from '../automation'
import { RATE, type Clip, type Point } from '../model'
import { drag, type Props } from './common'
import './gain.css'

type Region = Props & { clip: Clip; x: number; width: number; height: number; edit: boolean }
export function InlineGain({ u, clip: c, x, width, height, edit }: Region) {
  const ref = useRef<HTMLDivElement>(null)
  const [current, select] = useState<number>()
  const lane = c.automation?.find((l) => l.param === 'gainDb')
  const points = lane?.points ?? []
  const env = lane && envelope([lane], 'gainDb', u.map, c.gainDb, c.start)
  const ppf = u.pps / RATE,
    offset = (c.start - u.origin) * ppf - x
  const local = (pixel: number) => clamp((pixel - offset) / ppf, 0, c.length)
  const pos = (frame: number) => frame * ppf + offset
  const ordinate = (db: number) => 5 + clamp((12 - db) / 72, 0, 1) * (height - 10)
  if ((!env && !edit) || width < 4 || height < 12) return null
  function change(label: string, preview: boolean, fn: (points: Point[]) => void) {
    if (!edit) return
    const op = preview ? u.preview : u.edit
    op(label, (s) => {
      const item = findClip(s, c.id)
      if (!item || item.track.locked) throw Error('Unlock the track to edit its clip gain.')
      const lanes = (item.clip.automation ??= [])
      let line = lanes.find((l) => l.param === 'gainDb')
      if (!line) {
        line = { param: 'gainDb', points: [] }
        lanes.push(line)
      }
      line.disabled = false
      fn(line.points)
      if (!line.points.length && !line.lfo) lanes.splice(lanes.indexOf(line), 1)
    })
  }
  function pointAt(clientX: number, clientY: number, free: boolean, rect: DOMRect) {
    const abs = u.snapped(c.start + local(clientX - rect.left), free, c.start, [c.id])
    return {
      frame: clamp(abs - c.start, 0, c.length),
      value: clamp(Math.round((12 - (72 * (clientY - rect.top - 5)) / (height - 10)) * 10) / 10, -60, 12),
      curve: 0,
    }
  }
  function put(e: PointerEvent, original?: Point) {
    if (e.button !== 0 || !edit) return
    const rect = ref.current!.getBoundingClientRect()
    const old = current
    const start = original ?? pointAt(e.clientX, e.clientY, e.ctrlKey || e.metaKey, rect)
    const update = (next: Point) => {
      if (original) next = { ...original, value: next.value, frame: next.frame }
      change(original ? 'Adjust clip gain point' : 'Draw clip gain point', true, (p) => {
        if (!p.length) {
          p.push({ frame: 0, value: c.gainDb, curve: 0 })
          p.push({ frame: c.length, value: c.gainDb, curve: 0 })
        }
        const i = p.findIndex((pt) => pt.frame === start.frame)
        if (i >= 0) {
          next.frame = clamp(
            next.frame,
            p[i - 1] ? p[i - 1].frame + 1 : 0,
            p[i + 1] ? p[i + 1].frame - 1 : c.length,
          )
          p.splice(i, 1)
        }
        insertPoint(p, next)
      })
      select(next.frame)
    }
    if (!original) update(start)
    else select(start.frame)
    drag(
      e,
      (m) => {
        const p = pointAt(m.clientX, m.clientY, m.ctrlKey || m.metaKey, rect)
        if (m.shiftKey) {
          p.frame = start.frame
          p.value = clamp(
            Math.round((start.value + ((e.clientY - m.clientY) * 7.2) / (height - 10)) * 10) / 10,
            -60,
            12,
          )
        }
        update(p)
      },
      u.commitPreview,
      () => {
        u.cancel()
        select(old)
      },
    )
  }
  function remove(p: Point) {
    change('Remove clip gain point', false, (points) => {
      const index = points.findIndex((v) => v.frame === p.frame)
      if (index >= 0) points.splice(index, 1)
    })
    select(undefined)
  }
  function nudge(p: Point, dx: number, dy: number) {
    let f = p.frame
    change('Adjust clip gain point', false, (points) => {
      const i = points.findIndex((v) => v.frame === p.frame)
      if (i < 0) return
      f = clamp(
        p.frame + dx,
        points[i - 1] ? points[i - 1].frame + 1 : 0,
        points[i + 1] ? points[i + 1].frame - 1 : c.length,
      )
      points[i].frame = f
      points[i].value = clamp(Math.round((p.value + dy) * 10) / 10, -60, 12)
    })
    select(f)
    requestAnimationFrame(() =>
      ref.current?.querySelector<HTMLElement>('[data-frame="' + f + '"]')?.focus({ preventScroll: true }),
    )
  }
  let d = ''
  for (let i = 0; i <= Math.ceil(width); i += 2) {
    const v = env?.at(local(i)) ?? c.gainDb
    d += (i ? 'L' : 'M') + i + ' ' + ordinate(v).toFixed(2)
  }
  const chosen = points.find((p) => p.frame === current)
  return (
    <div
      className={'inline-gain' + (edit ? ' editing' : '')}
      ref={ref}
      style={{ left: x, width, height }}
      onPointerDown={(e) => put(e)}
      onContextMenu={(e) => {
        e.preventDefault()
        e.stopPropagation()
      }}
      role="group"
      aria-label={c.name + ' clip gain envelope · ' + points.length + ' points'}
    >
      <svg viewBox={'0 0 ' + width + ' ' + height} preserveAspectRatio="none" aria-hidden="true">
        <path
          fill="none"
          d={d}
          strokeWidth={edit ? 1.7 : 1.3}
          stroke={lane?.disabled ? '#adbac6' : '#ffdf96'}
        />
      </svg>
      {edit &&
        points
          .filter((p) => pos(p.frame) >= -2 && pos(p.frame) <= width + 2)
          .map((p, i) => (
            <button
              type="button"
              className="gain-handle"
              key={i}
              aria-pressed={current === p.frame}
              data-frame={p.frame}
              title={p.frame + ' frames · ' + p.value + ' dB · Shift for fine changes'}
              aria-label={'Clip gain at ' + p.frame + ' frames, ' + p.value + ' dB'}
              style={{ left: clamp(pos(p.frame), 6, width - 6), top: ordinate(p.value) }}
              onPointerDown={(e) => put(e, p)}
              onContextMenu={(e) => {
                e.preventDefault()
                e.stopPropagation()
                remove(p)
              }}
              onClick={() => select(p.frame)}
              onKeyDown={(e) => {
                if (
                  !['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Delete', 'Backspace'].includes(e.key)
                )
                  return
                e.preventDefault()
                e.stopPropagation()
                if (e.key === 'Delete' || e.key === 'Backspace') {
                  remove(p)
                  return
                }
                const dx =
                  (e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0) * (e.shiftKey ? 48 : 1)
                const dy = (e.key === 'ArrowDown' ? -1 : e.key === 'ArrowUp' ? 1 : 0) * (e.shiftKey ? 0.1 : 1)
                nudge(p, dx, dy)
              }}
            />
          ))}
      {edit && chosen && width > 110 && (
        <span className="gain-readout">
          {chosen.value} dB · {chosen.frame} fr
        </span>
      )}
    </div>
  )
}
