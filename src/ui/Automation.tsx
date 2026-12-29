import { WriteTools } from './WriteTools'
import { useMemo, useState } from 'react'
import { Copy, Clipboard, Minus, Plus, Trash2 } from 'lucide-react'
import { clamp, lane } from '../domain'
import {
  convert,
  fraction,
  insertPoint,
  movePoints,
  renderedEnvelope,
  setLine,
  targets,
  thin,
} from '../automation'
import { Envelope } from '../engine/math'
import { RATE, PPQ, type Point, type Lane } from '../model'
import { Grid } from './grid'
import { Btn, color, drag, Num, type Props, useSize } from './common'

export function Automation({ u }: Props) {
  const t = u.track ?? u.song.master
  const { ref, w, h } = useSize<HTMLDivElement>()
  const [chosen, setChosen] = useState<number[]>([])
  const [copy, setCopy] = useState<Point[]>([])
  const selected = t.clips.find((c) => c.id === (u.selected[0] ?? u.pointed))
  const info = targets(t)
  if (selected && !t.locked)
    info.push({
      param: 'clipGain',
      name: 'Clip · Gain',
      min: -60,
      max: 12,
      step: 0.1,
      unit: 'dB',
      value: selected.gainDb,
    })
  const target = info.find((item) => item.param === u.automationParam) ?? info[0]
  const param = target.param
  const isClip = param === 'clipGain' && !!selected
  const origin = isClip ? selected.start : 0
  const local = (f: number) => (isClip ? clamp(f - origin, 0, selected.length) : f)
  const actual = isClip ? 'gainDb' : param
  const env = (isClip ? selected.automation : t.automation)?.find((item) => item.param === actual)
  function getLane(d: typeof t) {
    if (!isClip) return lane(d, param)
    const c = d.clips.find((c) => c.id === selected.id)
    if (!c) throw Error('Select a clip on this track.')
    const lanes = (c.automation ??= [])
    let l = lanes.find((o) => o.param === actual)
    if (!l) {
      l = { param: actual, points: [] }
      lanes.push(l)
    }
    return l
  }
  const points = env?.points ?? []
  const chosenSet = useMemo(() => new Set(chosen), [chosen])
  const picked = useMemo(() => points.filter((p) => chosenSet.has(p.frame)), [points, chosenSet])
  const focus = picked[0]
  const ppf = u.pps / RATE
  const x = (f: number) => (f + origin - u.origin) * ppf
  const y = (v: number) => 8 + (1 - fraction(target, v)) * Math.max(1, h - 16)
  const a = (clientX: number, free = false) =>
    local(u.snapped(u.origin + (clientX - ref.current!.getBoundingClientRect().left) / ppf, free))
  const b = (clientY: number) =>
    convert(target, 1 - (clientY - ref.current!.getBoundingClientRect().top - 8) / Math.max(1, h - 16))
  const modify = (label: string, fn: (p: Point[]) => void, preview = false) =>
    u.trackEdit(t.id, label, (d) => fn(getLane(d).points), preview)
  const valueAt = (f: number) => renderedEnvelope(points, target.value, f)
  const line = useMemo(
    () => new Envelope(points.length ? points : [{ frame: 0, value: target.value, curve: 0 }]),
    [points, target.value],
  )
  const modulated = useMemo(
    () =>
      env?.lfo
        ? new Envelope(
            points.length ? points : [{ frame: 0, value: target.value, curve: 0 }],
            env.lfo,
            u.map,
            origin,
          )
        : undefined,
    [points, env?.lfo, target.value, u.map, origin],
  )
  const handles = useMemo(() => {
    const lower = (frame: number) => {
      let lo = 0,
        hi = points.length
      while (lo < hi) {
        const mid = (lo + hi) >>> 1
        if (points[mid].frame < frame) lo = mid + 1
        else hi = mid
      }
      return lo
    }
    const from = lower(u.origin - origin - 7 / ppf)
    const end = lower(u.origin - origin + (w + 7) / ppf)
    if (end - from < Math.max(96, w / 5)) return { list: points.slice(from, end), dense: false, peaks: '' }
    const selected = new Map<number, Point>()
    const columns = new Map<number, { lo: number; hi: number }>()
    for (let i = from; i < end; i++) {
      const p = points[i],
        pixel = Math.floor(x(p.frame)),
        key = Math.floor(pixel / 18)
      if (!selected.has(key) || chosenSet.has(p.frame) || p === focus) selected.set(key, p)
      const existing = columns.get(pixel)
      if (existing) {
        existing.lo = Math.min(existing.lo, p.value)
        existing.hi = Math.max(existing.hi, p.value)
      } else columns.set(pixel, { lo: p.value, hi: p.value })
    }
    let peaks = ''
    for (const [x, span] of columns)
      if (span.lo !== span.hi) peaks += 'M' + x + ' ' + y(span.lo).toFixed(2) + 'V' + y(span.hi).toFixed(2)
    if (focus && x(focus.frame) >= 0 && x(focus.frame) <= w)
      selected.set(Math.floor(x(focus.frame) / 18), focus)
    return { list: [...selected.values()], dense: true, peaks }
  }, [w, h, u.origin, origin, ppf, points, chosenSet, focus, param])
  let modulation = ''
  if (modulated)
    for (let i = 0; i <= w; i += 2)
      modulation += (i ? 'L' : 'M') + i + ' ' + y(modulated.at(local(u.origin + i / ppf))).toFixed(2)
  const lfo = env?.lfo
  const updateLfo = (data: Partial<NonNullable<Lane['lfo']>>) =>
    u.trackEdit(t.id, 'Edit LFO', (d) => {
      const l = getLane(d)
      l.lfo = { shape: 'sine', depth: target.step, periodTicks: PPQ, ...l.lfo, ...data }
    })
  const trace = u.writer.trace(t.id, param, isClip ? selected.id : undefined)
  let path = '',
    live = ''
  for (let i = 0; i <= w; i += 2) {
    const global = u.origin + i / ppf
    const f = local(global),
      base = line.at(f)
    path += (i ? 'L' : 'M') + i + ' ' + y(base).toFixed(2)
    if (!trace || (isClip && (global < origin || global >= origin + selected.length))) continue
    const value = trace(f, base)
    if (value !== undefined) live += (live ? 'L' : 'M') + i + ' ' + y(value).toFixed(2)
  }
  function add(frame: number, value: number) {
    modify('Add automation point', (p) => insertPoint(p, { frame, value, curve: 0 }))
    setChosen([frame])
  }
  function remove() {
    u.trackEdit(t.id, 'Delete automation points', (d) => {
      const l = getLane(d)
      l.points = l.points.filter((p) => !chosenSet.has(p.frame))
    })
    setChosen([])
  }
  function setCurve(curve: number, preview = false) {
    modify(
      'Curve automation',
      (p) => {
        for (const v of p)
          if (chosenSet.has(v.frame)) {
            v.curve = curve
            delete v.phaseStart
            delete v.phaseEnd
          }
      },
      preview,
    )
  }
  function translate(ids: Set<number>, dx: number, dy: number, preview: boolean) {
    const result = movePoints(points, ids, dx, dy, target, isClip ? selected.length : 1e12)
    u.trackEdit(
      t.id,
      'Move automation points',
      (d) => {
        getLane(d).points = result.points
      },
      preview,
    )
    setChosen(result.chosen)
    return result.chosen
  }
  const dragPoint = (frame: number, value: number, ids: number[], e: React.PointerEvent) => {
    const keys = new Set(ids)
    drag(
      e,
      (m) => translate(keys, a(m.clientX, m.ctrlKey || m.metaKey) - frame, b(m.clientY) - value, true),
      u.commitPreview,
      () => {
        setChosen(ids)
        u.cancel()
      },
    )
  }
  function keyPoint(e: React.KeyboardEvent<HTMLButtonElement>, p: Point) {
    if (!['Delete', 'Backspace', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return
    e.stopPropagation()
    e.preventDefault()
    const keys = chosenSet.has(p.frame) ? chosenSet : new Set([p.frame])
    if (e.key === 'Delete' || e.key === 'Backspace') {
      u.trackEdit(t.id, 'Delete automation points', (d) => {
        const l = getLane(d)
        l.points = l.points.filter((q) => !keys.has(q.frame))
      })
      setChosen([])
      return
    }
    const index = points.filter((q) => q.frame < p.frame && keys.has(q.frame)).length
    const dx = (e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0) * (e.shiftKey ? 48 : 1)
    const dy =
      (e.key === 'ArrowUp' ? 1 : e.key === 'ArrowDown' ? -1 : 0) * target.step * (e.shiftKey ? 10 : 1)
    const next = translate(keys, dx, dy, false)
    requestAnimationFrame(() =>
      ref.current
        ?.querySelector<HTMLElement>('[data-time="' + next[index] + '"]')
        ?.focus({ preventScroll: true }),
    )
  }
  return (
    <div className="automation" style={color(t.color)}>
      <div className="piano-tools">
        <select
          aria-label="Automation track"
          value={t.id}
          onChange={(e) => {
            u.select(e.target.value)
            setChosen([])
          }}
        >
          {[...u.song.tracks, u.song.master].map((o) => (
            <option key={o.id} value={o.id}>
              {o.name}
            </option>
          ))}
        </select>
        <select
          aria-label="Automation parameter"
          value={param}
          onChange={(e) => {
            u.automationParam = e.target.value
            setChosen([])
            u.notify()
          }}
        >
          {info.map((o) => (
            <option key={o.param} value={o.param}>
              {o.name}
            </option>
          ))}
        </select>
        <Btn
          title="Read automation"
          active={!env?.disabled}
          onClick={() => {
            if (u.writer.armed) u.writer.disarm()
            u.trackEdit(t.id, 'Toggle automation', (d) => {
              getLane(d).disabled = !env?.disabled
            })
          }}
        >
          {env?.disabled ? 'Off' : 'Read'}
        </Btn>
        <Btn
          title="Tempo-synced LFO"
          active={!!lfo}
          onClick={() =>
            lfo
              ? u.trackEdit(t.id, 'Remove LFO', (d) => {
                  delete getLane(d).lfo
                })
              : updateLfo({ depth: Number(((target.max - target.min) / 16).toFixed(4)) })
          }
        >
          LFO
        </Btn>
        <Btn title="Mixer snapshots" onClick={() => u.open('snapshots')}>
          Snapshots
        </Btn>
        <Btn title="Add point at playhead" onClick={() => add(local(u.cursor()), valueAt(local(u.cursor())))}>
          <Plus />
          Point
        </Btn>
        <Btn
          title="Ramp across selection or loop"
          onClick={() => {
            const { start, end } = isClip ? { start: 0, end: selected.length } : (u.range ?? u.song.loop)
            u.trackEdit(t.id, 'Automation ramp', (d) => {
              if (isClip)
                getLane(d).points = [
                  { frame: start, value: target.min, curve: 0 },
                  { frame: end, value: target.value, curve: 0 },
                ]
              else setLine(d, param, start, end, target.min, target.value)
            })
            setChosen([start])
          }}
        >
          Ramp
        </Btn>
        <Btn title="Select all points" onClick={() => setChosen(points.map((v) => v.frame))}>
          All
        </Btn>
        <Btn title="Copy points" disabled={!focus} onClick={() => setCopy(picked)}>
          <Copy />
        </Btn>
        <Btn
          title="Paste points"
          disabled={!copy.length}
          onClick={() => {
            const start = local(u.cursor())
            modify('Paste automation', (p) => {
              for (const point of copy)
                insertPoint(p, {
                  ...point,
                  value: clamp(point.value, target.min, target.max),
                  frame: local(origin + point.frame - copy[0].frame + start),
                })
            })
          }}
        >
          <Clipboard />
        </Btn>
        <Btn
          title="Thin · remove redundant points"
          disabled={points.length < 3}
          onClick={() =>
            u.trackEdit(t.id, 'Thin automation', (d) => {
              getLane(d).points = thin(points, target.step / 2)
            })
          }
        >
          <Minus />
          Thin
        </Btn>
        <Btn title="Delete automation points" disabled={!focus} onClick={remove}>
          <Trash2 />
        </Btn>
        {handles.dense && (
          <label>
            Point{' '}
            <Num
              label="Select point by index"
              value={Math.max(1, points.indexOf(focus) + 1)}
              min={1}
              max={points.length}
              onSet={(n) => {
                const p = points[n - 1]
                setChosen([p.frame])
                u.seekVisible(origin + p.frame)
              }}
            />{' '}
            of {points.length.toLocaleString()}
          </label>
        )}
        <span className="spacer" />
        <small>
          {points.length} points{handles.dense ? ' · zoom for all handles' : ''}
        </small>
      </div>
      <WriteTools u={u} t={t} target={target} clip={isClip ? selected : undefined} />
      {lfo && (
        <div className="piano-tools">
          <select
            aria-label="LFO shape"
            value={lfo.shape}
            onChange={(e) => updateLfo({ shape: e.target.value as typeof lfo.shape })}
          >
            {['sine', 'triangle', 'square', 'saw'].map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
          <label>
            Depth{' '}
            <Num
              label="LFO depth"
              min={target.min - target.max}
              max={target.max - target.min}
              step={target.step}
              value={lfo.depth}
              onSet={(depth) => updateLfo({ depth })}
            />
            {target.unit}
          </label>
          <label>
            Period{' '}
            <select
              aria-label="LFO period"
              value={lfo.periodTicks}
              onChange={(e) => updateLfo({ periodTicks: +e.target.value })}
            >
              {[1 / 8, 1 / 4, 1 / 2, 1, 2, 4, 8, 16, 32].map((v) => (
                <option key={v} value={v * PPQ}>
                  {v} quarters
                </option>
              ))}
            </select>
          </label>
          <label>
            Phase{' '}
            <Num
              label="LFO phase"
              value={(lfo.phase ?? 0) * 360}
              min={0}
              max={360}
              onSet={(n) => updateLfo({ phase: n / 360 })}
            />
            °
          </label>
          <small>Dashed line shows the modulated value.</small>
        </div>
      )}
      <div className="automation-row">
        <div className="auto-scale" style={{ width: 'calc(100% - ' + u.width + 'px)' }}>
          {focus ? (
            <>
              <label>
                {isClip ? 'Clip frame' : 'Frame'}{' '}
                <Num
                  label="Point frame"
                  value={focus.frame}
                  min={0}
                  max={isClip ? selected.length : 1e12}
                  onSet={(frame) => {
                    modify('Set point frame', (p) => {
                      const i = p.findIndex((v) => v.frame === focus.frame)
                      p.splice(i, 1)
                      insertPoint(p, { ...focus, frame })
                    })
                    setChosen([frame])
                  }}
                />
              </label>
              <label>
                Value {target.unit}
                <Num
                  label="Point value"
                  min={target.min}
                  max={target.max}
                  value={focus.value}
                  step={target.step}
                  onSet={(n) =>
                    modify('Set point value', (p) => {
                      for (const v of p) if (chosenSet.has(v.frame)) v.value = n
                    })
                  }
                />
              </label>
              <label>
                Curve{' '}
                <Num
                  label="Point curve"
                  min={-1}
                  max={1}
                  step={0.01}
                  value={focus.curve}
                  onSet={(v) => setCurve(v)}
                />
              </label>
              <input
                type="range"
                aria-label="Curve tension"
                value={focus.curve}
                min={-1}
                max={1}
                step={0.01}
                onChange={(e) => setCurve(+e.target.value, true)}
                onBlur={u.commitPreview}
                onPointerUp={u.commitPreview}
                onKeyUp={u.commitPreview}
              />
              <small>Curve shapes the segment to the right.</small>
            </>
          ) : (
            <p>Click to add a point. Shift-click to select several, then drag. Ctrl bypasses snap.</p>
          )}
        </div>
        <div
          ref={ref}
          className="automation-graph"
          role="group"
          aria-label={target.name + ' envelope'}
          style={{ width: u.width }}
          onPointerDown={(e) => {
            if (e.button === 0) {
              e.preventDefault()
              add(a(e.clientX, e.ctrlKey || e.metaKey), b(e.clientY))
            }
          }}
        >
          <Grid origin={u.origin} pps={u.pps} map={u.map} meter={u.meter} w={w} h={h} />
          {isClip && (
            <div className="clip-envelope-zone" style={{ left: x(0), width: selected.length * ppf }} />
          )}
          <svg width={w} height={h} viewBox={'0 0 ' + w + ' ' + h} aria-hidden="true">
            <line
              stroke="#ffffff35"
              strokeDasharray="4 5"
              x1="0"
              x2={w}
              y1={y(target.value)}
              y2={y(target.value)}
            />
            <path
              d={path + 'L' + w + ' ' + h + 'L0 ' + h + 'Z'}
              fill={t.color}
              fillOpacity=".06"
              stroke="none"
            />
            <path d={path} fill="none" stroke={env?.disabled ? '#93969d' : t.color} strokeWidth="2" />
            {live && (
              <path className="writing-envelope" d={live} fill="none" stroke="#ff9697" strokeWidth="3" />
            )}
            {handles.peaks && <path d={handles.peaks} stroke={t.color} opacity=".7" strokeWidth="1.2" />}
            {modulation && (
              <path d={modulation} fill="none" stroke="#d0f48d" strokeDasharray="4 3" strokeWidth="1.5" />
            )}
          </svg>
          {handles.list.map((p) => (
            <button
              key={p.frame}
              data-time={p.frame}
              className={'auto-point' + (chosenSet.has(p.frame) ? ' picked' : '')}
              style={{ left: x(p.frame), top: y(p.value) }}
              title={p.frame + ' · ' + p.value + ' ' + target.unit}
              aria-label={'Point ' + p.frame + ' at ' + p.value + ' ' + target.unit}
              onPointerDown={(e) => {
                e.stopPropagation()
                const ids = e.shiftKey
                  ? chosen.includes(p.frame)
                    ? chosen.filter((f) => f !== p.frame)
                    : [p.frame, ...chosen]
                  : chosen.includes(p.frame)
                    ? chosen
                    : [p.frame]
                setChosen(ids)
                if (ids.includes(p.frame)) dragPoint(p.frame, p.value, ids, e)
              }}
              onClick={(e) => {
                if (!e.detail) setChosen([p.frame])
              }}
              onKeyDown={(e) => keyPoint(e, p)}
              onContextMenu={(e) => {
                e.preventDefault()
                modify('Delete point', (list) =>
                  list.splice(
                    list.findIndex((v) => v.frame === p.frame),
                    1,
                  ),
                )
              }}
            />
          ))}
          <div className="cursor-layer">
            <i className="playhead" data-playhead="" />
          </div>
        </div>
      </div>
    </div>
  )
}
