import { useRef, useState, type PointerEvent } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import { id } from '../domain'
import { RATE } from '../model'
import { Btn, Field, Num, TextBox } from '../ui/common'
import { MeterLine } from './Meters'
import { positionAt, bearings, turn } from './motion'
import {
  OBJECT_LIMIT,
  POINT_LIMIT,
  type Layout,
  type SpatialObject,
  type SpatialPoint,
  type SpatialProfile,
} from './model'
import { FeedLevel, SourceFields, type Edit, type Input } from './Routes'
import type { SpatialReport } from './render'

function point(angle: number, radius: number) {
  const phi = (angle * Math.PI) / 180
  return [100 - radius * Math.sin(phi), 100 - radius * Math.cos(phi)]
}
function direction(angle: number) {
  return angle > 0 ? angle + '° left' : angle < 0 ? -angle + '° right' : 'Center'
}
type DialProps = {
  layout: Layout
  points: SpatialPoint[]
  current: SpatialPoint
  write: (azimuth: number) => void
}
function Dial({ layout, points, current, write }: DialProps) {
  const [draft, setDraft] = useState<number>()
  const pointer = useRef<number | undefined>(undefined)
  const angle = draft ?? current.azimuth
  function read(e: PointerEvent<SVGSVGElement>) {
    const box = e.currentTarget.getBoundingClientRect()
    const x = box.left + box.width / 2 - e.clientX,
      y = box.top + box.height / 2 - e.clientY
    if (Math.hypot(x, y) < 4) return angle
    const step = e.shiftKey ? 0.1 : 1
    return +(Math.round((Math.atan2(x, y) * 180) / Math.PI / step) * step).toFixed(1)
  }
  function move(e: PointerEvent<SVGSVGElement>) {
    if (pointer.current === e.pointerId) setDraft(read(e))
  }
  function cancel() {
    pointer.current = undefined
    setDraft(undefined)
  }
  const [x, y] = point(angle, 61)
  const ring = bearings(layout).slice(0, -1)
  return (
    <svg
      className="sp-dial"
      viewBox="0 0 200 200"
      role="slider"
      tabIndex={0}
      aria-label="Position around listener"
      aria-valuemin={-180}
      aria-valuemax={180}
      aria-valuenow={angle}
      aria-valuetext={direction(angle)}
      aria-orientation="horizontal"
      onPointerDown={(e) => {
        if (e.button !== 0 || pointer.current !== undefined) return
        e.currentTarget.focus()
        e.currentTarget.setPointerCapture(e.pointerId)
        pointer.current = e.pointerId
        move(e)
      }}
      onPointerMove={move}
      onPointerCancel={cancel}
      onLostPointerCapture={cancel}
      onPointerUp={(e) => {
        if (pointer.current !== e.pointerId) return
        const azimuth = read(e)
        cancel()
        if (azimuth !== current.azimuth) write(azimuth)
      }}
      onKeyDown={(e) => {
        const step = e.shiftKey ? 10 : 1
        const next: Record<string, number> = {
          ArrowLeft: angle - step,
          ArrowRight: angle + step,
          ArrowDown: angle - step,
          ArrowUp: angle + step,
          Home: -180,
          End: 180,
        }
        if (e.key === 'Escape' && pointer.current !== undefined) {
          cancel()
        } else if (Object.hasOwn(next, e.key)) write(Math.max(-180, Math.min(180, next[e.key])))
        else return
        e.stopPropagation()
        e.preventDefault()
      }}
    >
      <circle cx="100" cy="100" r="61" fill="#161a20" stroke="#52606e" />
      {ring.map(([key, bearing]) => {
        const [x, y] = point(bearing, 83)
        return (
          <text key={key} x={x} y={y} textAnchor="middle" dominantBaseline="middle">
            {key}
          </text>
        )
      })}
      {points.map((p, i) => {
        const phi = p === current ? angle : p.azimuth
        const [x, y] = point(phi, 61)
        const last = points[i - 1]
        const a = last === current ? angle : last?.azimuth
        return (
          <g key={p.frame}>
            {last && (
              <path
                fill="none"
                stroke="#96c2bb"
                strokeWidth="3"
                d={
                  'M' +
                  point(a, 61).join(',') +
                  ' A61 61 0 0 ' +
                  (turn(a, phi) < 0 ? 1 : 0) +
                  ' ' +
                  x +
                  ' ' +
                  y
                }
              />
            )}
            <circle cx={x} cy={y} r="4" fill="#bae3de" />
          </g>
        )
      })}
      <line x1="100" y1="100" x2={x} y2={y} stroke="var(--accent)" strokeWidth="2" />
      <circle cx={x} cy={y} r="8" fill="var(--accent)" stroke="#16200e" />
      <circle cx="100" cy="100" r="29" fill="#252d35" />
      <text x="100" y={current.elevation ? 92 : 100} textAnchor="middle" dominantBaseline="middle">
        {angle}°
      </text>
      {!!current.elevation && (
        <text x="100" y="109" textAnchor="middle" dominantBaseline="middle">
          ↑{current.elevation}°
        </text>
      )}
    </svg>
  )
}

type ObjectEdit = (name: string, fn: (obj: SpatialObject) => void) => void
type PathProps = { obj: SpatialObject; edit: ObjectEdit; layout: Layout; size: number }
function PathEditor({ obj, edit, layout, size }: PathProps) {
  const [selected, setSelected] = useState(obj.points[0].frame)
  const [insert, setInsert] = useState(() => Math.max(1, Math.floor(size / 2)))
  const [note, setNote] = useState('')
  const points = obj.points
  const current = points.find((v) => v.frame === selected) ?? points[0]
  const duplicate = (n: number) => points.some((p) => p.frame === n)
  const end = Math.max(1, size, points[points.length - 1].frame, insert)
  function change(delta: Partial<SpatialPoint>) {
    const frame = delta.frame ?? current.frame
    if (frame !== current.frame && duplicate(frame)) return setNote('There is already a point at this frame.')
    setNote('')
    edit('Move spatial point', (item) => {
      const point = item.points.find((v) => v.frame === current.frame)
      if (point) Object.assign(point, delta)
      item.points.sort((a, b) => a.frame - b.frame)
    })
    setSelected(frame)
  }
  function add() {
    if (duplicate(insert) || points.length >= POINT_LIMIT) return
    setNote('')
    edit('Add spatial point', (item) => {
      const position = positionAt(points, insert)
      item.points.push({
        frame: insert,
        azimuth: +position.azimuth.toFixed(2),
        ...(position.elevation ? { elevation: +position.elevation.toFixed(2) } : {}),
      })
      item.points.sort((a, b) => a.frame - b.frame)
    })
    setSelected(insert)
    const next = points.find((v) => v.frame > insert)?.frame ?? end
    if (next > insert) setInsert(Math.ceil((insert + next) / 2))
  }
  return (
    <div className="sp-path">
      <Dial layout={layout} points={points} current={current} write={(azimuth) => change({ azimuth })} />
      <div className="sp-edit-path">
        <div className={'sp-point-fields' + (layout.endsWith('.4') ? ' sp-3d' : '')}>
          <Field label="Point">
            <select
              aria-label="Point"
              value={current.frame}
              onChange={(e) => {
                setNote('')
                setSelected(+e.target.value)
              }}
            >
              {points.map((p, i) => (
                <option key={p.frame} value={p.frame}>
                  {i + 1} · {(p.frame / RATE).toFixed(3)} s
                </option>
              ))}
            </select>
          </Field>
          <Field label="Frame">
            <Num label="Point frame" value={current.frame} min={0} onSet={(frame) => change({ frame })} />
          </Field>
          <Field label="Azimuth °">
            <Num
              label="Azimuth degrees"
              value={current.azimuth}
              digits={2}
              min={-180}
              max={180}
              step={0.1}
              onSet={(azimuth) => change({ azimuth })}
            />
          </Field>
          {layout.endsWith('.4') && (
            <Field label="Elevation °">
              <Num
                label="Elevation degrees"
                value={current.elevation ?? 0}
                digits={2}
                min={0}
                max={90}
                step={0.1}
                onSet={(elevation) => change({ elevation })}
              />
            </Field>
          )}
          <Btn
            title="Remove point"
            disabled={points.length < 2}
            onClick={() =>
              edit('Remove spatial point', (item) => {
                item.points = item.points.filter((p) => p.frame !== current.frame)
              })
            }
          >
            <Trash2 />
          </Btn>
        </div>
        <div className="sp-point-rail">
          {points.map((p) => (
            <i
              key={p.frame}
              className={p === current ? 'active' : ''}
              style={{ left: (p.frame * 100) / end + '%' }}
            />
          ))}
          <input
            type="range"
            min={0}
            max={end}
            step={1}
            aria-label="Insertion position"
            value={insert}
            onChange={(e) => setInsert(+e.target.value)}
          />
        </div>
        <div className="sp-actions">
          <Field label="Insert frame">
            <Num label="Insert frame" min={0} value={insert} onSet={setInsert} />
          </Field>
          <Btn title="Add point" disabled={duplicate(insert) || points.length >= POINT_LIMIT} onClick={add}>
            <Plus /> Add point
          </Btn>
          <small>{duplicate(insert) ? 'Frame occupied' : (insert / RATE).toFixed(3) + ' s'}</small>
        </div>
        {note && (
          <small className="sp-alert" role="alert">
            {note}
          </small>
        )}
        <small>
          Drag the dot to position the selected point. Positive angles move left. Timing follows project
          frames at 48 kHz.
        </small>
      </div>
    </div>
  )
}

type ObjectsProps = {
  profile: SpatialProfile
  list: Input[]
  source: Input
  edit: Edit
  size: number
  result?: SpatialReport
}
export function Objects({ profile, list, source, edit, size, result }: ObjectsProps) {
  const objects = profile.objects ?? []
  const [selected, setSelected] = useState(objects[0]?.id)
  const obj = objects.find((v) => v.id === selected) ?? objects[0]
  const change: ObjectEdit = (label, fn) =>
    edit(label, (p) => {
      const record = p.objects?.find((v) => v.id === obj?.id)
      if (record) fn(record)
    })
  function add() {
    const key = id()
    edit('Add spatial object', (p) => {
      const records = (p.objects ??= [])
      records.push({
        id: key,
        name: 'Object ' + (records.length + 1),
        trackId: source.track.id,
        signal: 'mid',
        gainDb: 0,
        points: [{ frame: 0, azimuth: 0 }],
      })
    })
    setSelected(key)
  }
  const overlap =
    obj &&
    profile.routes.some(
      (r) =>
        r.trackId === obj.trackId &&
        !r.muted &&
        (r.signal === obj.signal || (typeof obj.signal === 'string' && typeof r.signal === 'string')),
    )
  const set = (delta: Partial<SpatialObject>) =>
    change('Change spatial object', (item) => Object.assign(item, delta))
  return (
    <div className="sp-objects">
      <div className="sp-object-tools">
        {obj && (
          <>
            <select aria-label="Motion object" value={obj.id} onChange={(e) => setSelected(e.target.value)}>
              {objects.map((v, i) => (
                <option key={v.id} value={v.id}>
                  {i + 1} · {v.name}
                </option>
              ))}
            </select>
            <TextBox
              label="Object name"
              maxLength={80}
              value={obj.name}
              onSet={(v) => {
                if (v.trim()) set({ name: v.trim() })
              }}
            />
            <Btn
              title="Remove object"
              onClick={() =>
                edit('Remove spatial object', (p) => {
                  p.objects = p.objects?.filter((v) => v.id !== obj.id)
                })
              }
            >
              <Trash2 />
            </Btn>
          </>
        )}
        <Btn title="Add object" disabled={objects.length >= OBJECT_LIMIT} onClick={add}>
          <Plus /> Add object
        </Btn>
      </div>
      {obj && (
        <>
          <div className="sp-object-inputs">
            <SourceFields feed={obj} list={list} label="object" set={set} />
            <FeedLevel feed={obj} label="object" set={set} />
            <MeterLine label="Object" meter={result?.objects.find((v) => v.id === obj.id)?.level} />
          </div>
          {overlap && (
            <small className="sp-alert">
              This signal also feeds the bed. Check for double routing before printing.
            </small>
          )}
          <PathEditor key={obj.id} layout={profile.layout} obj={obj} edit={change} size={size} />
        </>
      )}
      <small>
        Objects follow the shortest horizontal arc.{' '}
        {profile.layout.endsWith('.4') ? 'Elevation reaches 90° overhead. ' : ''}WAV mixes motion into the
        speakers. ADM BW64 keeps the bed, objects and paths separate at 48 kHz, 24-bit PCM.
      </small>
    </div>
  )
}
