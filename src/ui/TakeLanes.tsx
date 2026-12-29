import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { Check, ChevronLeft, ChevronRight, Link2, Play, Scissors, X, ZoomIn, ZoomOut } from 'lucide-react'
import { clamp, clock, palette, update } from '../domain'
import { RATE, type AudioClip, type Range, type Song, type Track } from '../model'
import { gridFrame, gridLabel, timelineGrid, MEASURE_GRID, VISIBLE_GRID } from '../timeline-grid'
import { snapFrame } from '../snapping'
import { passes } from '../takes'
import {
  applyComp,
  compLayout,
  inStack,
  linkTakeSets,
  planComp,
  sets,
  stop,
  takeTracks,
  type CompAction,
  type CompEdit,
  type Seam,
} from '../comp'
import { Btn, Num, drag, useSize, type Props } from './common'
import { Waveform } from './waveform'
import './comp.css'

type TakeProps = Props & { t: Track; c: AudioClip }
type Detail =
  { kind: 'swipe'; pass: number; range: Range; fade: number } | Extract<CompAction, { kind: 'seam' }>
const tint = (n: number) => palette[(n - 1) % palette.length]
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e))
const caption = (a: CompAction) =>
  a.kind === 'choose'
    ? a.pass
      ? 'Choose take'
      : 'Choose edited comp'
    : a.kind === 'range'
      ? 'Comp selection'
      : a.kind === 'seam'
        ? 'Adjust comp seam'
        : 'Swipe take ' + a.pass

function Microphones({
  u,
  t,
  group,
  close,
  fail,
}: Props & { t: Track; group: string; close: () => void; fail: (e: unknown) => void }) {
  const tracks = takeTracks(u.song, group)
  const [links, setLinks] = useState(() => new Map(tracks.map((v) => [v.id, group])))
  const options = sets(u.song)
  const ref = passes(t, group)
  const routes = u.song.tracks.filter((a) => tracks.includes(a) || options.some((v) => v.track === a))
  function change(track: Track, key: string) {
    const next = new Map(links)
    if (key) next.set(track.id, key)
    else next.delete(track.id)
    setLinks(next)
  }
  function apply() {
    try {
      if (!u.writable() || u.editing || u.timingLocked || u.stretches.busy) return
      const song = update(u.song, (s) => linkTakeSets(s, t.id, group, links))
      if (song !== u.song)
        u.edit('Link microphone takes', (s) => {
          s.tracks = song.tracks
        })
      close()
    } catch (e) {
      fail(e)
    }
  }
  return (
    <section className="comp-routing" aria-label="Microphone links">
      <div className="comp-line">
        <strong>Link matching take numbers</strong>
        <span>{links.size} tracks · switch passes, swipe and adjust seams together</span>
        <span className="spacer" />
        <Btn title="Apply microphone links" className="primary" onClick={apply}>
          <Check />
          Apply
        </Btn>
        <Btn title="Cancel microphone links" onClick={close}>
          <X />
        </Btn>
      </div>
      <div className="comp-link-list">
        {routes.map((track) => {
          const key = links.get(track.id)
          const choices = options.filter((v) => v.track === track)
          const own = choices.find((v) => v.group === key)
          const missing = ref.filter((c) => !own?.list.some((v) => v.take!.index === c.take!.index))
          const issue = track.frozen
            ? 'Frozen'
            : track.locked
              ? 'Locked'
              : key && !own
                ? 'Inactive playlist'
                : key && missing.length
                  ? 'Missing take ' + missing.map((c) => c.take!.index).join(', ')
                  : ''
          return (
            <div key={track.id} className="comp-mic">
              <label>
                <input
                  type="checkbox"
                  aria-label={'Link ' + track.name}
                  checked={!!key}
                  disabled={track === t || !choices.length}
                  onChange={(e) => change(track, e.currentTarget.checked ? choices[0].group : '')}
                />
                {track.name}
              </label>
              {choices.length > 1 && track !== t ? (
                <select
                  aria-label={'Take set for ' + track.name}
                  value={key || ''}
                  onChange={(e) => change(track, e.target.value)}
                >
                  <option value="">Independent</option>
                  {choices.map((s) => (
                    <option key={s.group} value={s.group}>
                      {s.list[0].name} · {clock(s.list[0].start)}
                    </option>
                  ))}
                </select>
              ) : (
                <span>{choices[0]?.list.length ?? 0} passes</span>
              )}
              <small className={issue ? 'hot' : ''}>
                {issue || (track === t ? 'Editor' : key ? 'Linked' : 'Independent')}
              </small>
            </div>
          )
        })}
      </div>
    </section>
  )
}

export function TakeLanes({ u, c, t }: TakeProps) {
  const group = c.take!.group
  const [fade, setFade] = useState(240)
  const [linking, setLinking] = useState(false)
  const [detail, setDetail] = useState<Detail>()
  const [zoom, setZoom] = useState<Range>()
  const [error, setError] = useState('')
  const [dragText, setDragText] = useState('')
  const { ref, w } = useSize<HTMLDivElement>()
  const mounted = useRef(false)
  const gesture = useRef<{ abort: () => void } | undefined>(undefined)
  const audition = useRef<{ a: Song; b: Song; range: Range; detail: Detail } | undefined>(undefined)
  const list = useMemo(() => passes(t, group).sort((a, b) => a.take!.index - b.take!.index), [t, group])
  const pageSize = 16
  const [page, setPage] = useState(() =>
    Math.floor(
      Math.max(
        0,
        list.findIndex((v) => !v.muted),
      ) / pageSize,
    ),
  )
  const first = Math.min(page * pageSize, Math.max(0, Math.floor((list.length - 1) / pageSize) * pageSize))
  const comp = t.clips.find((v): v is AudioClip => inStack(v, group) && v.take!.index === 0)
  const linked = takeTracks(u.song, group)
  const shape = useMemo(() => {
    try {
      return compLayout(t, group, u.project.assets)
    } catch {
      return undefined
    }
  }, [u.project.assets, t, group])
  const bounds = list.reduce(
    (r, v) => ({ start: Math.min(r.start, v.start), end: Math.max(r.end, stop(v)) }),
    { start: c.start, end: stop(c) },
  )
  const view = zoom && zoom.start >= bounds.start && zoom.end <= bounds.end ? zoom : bounds
  const span = view.end - view.start
  const pps = (w * RATE) / span
  const grid = useMemo(
    () => (u.snapStep === VISIBLE_GRID ? timelineGrid(u.map, u.meter, view.start, pps) : u.grid),
    [u, u.map, u.meter, u.snapStep, view.start, pps],
  )
  const lines = useMemo(() => {
    const result: number[] = []
    if (u.snapStep !== VISIBLE_GRID || w < 3) return result
    for (let frame = view.start; frame < view.end && result.length < 256;) {
      const next = gridFrame(u.map, u.meter, grid, frame, undefined, 1)
      if (next <= frame || next >= view.end) break
      result.push(next)
      frame = next
    }
    return result
  }, [u.map, u.meter, u.snapStep, w, view.start, view.end, grid])
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      gesture.current?.abort()
      u.endAudition('comp')
    }
  }, [u])
  useEffect(
    () => () => {
      audition.current = undefined
      u.endAudition('comp')
    },
    [u, c.id, u.project.head, u.panel],
  )
  const pos = (frame: number) => ((frame - view.start) * 100) / span + '%'
  const region = (start: number, end: number) => ({
    left: pos(start),
    width: (Math.max(0, end - start) * 100) / span + '%',
  })
  const fail = (e: unknown) => {
    const msg = errorText(e)
    setError(msg)
    u.warn(msg)
  }
  function closePreview() {
    u.endAudition('comp')
    audition.current = undefined
  }
  function ready() {
    closePreview()
    if (!u.writable()) return false
    if (u.timingLocked || u.live.open || u.stretches.busy || u.job || u.editing || u.writer.active) {
      fail('Finish the current recording, preview or edit before comping.')
      return false
    }
    setError('')
    return true
  }
  function accept(edit: CompEdit) {
    if (edit.range) u.range = edit.range
    u.select(t.id, edit.focus)
    setDetail(undefined)
  }
  function execute(action: CompAction) {
    if (!ready()) return
    try {
      const edit = planComp(u.song, t.id, c.id, action, u.project.assets, u.sources)
      const head = u.project.head
      u.edit(caption(action), (s) => applyComp(s, edit))
      if (head !== u.project.head) accept(edit)
    } catch (e) {
      fail(e)
    }
  }
  async function hear(action: Detail, mode: 'a' | 'b') {
    try {
      if (audition.current?.detail !== action || audition.current.a !== u.song) {
        if (!ready()) return
        const edit = planComp(u.song, t.id, c.id, action, u.project.assets, u.sources)
        const interval = action.kind === 'swipe' ? action.range : { start: action.frame, end: action.frame }
        const range = { start: Math.max(0, interval.start - RATE / 4), end: interval.end + RATE / 4 }
        audition.current = { a: u.song, b: update(u.song, (s) => applyComp(s, edit)), range, detail: action }
      }
      const { a, b, range } = audition.current
      await u.auditionPair(a, b, mode, 0, range, 'comp')
    } catch (e) {
      fail(e)
    }
  }
  function inspect(value?: Detail) {
    closePreview()
    setError('')
    setDetail(value)
    setLinking(false)
  }
  function phrase(pass: number) {
    const v = list.find((v) => v.take!.index === pass)
    if (!v) return
    let start = Math.max(v.start, u.range?.start ?? view.start),
      end = Math.min(stop(v), u.range?.end ?? view.end)
    if (start >= end) {
      start = v.start
      end = stop(v)
    }
    inspect({ kind: 'swipe', range: { start, end }, pass, fade })
  }
  function seamEdit(s: Seam): Extract<Detail, { kind: 'seam' }> {
    return { kind: 'seam', index: s.index, frame: s.frame, fade: s.fade }
  }
  function begin(e: ReactPointerEvent, source: AudioClip | Seam) {
    if (e.button !== 0 || !ref.current || !ready() || gesture.current) return
    const base = u.song,
      head = u.project.head
    const rect = ref.current.getBoundingClientRect(),
      x = e.clientX
    if (rect.width < 2) return
    const pass = 'kind' in source ? source : undefined
    const edge = 'frame' in source ? source : undefined
    const min = pass ? pass.start : edge!.min,
      max = pass ? stop(pass) : edge!.max
    const point = (p: { clientX: number; shiftKey: boolean }) => {
      const f = view.start + ((p.clientX - rect.left) * span) / rect.width
      const limit = (span * 2) / rect.width
      if (f <= min + limit) return min
      if (f >= max - limit) return max
      if (p.shiftKey) return clamp(Math.round(f), min, max)
      const at = u.relativeSnap ? min : undefined
      return clamp(
        u.snapStep === VISIBLE_GRID || u.snapStep === MEASURE_GRID
          ? gridFrame(u.map, u.meter, grid, f, at)
          : snapFrame(base, u.map, f, u.snapStep, at),
        min,
        max,
      )
    }
    const anchor = point(e)
    let frame = anchor,
      raf = 0,
      active = true,
      moved = false
    let plan: CompEdit | undefined,
      invalid = '',
      latest: PointerEvent | undefined
    function abort() {
      if (!active) return
      active = false
      gesture.current = undefined
      cancelAnimationFrame(raf)
      if (plan && u.project.head === head && u.hasDraft) u.cancel()
      if (mounted.current) setDragText('')
    }
    gesture.current = { abort }
    function preview() {
      raf = 0
      if (!active || !latest || u.project.head !== head || !mounted.current || (plan && !u.hasDraft))
        return abort()
      const at = point(latest)
      if (!moved && Math.abs(latest.clientX - x) < 2) return
      moved = true
      if (frame === at && plan) return
      frame = at
      if ((pass && frame === anchor) || (edge && frame === edge.frame)) {
        if (plan) u.cancel()
        plan = undefined
        invalid = ''
        setDragText('')
        return
      }
      const action: CompAction = pass
        ? {
            kind: 'swipe',
            pass: pass.take!.index,
            fade,
            range: { start: Math.min(anchor, frame), end: Math.max(anchor, frame) },
          }
        : { ...seamEdit(edge!), frame }
      try {
        const edit = planComp(base, t.id, c.id, action, u.project.assets, u.sources)
        u.preview(caption(action), (s) => applyComp(s, edit))
        if (!u.hasDraft) return abort()
        plan = edit
        invalid = ''
        setError('')
        setDragText(
          (edit.range
            ? 'Take ' + pass!.take!.index + ' · ' + edit.range.start + ' – ' + edit.range.end
            : 'Seam · ' + frame) +
            ' fr · ' +
            linked.length +
            ' tracks',
        )
      } catch (err) {
        if (plan) u.cancel()
        plan = undefined
        invalid = errorText(err)
        setError(invalid)
      }
    }
    drag(
      e,
      (p) => {
        latest = p
        if (!raf) raf = requestAnimationFrame(preview)
      },
      (p) => {
        cancelAnimationFrame(raf)
        latest = p
        preview()
        if (!active) return
        active = false
        gesture.current = undefined
        setDragText('')
        if (plan && u.hasDraft) {
          u.commitPreview()
          if (u.project.head !== head) accept(plan)
        } else if (invalid) fail(invalid)
        else if (!moved && edge) inspect(seamEdit(edge))
        else if (!moved && pass) u.seekVisible(anchor)
      },
      abort,
      ref.current,
    )
  }
  function changeView(factor: number, move = 0) {
    const full = bounds.end - bounds.start
    const width = clamp(Math.round(span * factor), Math.min(full, Math.max(1, Math.floor(w / 8))), full)
    const focus = u.cursor() >= view.start && u.cursor() < view.end ? u.cursor() : (view.start + view.end) / 2
    const start = clamp(
      Math.round(view.start + (focus - view.start) * (1 - width / span) + move * span),
      bounds.start,
      bounds.end - width,
    )
    setZoom(width === full ? undefined : { start, end: start + width })
  }
  const inspectSeam = detail?.kind === 'seam' ? shape?.seams[detail.index] : undefined
  const pairing = u.pairOwner === 'comp'
  const linkText = linked.length > 1 ? linked.length + ' mics' : 'Link mics'
  const snapText =
    u.snapStep === VISIBLE_GRID
      ? 'Grid ' + gridLabel(grid, u.map, u.meter, view.start)
      : u.snapStep
        ? 'Snap'
        : 'Free'
  return (
    <section className="takes comp-editor" aria-label="Take lanes">
      <div className="comp-top">
        <div className="comp-line comp-toolbar">
          <Btn
            title="Link microphones"
            aria-label={'Link microphones · ' + linkText}
            active={linking || linked.length > 1}
            onClick={() => {
              closePreview()
              setDetail(undefined)
              setLinking(!linking)
              setError('')
            }}
          >
            <Link2 />
            {linkText}
          </Btn>
          <label>
            Fade <Num label="Comp fade frames" value={fade} min={0} max={48000} onSet={setFade} /> fr
          </label>
          <Btn
            title="Edit exact comp range"
            disabled={!list.length}
            active={detail?.kind === 'swipe'}
            onClick={() => phrase(list[first].take!.index)}
          >
            <Scissors />
            Comp range
          </Btn>
          {list.length > pageSize ? (
            <span className="comp-pager">
              <Btn title="Earlier takes" disabled={!first} onClick={() => setPage(first / pageSize - 1)}>
                <ChevronLeft />
              </Btn>
              {first + 1}–{Math.min(first + pageSize, list.length)} of {list.length}
              <Btn
                title="Later takes"
                disabled={first + pageSize >= list.length}
                onClick={() => setPage(first / pageSize + 1)}
              >
                <ChevronRight />
              </Btn>
            </span>
          ) : (
            <span className="comp-help" role="status">
              {dragText || 'Swipe a waveform · Drag a seam · Shift for free timing'}
            </span>
          )}
          <span className="spacer" />
          <Btn
            title="Toggle comp snap"
            aria-label={'Toggle comp snap · ' + snapText}
            active={u.snapStep !== 0}
            onClick={u.toggleSnap}
          >
            {snapText}
          </Btn>
          {zoom && (
            <>
              <Btn
                title="Scroll takes left"
                disabled={view.start === bounds.start}
                onClick={() => changeView(1, -0.66)}
              >
                <ChevronLeft />
              </Btn>
              <Btn
                title="Scroll takes right"
                disabled={view.end === bounds.end}
                onClick={() => changeView(1, 0.66)}
              >
                <ChevronRight />
              </Btn>
              <Btn title="Fit all takes" onClick={() => setZoom(undefined)}>
                Fit
              </Btn>
            </>
          )}
          <Btn title="Zoom takes out" disabled={!zoom} onClick={() => changeView(2)}>
            <ZoomOut />
          </Btn>
          <Btn title="Zoom takes in" onClick={() => changeView(0.5)}>
            <ZoomIn />
          </Btn>
        </div>
        {error && (
          <div role="alert" className="comp-error">
            {error}
          </div>
        )}
        {detail && (
          <div className="comp-line comp-exact">
            {detail.kind === 'swipe' ? (
              <>
                <select
                  aria-label="Comp source take"
                  value={detail.pass}
                  onChange={(e) => inspect({ ...detail, pass: +e.target.value })}
                >
                  {list.map((v) => (
                    <option key={v.id} value={v.take!.index}>
                      Take {v.take!.index}
                    </option>
                  ))}
                </select>
                <label>
                  From{' '}
                  <Num
                    label="Comp range start"
                    min={0}
                    value={detail.range.start}
                    onSet={(start) => inspect({ ...detail, range: { ...detail.range, start } })}
                  />
                </label>
                <label>
                  To{' '}
                  <Num
                    label="Comp range end"
                    min={1}
                    value={detail.range.end}
                    onSet={(end) => inspect({ ...detail, range: { ...detail.range, end } })}
                  />
                </label>
              </>
            ) : (
              <>
                <span>Seam {detail.index + 1}</span>
                <label>
                  Frame{' '}
                  <Num
                    label="Comp seam frame"
                    min={inspectSeam?.min ?? 0}
                    max={inspectSeam?.max}
                    value={detail.frame}
                    onSet={(frame) => inspect({ ...detail, frame })}
                  />
                </label>
              </>
            )}
            <label>
              Fade{' '}
              <Num
                label="Selected crossfade frames"
                min={0}
                max={48000}
                value={detail.fade}
                onSet={(fade) => inspect({ ...detail, fade })}
              />
            </label>
            <span className="spacer" />
            <Btn
              title="Hear current comp"
              aria-label="Hear current comp · Before"
              active={pairing && u.auditionMode === 'a'}
              onClick={() => void hear(detail, 'a')}
            >
              Before
            </Btn>
            <Btn
              title="Preview linked comp"
              active={pairing && u.auditionMode === 'b'}
              onClick={() => void hear(detail, 'b')}
            >
              <Play />
              Preview
            </Btn>
            <Btn title="Apply comp edit" className="primary" onClick={() => execute(detail)}>
              <Check />
              Apply
            </Btn>
            <Btn title="Cancel comp edit" onClick={() => inspect()}>
              <X />
            </Btn>
          </div>
        )}
        <div className="comp-row comp-ribbon">
          {comp ? (
            <Btn
              title="Choose edited comp"
              active={!comp.muted}
              onClick={() => execute({ kind: 'choose', pass: 0 })}
            >
              Edited comp
            </Btn>
          ) : (
            <strong>Playing</strong>
          )}
          <div ref={ref} className="comp-map" aria-label="Active take sequence">
            {shape?.layers.map((v, i) => (
              <span
                className="comp-block"
                key={i}
                style={{ ...region(v.start, v.end), background: tint(v.pass) }}
                title={'Take ' + v.pass + ' · ' + v.start + ' – ' + v.end}
              >
                T{v.pass}
              </span>
            ))}
            {!shape && <small>Layered edit · use Comp range</small>}
            {shape?.seams.map((seam) => (
              <button
                type="button"
                key={seam.index}
                className="comp-seam"
                aria-label={'Adjust seam ' + (seam.index + 1)}
                title={
                  'Take ' +
                  seam.from +
                  ' → ' +
                  seam.to +
                  ' · ' +
                  seam.frame +
                  ' fr · ' +
                  seam.fade +
                  ' fr fade'
                }
                style={{ left: pos(seam.frame) }}
                onPointerDown={(e) => begin(e, seam)}
                onClick={(e) => {
                  if (!e.detail) inspect(seamEdit(seam))
                }}
                onKeyDown={(e) => {
                  const delta = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0
                  if (!delta) return
                  e.preventDefault()
                  e.stopPropagation()
                  const frame = clamp(seam.frame + delta * (e.shiftKey ? 10 : 1), seam.min, seam.max)
                  if (frame !== seam.frame)
                    execute({ kind: 'seam', index: seam.index, fade: seam.fade, frame })
                }}
              />
            ))}
          </div>
          <span className="comp-time">
            {clock(view.start)} – {clock(view.end)}
          </span>
        </div>
      </div>
      {linking ? (
        <Microphones u={u} t={t} group={group} close={() => setLinking(false)} fail={fail} />
      ) : (
        list.slice(first, first + pageSize).map((v) => {
          const pass = v.take!.index
          const start = Math.max(view.start, v.start),
            end = Math.min(view.end, stop(v))
          const selection = detail?.kind === 'swipe' && detail.pass === pass ? detail.range : u.range
          return (
            <div className="take-row comp-row" key={v.id}>
              <Btn
                title={'Choose take ' + pass}
                active={!v.muted}
                onClick={() => execute({ kind: 'choose', pass })}
              >
                <i style={{ background: tint(pass) }} />
                Take {pass}
              </Btn>
              <button
                type="button"
                className="comp-wave"
                aria-label={'Swipe take ' + pass}
                title={'Swipe a phrase from take ' + pass + ' · Click to seek · Enter for exact frames'}
                onPointerDown={(e) => begin(e, v)}
                onClick={(e) => {
                  if (!e.detail) phrase(pass)
                }}
              >
                {end > start && (
                  <span className="comp-material" style={region(start, end)}>
                    <Waveform
                      c={v}
                      pcm={u.sources[v.assetId]}
                      map={u.map}
                      offset={start - v.start}
                      pps={pps}
                      w={Math.max(1, Math.round((w * (end - start)) / span))}
                      h={38}
                      tint={tint(pass)}
                    />
                  </span>
                )}
                {lines.map((at) => (
                  <i key={at} className="comp-grid" style={{ left: pos(at) }} />
                ))}
                {shape?.layers.map(
                  (v, i) =>
                    v.pass === pass && (
                      <i
                        key={i}
                        className="comp-used"
                        style={{ ...region(v.start, v.end), color: tint(pass) }}
                      />
                    ),
                )}
                {selection && <i className="comp-range" style={region(selection.start, selection.end)} />}
                <i className="clip-cursor" data-clip-cursor={view.start} data-length={span} />
              </button>
              <select
                aria-label={'Rate take ' + pass}
                value={v.take!.rating}
                onChange={(e) => {
                  const rating = +e.target.value
                  if (!ready()) return
                  u.trackEdit(t.id, 'Rate take', (d) => {
                    const clip = d.clips.find((o) => o.id === v.id)
                    if (clip?.kind === 'audio' && clip.take) clip.take.rating = rating
                  })
                }}
              >
                {[0, 1, 2, 3, 4, 5].map((n) => (
                  <option key={n} value={n}>
                    {n ? '★'.repeat(n) : 'Rate'}
                  </option>
                ))}
              </select>
              <Btn
                title={'Comp from take ' + pass}
                disabled={!u.range}
                onClick={() => u.range && execute({ kind: 'range', pass, range: u.range, fade })}
              >
                <Scissors />
                Comp
              </Btn>
            </div>
          )
        })
      )}
    </section>
  )
}
