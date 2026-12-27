import { useMemo, useState } from 'react'
import { Btn, drag, Num, type Props } from './common'
import { clamp } from '../domain'
import { Envelope } from '../engine/math'
import { insertPoint } from '../automation'
import type { Clip, Lane, Point } from '../model'

/** Each scene layer owns its clip and local sample coordinates. Keep the
 * graph small even for a cell copied from a densely written arrangement. */
export function CellGain({ u, clip, cellId }: Props & { clip: Clip; cellId: string }) {
  const [selected, select] = useState(0)
  const [preview, display] = useState<{ from?: number; point: Point }>()
  const envelope = clip.automation?.find((l) => l.param === 'gainDb')
  const values = useMemo(() => envelope?.points ?? [], [envelope])
  const frame = Math.min(clip.length, selected)
  const position = values.findIndex((p) => p.frame === frame)
  const current = values[position]
  const line = useMemo(() => (values.length ? new Envelope(values) : undefined), [values])
  const point = current ?? { frame, value: line?.at(frame) ?? clip.gainDb, curve: 0 }
  const laneRead = !envelope?.disabled
  function edit(label: string, change: (l: Lane) => void) {
    u.live.edit(label, (_set, _scene, cell) => {
      if (!cell || cell.id !== cellId) throw Error('Select the original cell to finish editing its level.')
      const target = cell.clips.find((c) => c.id === clip.id)
      if (!target) throw Error('Select this layer again.')
      const lanes = (target.automation ??= [])
      let lane = lanes.find((l) => l.param === 'gainDb')
      if (!lane) {
        lane = { param: 'gainDb', points: [] }
        lanes.push(lane)
      }
      change(lane)
    })
  }
  function commit(p: Point, from?: number) {
    if (from !== undefined && p.frame !== from && values.some((q) => q.frame === p.frame)) {
      u.warn('A point already occupies that frame. Choose an open frame.')
      return
    }
    const target = { frame: p.frame, value: p.value, curve: p.curve }
    edit('Edit cell gain envelope', (lane) => {
      if (from !== undefined) {
        const at = lane.points.findIndex((pt) => pt.frame === from)
        if (at < 0) throw Error('The selected point changed. Select it again.')
        lane.points.splice(at, 1)
      }
      insertPoint(lane.points, target)
    })
    select(target.frame)
  }
  const graph = useMemo(() => {
    if (!preview) return line
    const next = values.filter((p) => p.frame !== preview.from)
    insertPoint(next, preview.point)
    return new Envelope(next)
  }, [preview, values, line])
  const x = (f: number) => 4 + (f / clip.length) * 192
  const y = (level: number) => 5 + clamp((12 - level) / 72, 0, 1) * 64
  const path = Array.from(
    { length: 97 },
    (_, i) =>
      (i ? 'L' : 'M') + (4 + 2 * i) + ' ' + y(graph?.at((clip.length * i) / 96) ?? clip.gainDb).toFixed(2),
  ).join('')
  const mark = preview?.point ?? point
  const busy = u.live.recording || u.files.readOnly
  const at = Math.max(0, position)
  return (
    <details className="cell-automation">
      <summary>
        Layer gain · {values.length} {values.length === 1 ? 'point' : 'points'}
        {laneRead ? '' : ' · off'}
      </summary>
      <div className="stack">
        <small>
          {clip.name} · {clip.length.toLocaleString()} frames. Click to add or drag a point. The cell level
          applies after this envelope.
        </small>
        <button
          type="button"
          className="cell-curve"
          disabled={busy}
          aria-label={'Layer gain graph · frame ' + mark.frame + ' · ' + mark.value.toFixed(1) + ' dB'}
          onClick={(e) => {
            if (e.detail === 0 && !current) commit(point)
          }}
          onPointerDown={(e) => {
            if (e.button !== 0) return
            const rect = e.currentTarget.getBoundingClientRect()
            const px = (v: number) => ((v - rect.left) * 200) / rect.width
            const py = (v: number) => ((v - rect.top) * 74) / rect.height
            let nearest: Point | undefined,
              distance = 8
            for (const p of values) {
              const d = Math.hypot(x(p.frame) - px(e.clientX), y(p.value) - py(e.clientY))
              if (d < distance) {
                nearest = p
                distance = d
              }
            }
            const from = nearest?.frame
            const read = (event: { clientX: number; clientY: number }): Point => ({
              frame: clamp(Math.round(((px(event.clientX) - 4) * clip.length) / 192), 0, clip.length),
              value: clamp(Math.round(10 * (12 - ((py(event.clientY) - 5) * 72) / 64)) / 10, -60, 12),
              curve: nearest?.curve ?? 0,
            })
            let moved = false
            display({ from, point: nearest ?? read(e) })
            drag(
              e,
              (event) => {
                if (!moved && Math.hypot(event.clientX - e.clientX, event.clientY - e.clientY) < 2) return
                moved = true
                display({ from, point: read(event) })
              },
              (event) => {
                display(undefined)
                if (!moved && nearest) select(nearest.frame)
                else commit(read(event), from)
              },
              () => display(undefined),
            )
          }}
        >
          <svg viewBox="0 0 200 74" width="100%" height="100%" preserveAspectRatio="none" aria-hidden="true">
            <path d={'M4 ' + y(0) + 'H196'} stroke="#fff5" strokeDasharray="4 3" />
            <path d={path} stroke={laneRead ? '#97e5dc' : '#abb2bb'} strokeWidth="1.6" fill="none" />
            {Array.from({ length: Math.min(values.length, 20) }, (_, i) => {
              const v =
                values[Math.round((i * (values.length - 1)) / Math.max(1, Math.min(values.length, 20) - 1))]
              return (
                v.frame !== preview?.from && (
                  <circle key={i} cx={x(v.frame)} cy={y(v.value)} r="2.4" fill="#97e5dc" />
                )
              )
            })}
            <circle
              cx={x(mark.frame)}
              cy={y(mark.value)}
              r="3.4"
              fill={preview || current ? '#c3f67f' : '#181b21'}
              stroke="#c3f67f"
            />
          </svg>
        </button>
        <div className="flex wrap">
          {values.length > 0 && (
            <label>
              Point{' '}
              <Num
                label="Layer gain point"
                min={1}
                max={values.length}
                value={at + 1}
                onSet={(n) => select(values[n - 1].frame)}
              />
            </label>
          )}
          <label>
            Frame <Num label="Layer gain frame" min={0} max={clip.length} value={frame} onSet={select} />
          </label>
          <label>
            dB{' '}
            <Num
              label="Layer gain value"
              disabled={busy}
              min={-60}
              max={12}
              step={0.1}
              value={point.value}
              onSet={(value) => commit({ ...point, value }, current?.frame)}
            />
          </label>
          <label>
            Curve{' '}
            <Num
              label="Layer gain curve"
              disabled={busy}
              min={-1}
              max={1}
              step={0.05}
              value={point.curve}
              onSet={(curve) => commit({ ...point, curve }, current?.frame)}
            />
          </label>
        </div>
        <div className="flex wrap">
          <Btn title="Add layer gain point" disabled={busy || !!current} onClick={() => commit(point)}>
            Add
          </Btn>
          <Btn
            title="Delete layer gain point"
            disabled={busy || !current}
            onClick={() => edit('Remove cell gain point', (l) => l.points.splice(position, 1))}
          >
            Delete
          </Btn>
          <Btn
            title="Read layer envelope"
            disabled={busy || !envelope}
            active={laneRead}
            onClick={() =>
              edit('Toggle cell envelope', (l) => {
                l.disabled = laneRead
              })
            }
          >
            Read
          </Btn>
        </div>
        {preview && (
          <small>
            {mark.frame} · {mark.value.toFixed(1)} dB
          </small>
        )}
      </div>
    </details>
  )
}
