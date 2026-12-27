import { useMemo, useState, type PointerEvent } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import { Grid } from './grid'
import { clamp, clock, musicalTick, retime } from '../domain'
import { regions } from '../folders'
import { moveTempo, tempoNodeBounds, tickForHandle, visibleTempo } from '../tempo-edit'
import { minorKeys, setTempo, signatures } from '../timing'
import { RATE, type Tempo } from '../model'
import { Btn, drag, Num, type Props } from './common'
import './tempo.css'

type Scale = { min: number; max: number }
function fitScale(nodes: Tempo[]): Scale {
  let min = 92,
    max = 148
  for (const n of nodes) {
    min = Math.min(min, n.bpm, n.endBpm ?? Infinity)
    max = Math.max(max, n.bpm, n.endBpm ?? 0)
  }
  const padding = (max - min) * 0.25
  return {
    min: Math.max(1, Math.floor((min - padding) / 10) * 10),
    max: Math.min(1000, Math.ceil((max + padding) / 10) * 10),
  }
}
const label = (v: number) => Number(v.toFixed(3))
export function TempoLane({
  u,
  head,
  width,
  height,
}: Props & { head: number; width: number; height: number }) {
  const song = u.song,
    map = u.map,
    nodes = song.tempo
  const [choice, choose] = useState(() => visibleTempo(nodes, map, u.cursor()))
  const [scaleLock, lock] = useState<Scale>()
  const index = clamp(choice, 0, nodes.length - 1),
    current = nodes[index],
    bounds = tempoNodeBounds(nodes, index)
  const [showSections, setShowSections] = useState(false)
  const scale = scaleLock ?? fitScale(nodes),
    span = scale.max - scale.min
  const ppf = u.pps / RATE
  const x = (tick: number) => (map.exactFrame(tick) - u.origin) * ppf
  const y = (bpm: number) => 13 + ((scale.max - bpm) / span) * (height - 26)
  const blocked = u.timingLocked || !!u.audition || u.files.readOnly
  const markerRows = useMemo(() => regions(song), [song.markers])
  const visible = (pixel: number) => pixel >= -12 && pixel < width + 12
  let path = ''
  for (let i = 0; i <= width; i += 2) {
    const f = u.origin + i / ppf
    path += (i ? 'L' : 'M') + i + ' ' + y(map.bpmAt(map.frameToTick(f))).toFixed(2)
  }
  function change(i: number, tick: number, bpm: number, preview = false) {
    if (blocked) return
    const op = preview ? u.preview : u.edit
    op('Move tempo change', (s) => moveTempo(s, i, tick, bpm))
  }
  function startDrag(e: PointerEvent<HTMLButtonElement>, event: Tempo, i: number) {
    if (e.button !== 0) return
    choose(i)
    if (blocked) return
    lock(scale)
    drag(
      e,
      (m) => {
        const dy = m.clientY - e.clientY,
          dx = m.clientX - e.clientX
        const fine = m.ctrlKey || m.metaKey
        const bpm = clamp(
          Math.round((event.bpm - ((dy * span) / (height - 26)) * (fine ? 0.1 : 1)) * 100) / 100,
          1,
          1000,
        )
        let tick = event.tick
        if (i && Math.abs(dx) > 1 && !m.shiftKey) {
          const f = map.exactFrame(event.tick) + dx / ppf
          const desired = u.snapStep < 0 && !fine ? u.snapped(f, false, map.tickToFrame(event.tick)) : f
          tick = tickForHandle(nodes, i, desired, bpm, map)
          if (u.snapStep > 0 && !fine) {
            const anchor = u.relativeSnap ? event.tick : 0
            tick = anchor + Math.round((tick - anchor) / u.snapStep) * u.snapStep
          } else tick = Math.round(tick * 1000) / 1000
        }
        change(i, tick, bpm, true)
      },
      () => {
        lock(undefined)
        u.commitPreview()
      },
      () => {
        lock(undefined)
        u.cancel()
      },
    )
  }
  function add(frame: number, bpm?: number) {
    if (blocked) return
    const tick = musicalTick(map, frame)
    const hit = nodes.findIndex((n) => map.tickToFrame(n.tick) === frame)
    if (hit >= 0) {
      choose(hit)
      if (bpm !== undefined) change(hit, nodes[hit].tick, bpm)
      return
    }
    const i = visibleTempo(nodes, map, frame)
    const initial = nodes[i],
      value = bpm ?? map.bpmAt(tick)
    u.edit('Add tempo change', (s) => {
      const settings: Tempo = { tick, bpm: value }
      if (initial.ramp && i + 1 < nodes.length) {
        settings.ramp = true
        if (initial.endBpm !== undefined) settings.endBpm = initial.endBpm
        delete s.tempo[i].endBpm
      }
      setTempo(s, settings)
    })
    choose(i + 1)
  }
  function remove(i: number) {
    if (!i || blocked) return
    u.edit('Remove tempo change', (s) => {
      s.tempo.splice(i, 1)
      retime(s)
    })
    choose(i - 1)
  }
  return (
    <section
      className="tempo-view"
      aria-label="Tempo and regions"
      style={{ height, gridTemplateColumns: head + 'px minmax(0,1fr)' }}
    >
      <div className="tempo-head">
        <div className="between">
          <Btn title="Edit tempo" active={!showSections} onClick={() => setShowSections(false)}>
            Tempo
          </Btn>
          <Btn title="View regions" active={showSections} onClick={() => setShowSections(true)}>
            Regions
          </Btn>
        </div>
        {showSections ? (
          <Btn title="Arrange a region" onClick={() => u.open('section')}>
            Arrange…
          </Btn>
        ) : (
          <>
            <label>
              BPM{' '}
              <Num
                label="Selected tempo BPM"
                min={1}
                max={1000}
                step={0.01}
                value={current.bpm}
                onSet={(n) => change(index, current.tick, n)}
              />
            </label>
            <label>
              Tick{' '}
              <Num
                label="Selected tempo tick"
                value={current.tick}
                min={bounds.min}
                max={bounds.max}
                step={0.001}
                onSet={(n) => change(index, n, current.bpm)}
              />
            </label>
            <div className="between">
              <Btn title="Add tempo at playhead" disabled={blocked} onClick={() => add(u.cursor())}>
                <Plus />
              </Btn>
              <Btn
                title="Ramp tempo to next point"
                disabled={blocked || index === nodes.length - 1}
                active={!!current.ramp}
                onClick={() =>
                  u.edit('Ramp tempo', (s) => {
                    const v = s.tempo[index]
                    v.ramp = !v.ramp
                    delete v.endBpm
                    retime(s)
                  })
                }
              >
                Ramp
              </Btn>
              <Btn title="Delete tempo point" disabled={!index || blocked} onClick={() => remove(index)}>
                <Trash2 />
              </Btn>
            </div>
          </>
        )}
      </div>
      {showSections ? (
        <div className="region-bands">
          {!markerRows.length && <p>Mark a time range, then choose Arrange to save it.</p>}
          {markerRows.map(({ marker: m, depth }) => {
            const start = (m.frame - u.origin) * ppf,
              end = (m.end - u.origin) * ppf
            if (end < 0 || start >= width) return null
            return (
              <button
                key={m.id}
                title={m.name + ' · ' + clock(m.frame) + ' – ' + clock(m.end)}
                aria-label={'Select region ' + m.name}
                className="region-bar"
                style={{
                  left: Math.max(start, 0),
                  width: Math.max(2, Math.min(end, width) - Math.max(start, 0)),
                  top: 4 + depth * 30,
                  borderColor: m.color,
                }}
                onClick={() => {
                  u.range = { start: m.frame, end: m.end }
                  const scope = m.trackIds
                  u.selected = song.tracks
                    .filter((t) => !scope || scope.includes(t.id))
                    .flatMap((t) =>
                      t.clips.filter((c) => c.start < m.end && c.start + c.length > m.frame).map((c) => c.id),
                    )
                  u.trackId =
                    song.tracks.find((t) => t.clips.some((c) => c.id === u.selected[0]))?.id ?? u.trackId
                  u.seekVisible(m.frame)
                  u.notify()
                }}
                onDoubleClick={() => u.open('section')}
              >
                {m.name}
                {m.trackIds ? ' · ' + m.trackIds.length : ''}
              </button>
            )
          })}
        </div>
      ) : (
        <div
          className="tempo-plot"
          title="Double-click to add a tempo change. Shift keeps the tick, Ctrl gives fine control."
          onDoubleClick={(e) => {
            if ((e.target as Element).closest('button')) return
            const r = e.currentTarget.getBoundingClientRect()
            const f = u.snapped(u.origin + (e.clientX - r.left) / ppf, e.ctrlKey || e.metaKey)
            add(f, clamp(Math.round(scale.max - ((e.clientY - r.top - 13) * span) / (height - 26)), 1, 1000))
          }}
        >
          <Grid w={width} h={height} pps={u.pps} origin={u.origin} map={map} meter={u.meter} />
          <svg
            width={width}
            height={height}
            role="img"
            aria-label={
              nodes.length +
              ' tempo points. Selected point at ' +
              label(current.tick) +
              ' ticks, ' +
              label(current.bpm) +
              ' BPM.'
            }
          >
            <path d={path + 'L' + width + ' ' + height + 'H0Z'} fill="#dcae6417" />
            <path d={path} fill="none" stroke="#eec080" strokeWidth="1.6" />
          </svg>
          {nodes.map((v, i) => {
            const pos = x(v.tick)
            if (!visible(pos)) return null
            return (
              <button
                type="button"
                className="tempo-node"
                key={i}
                aria-label={'Tempo point ' + (i + 1) + ' · ' + label(v.bpm) + ' BPM'}
                aria-pressed={i === index}
                style={{ left: clamp(pos, 10, width - 10), top: y(v.bpm) }}
                title={label(v.tick) + ' ticks · ' + label(v.bpm) + ' BPM'}
                onClick={() => choose(i)}
                onPointerDown={(e) => startDrag(e, v, i)}
                onKeyDown={(e) => {
                  if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Delete'].includes(e.key)) return
                  e.preventDefault()
                  e.stopPropagation()
                  choose(i)
                  if (e.key === 'Delete') {
                    remove(i)
                    return
                  }
                  const dt =
                    (e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0) * (e.shiftKey ? 240 : 1)
                  const db =
                    (e.key === 'ArrowDown' ? -1 : e.key === 'ArrowUp' ? 1 : 0) * (e.shiftKey ? 0.1 : 1)
                  change(i, v.tick + dt, v.bpm + db)
                }}
              >
                <span
                  className={y(v.bpm) < 31 ? 'below' : ''}
                  hidden={i !== index && ((i > 0 && pos - x(nodes[i - 1].tick) < 64) || width - pos < 64)}
                >
                  {label(v.bpm)}
                </span>
              </button>
            )
          })}
          {song.meters.map(
            (m) =>
              visible(x(m.tick)) && (
                <span className="map-signature" key={'m' + m.tick} style={{ left: x(m.tick) + 6 }}>
                  {m.beats}/{m.unit}
                </span>
              ),
          )}
          {song.keys?.map(
            (m) =>
              visible(x(m.tick)) && (
                <span className="map-signature key" key={'k' + m.tick} style={{ left: x(m.tick) + 6 }}>
                  {(m.minor ? minorKeys : signatures)[m.fifths + 7]}
                  {m.minor ? 'm' : ''}
                </span>
              ),
          )}
        </div>
      )}
    </section>
  )
}
