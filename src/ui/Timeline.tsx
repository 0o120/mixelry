import { replaceClip } from '../clip-replace'
import { VISIBLE_GRID, gridLabel } from '../timeline-grid'
import { beginClipDrag, focusVisibleClip } from './clip-pointer'
import { edgeDrag } from './edgeDrag'

import { TrackOrder } from './TrackOrder'
import { wheelPixels } from './wheel'
import { inputLabel, type ChannelChoice } from '../inputs'
import { DenseClips } from './DenseClips'
import { InlineGain } from './InlineGain'
import { TempoLane } from './TempoLane'
import { arrangeRows, visibleClip } from '../folders'
import { FolderRow } from './FolderRow'
import { additionalSteps } from '../snapping'
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from 'react'
import {
  MoveHorizontal,
  AlignStartVertical,
  AudioLines,
  ChevronDown,
  Guitar,
  FilePlus2,
  FolderOpen,
  History,
  Music4,
  Disc3,
  Circle,
  Drum,
  Ellipsis,
  Headphones,
  Volume2,
  ChartSpline,
  AudioWaveform,
  LockKeyhole,
  Magnet,
  Maximize2,
  Mic,
  Minus,
  Music2,
  Piano,
  Plus,
  Repeat1,
  Scissors,
  SlidersHorizontal,
  SquareDashed,
  Upload,
  Waypoints,
} from 'lucide-react'
import { bbt, clamp, clock, extent, sliceClip, snaps } from '../domain'
import { RATE, type Clip, type Track } from '../model'
import { remember, type Studio } from '../studio'
import { Btn, color, drag, menuKey, Meter, Slider, TextBox, type Props, useSize } from './common'
import { Waveform } from './waveform'
import { Grid } from './grid'
import { Recording } from './Recording'

const TrackHeader = memo(function TrackHeader({
  u,
  t,
  index,
  isArmed: armed,
  monitor,
  inputCount,
  choice,
  canArm,
  writingLevel,
}: {
  writingLevel?: number
  t: Track
  index: number
  selected: boolean
  isArmed: boolean
  monitor: boolean
  choice: ChannelChoice
  inputCount: number
  canArm: boolean
} & Props) {
  const route = armed
    ? (u.capture.busId ? 'Bus ' : '') + (inputCount ? inputLabel(choice, inputCount) : '…')
    : ''
  const monitoring = monitor && (choice === undefined || (typeof choice === 'number' && choice <= 1))
  const custom = new Map([
    ['Mic', Mic],
    ['Guitar', Guitar],
    ['Bass', Disc3],
    ['Keys', Piano],
    ['Strings', Music4],
    ['Drums', Drum],
    ['Audio', AudioLines],
  ])
  const Icon =
    custom.get(t.icon ?? '') ??
    (t.kind === 'audio'
      ? AudioLines
      : t.kind === 'instrument'
        ? t.instrument?.type === 'drums'
          ? Drum
          : Piano
        : SlidersHorizontal)
  const name = t.name
  return (
    <div
      className={'track-head' + (u.trackId === t.id ? ' selected' : '')}
      onClick={(e) => {
        if (!(e.target as Element).closest('button,input')) u.select(t.id)
      }}
      onDoubleClick={(e) => {
        if (!(e.target as Element).closest('button,input,select,textarea,[role=slider]'))
          u.selectTrackClips(t.id)
      }}
      onContextMenu={(e) => {
        e.preventDefault()
        u.select(t.id)
        u.contextMenu = { kind: 'track', x: e.clientX, y: e.clientY }
        u.notify()
      }}
    >
      <div className="track-info">
        <TrackOrder u={u} t={t} index={index} />
        <Icon className="track-icon" />
        <TextBox
          label={'Track name ' + (index + 1)}
          value={name}
          onSet={(v) =>
            u.trackEdit(t.id, 'Rename track', (d) => {
              d.name = v.trim() || name
            })
          }
        />
        {armed && (
          <span className="armed-path" title={'Armed input ' + route}>
            {route}
          </span>
        )}
        {t.frozen ? <span title="Frozen">❄</span> : t.locked && <LockKeyhole size={13} />}
        <Btn
          title={'Track options · ' + name}
          aria-haspopup="menu"
          aria-keyshortcuts="Shift+F10"
          onKeyDown={(e) => menuKey(e, u, 'track', () => u.select(t.id))}
          onClick={(e) => {
            u.select(t.id)
            u.contextMenu = { kind: 'track', x: e.clientX || 100, y: e.clientY || 130 }
            u.notify()
          }}
        >
          <Ellipsis />
        </Btn>
      </div>
      <div className="channel-row">
        {t.kind === 'audio' && (
          <Btn
            className="arm"
            title={(armed ? 'Disarm ' : 'Arm ') + name}
            active={armed}
            disabled={!canArm}
            onClick={() => void u.capture.toggle(t.id)}
          >
            <Circle fill="currentColor" size={10} />
          </Btn>
        )}
        <Btn
          title={'Mute ' + name}
          className="mute"
          active={t.muted}
          aria-description="Ctrl-click to unmute every track"
          onClick={(e) => u.channelToggle(t.id, 'muted', e.ctrlKey || e.metaKey)}
        >
          M
        </Btn>
        <Btn
          title={'Solo ' + name}
          className="solo"
          active={t.solo}
          aria-description="Ctrl-click to clear all solos"
          onClick={(e) => u.channelToggle(t.id, 'solo', e.ctrlKey || e.metaKey)}
        >
          S
        </Btn>
        {armed && (
          <Btn
            title={'Input and monitoring · ' + name}
            active={monitoring}
            aria-description={
              monitoring ? 'Software monitoring on for input ' + route : 'Assigned to input ' + route
            }
            onClick={() => u.open('input')}
          >
            {monitoring ? <Volume2 /> : <Headphones />}
          </Btn>
        )}
        <span className="spacer" />
        <Btn
          className="effects-button"
          title={'Effects · ' + name}
          active={t.effects.some((f) => f.enabled)}
          onClick={() => {
            u.inspector = true
            u.select(t.id)
          }}
        >
          <span>Effects</span>
        </Btn>
        <Btn
          title={'Automation · ' + name}
          active={t.automation.some((l) => !l.disabled && l.points.length)}
          onClick={() => {
            u.dock = 'automation'
            u.select(t.id)
          }}
        >
          <Waypoints />
        </Btn>
      </div>
      <div className="channel-fader">
        <Slider
          u={u}
          label={'Volume ' + name}
          write={{ trackId: t.id, param: 'gainDb' }}
          min={-60}
          max={12}
          value={t.gainDb}
          change={(n, p) => u.gain(t.id, n, p)}
          compact
        />
        <button
          title={'Open channel · ' + name}
          onClick={() => {
            u.inspector = true
            u.select(t.id)
          }}
        >
          {(writingLevel ?? t.gainDb).toFixed(1)} dB
        </button>
        <Meter
          key={armed ? route : t.id}
          id={armed ? 'input' : t.id}
          inputTrack={armed ? t.id : undefined}
          label={name}
        />
      </div>
      <div
        className="track-resize"
        onPointerDown={(e) => {
          const original = t.height ?? u.rowHeight
          drag(
            e,
            (m) =>
              u.trackEdit(
                t.id,
                'Resize track',
                (d) => {
                  d.height = clamp(original + m.clientY - e.clientY, 70, 360)
                },
                true,
              ),
            u.commitPreview,
            u.cancel,
          )
        }}
      />
    </div>
  )
})

function stepClip(u: Studio, c: Clip, dir: number) {
  const items = arrangeRows(u.arrangement, u.rowHeight).items
  const entries = items.flatMap(({ t }) =>
    t.clips.filter((o) => !(o.kind === 'audio' && o.take && o.muted)).map((o) => ({ clip: o, track: t.id })),
  )
  entries.sort((a, b) => a.clip.start - b.clip.start)
  const at = entries.findIndex((o) => o.clip.id === c.id)
  if (at < 0) return false
  const next = entries[at + dir]
  if (!next) return false
  const { clip, track } = next
  u.select(track, clip.id)
  const span = (u.width * RATE) / u.pps
  if (clip.start < u.origin || clip.start >= u.origin + span) u.scroll(clip.start - span * 0.1)
  focusVisibleClip(track, clip.id)
  return true
}
function Block({ u, t, c, w, h }: { t: Track; c: Clip; w: number; h: number } & Props) {
  const ppf = u.pps / RATE
  const left = (c.start - u.origin) * ppf
  const end = left + c.length * ppf
  if (end <= 0 || left >= w) return null
  const x = Math.max(0, left),
    size = Math.max(2, Math.min(w, end) - x),
    tint = c.color ?? t.color
  const active = u.selected.includes(c.id)
  const ghost = !!u.edgePreview?.repeat?.keys.includes(c.id)

  return (
    <>
      <button
        data-clip-id={c.id}
        tabIndex={ghost ? -1 : undefined}
        aria-hidden={ghost || undefined}
        type="button"
        className={
          'clip' +
          (ghost ? ' loop-ghost' : '') +
          (active ? ' selected' : '') +
          (c.muted ? ' muted' : '') +
          (u.edgePreview?.clips.has(c.id) ? ' stretching' : u.stretches.has(c.id) ? ' rendering' : '')
        }
        style={{ ...color(tint), left: x, width: size }}
        aria-label={
          c.name + ' · ' + c.kind + ' clip · ' + c.start + ' to ' + (c.start + c.length) + ' frames'
        }
        aria-pressed={active}
        title={
          c.name +
          ' · ' +
          clock(c.start) +
          ' · ' +
          c.length +
          ' frames · Ctrl-click to select · Ctrl-drag an edge to stretch · Ctrl+Shift for selected clips · Alt-drag to copy · Ctrl+Alt to slip · Shift to bypass snap'
        }
        onPointerDown={(e) => beginClipDrag(e, u, t, c, w)}
        aria-keyshortcuts="Shift+F10"
        onKeyDown={(e) => {
          if (
            menuKey(e, u, 'clip', () => {
              if (!active) u.select(t.id, c.id)
            })
          )
            return
          if (
            active &&
            e.key === 'Tab' &&
            !e.altKey &&
            !e.ctrlKey &&
            !e.metaKey &&
            stepClip(u, c, e.shiftKey ? -1 : 1)
          ) {
            e.preventDefault()
            e.stopPropagation()
          }
        }}
        onDoubleClick={() => {
          u.dock = c.kind === 'midi' ? 'piano' : 'edit'
          u.select(t.id, c.id)
        }}
        onClick={(e) => {
          if (!e.detail) {
            u.select(t.id, c.id)
            u.dock = c.kind === 'midi' ? 'piano' : 'edit'
            u.notify()
          }
        }}
        onContextMenu={(e) => {
          e.preventDefault()
          e.stopPropagation()
          if (!active) u.select(t.id, c.id)
          u.contextMenu = { kind: 'clip', x: e.clientX, y: e.clientY }
          u.notify()
        }}
      >
        <span className="clip-title">
          {c.kind === 'audio' && !u.sources[c.assetId] ? 'Missing · ' : ''}
          {c.muted ? 'Muted · ' : ''}
          {c.name}
          {c.gainDb ? ' · ' + c.gainDb.toFixed(1) + ' dB' : ''}
        </span>
        <Waveform
          c={c}
          pcm={c.kind === 'audio' ? u.sources[c.assetId] : undefined}
          map={u.map}
          pps={u.pps}
          offset={(x - left) / ppf}
          w={size}
          h={h - 30}
          tint={tint}
        />
        {c.kind === 'audio' &&
          c.hits &&
          u.snapStep === -3 &&
          c.hits
            .filter((frame) => frame * ppf + left >= 0 && frame * ppf + left < w)
            .map((frame, i) => (
              <i className="transient-handle" key={i} style={{ left: frame * ppf + left - x }} />
            ))}
        {left >= 0 && (
          <i
            className="trim left"
            data-grip="start"
            title="Trim start · Ctrl to stretch · Ctrl+Shift to stretch selection"
          />
        )}
        {end <= w && (
          <i
            className="trim right"
            data-grip="end"
            title="Trim end · Ctrl to stretch · Ctrl+Shift to stretch selection"
          />
        )}
        {size > 35 && (
          <>
            <i className="fade" data-grip="in" style={{ left: left - x + c.fadeIn * ppf }} />
            <i className="fade right" data-grip="out" style={{ right: x + size - end + c.fadeOut * ppf }} />
          </>
        )}
      </button>
      {(c.automation?.some((l) => l.param === 'gainDb') || (u.inlineGain && active)) && (
        <InlineGain
          u={u}
          clip={c}
          x={x}
          width={size}
          height={h - 36}
          edit={active && u.inlineGain && !t.locked && !u.capture.busy && !u.files.readOnly && !u.audition}
        />
      )}
    </>
  )
}
function Overlaps({ u, t, w }: { t: Track; w: number } & Props) {
  const ppf = u.pps / RATE
  const items = t.clips
    .filter((c) => !c.muted && c.start + c.length > u.origin && c.start < u.origin + w / ppf)
    .sort((a, b) => a.start - b.start)
  return (
    <>
      {items.slice(1).map((b, i) => {
        const a = items[i],
          end = a.start + a.length,
          overlap = end - b.start,
          width = overlap * ppf
        if (width < 6 || !a.fadeOut || !b.fadeIn || a.fadeOut !== overlap || b.fadeIn !== overlap) return null
        const move = (frames: number, preview: boolean) => {
          if (!frames || t.locked) return
          try {
            const left = sliceClip(a, { start: a.start, end: end + frames }, u.map, u.project.assets)
            const right = sliceClip(
              b,
              { start: b.start + frames, end: b.start + b.length },
              u.map,
              u.project.assets,
            )
            if (left.length < overlap || right.length < overlap) return
            left.fadeOut = right.fadeIn = overlap
            delete left.fadeRange
            delete right.fadeRange
            u.trackEdit(
              t.id,
              'Slide crossfade',
              (d) => {
                replaceClip(
                  d.clips.find((c) => c.id === a.id)!,
                  left,
                )
                replaceClip(
                  d.clips.find((c) => c.id === b.id)!,
                  right,
                )
              },
              preview,
            )
          } catch {
            if (!preview) u.alert('No source audio beyond this edge.')
          }
        }
        return (
          <div key={a.id + b.id} className="overlap" style={{ left: (b.start - u.origin) * ppf, width }}>
            <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
              <path
                d={
                  a.fadeShape === 'power'
                    ? 'M0 0 Q62 0 100 100 M0 100 Q38 0 100 0'
                    : 'M0 0 L100 100 M0 100 L100 0'
                }
              />
            </svg>
            {width >= 18 && (
              <button
                aria-label="Slide crossfade"
                title="Slide crossfade within available source audio"
                onPointerDown={(e) => {
                  drag(
                    e,
                    (m) => move(Math.round((m.clientX - e.clientX) / ppf), true),
                    u.commitPreview,
                    u.cancel,
                  )
                }}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                    e.preventDefault()
                    e.stopPropagation()
                    move((e.key === 'ArrowRight' ? 1 : -1) * (e.shiftKey ? 480 : 1), false)
                  }
                }}
                onClick={() => {
                  u.dock = 'edit'
                  u.select(t.id, b.id)
                }}
              >
                ↔
              </button>
            )}
          </div>
        )
      })}
    </>
  )
}
function LaneContent({
  u,
  t,
  width,
  row,
  selection,
  end,
}: Props & { t: Track; width: number; row: number; selection: Set<string>; end: number }) {
  const visible = useMemo(() => {
    const repeat = u.edgePreview?.repeat
    const projected =
      u.edgePreview || u.stretches.busy
        ? t.clips.map((c) => u.edgePreview?.clips.get(c.id) ?? u.stretches.current(c))
        : t.clips
    const clips = repeat?.track === t.id ? [...projected, ...repeat.copies] : projected
    return clips.filter((c) => visibleClip(c) && c.start < end && c.start + c.length > u.origin)
  }, [t.clips, end, u.origin, u.edgePreview, u.stretches.visible])
  // A row of spaced, tiny cuts can exhaust the compositor even with
  // fewer clips than a continuous overview. At this scale the whole
  // body is a move handle. Keep individual controls for wider clips.
  const tinyCuts = visible.length >= 64 && visible.every((c) => (c.length * u.pps) / RATE < 8)
  if (tinyCuts || visible.length > Math.max(96, width / 6))
    return (
      <DenseClips
        u={u}
        t={t}
        visible={visible}
        w={width}
        h={row - 7}
        ppf={u.pps / RATE}
        origin={u.origin}
        map={u.map}
        sources={u.sources}
        selection={selection}
      />
    )
  return (
    <>
      {visible.map((c) => (
        <Block u={u} t={t} key={c.id} c={c} w={width} h={row} />
      ))}
      {visible.length > 1 && <Overlaps u={u} t={t} w={width} />}
    </>
  )
}
export function Timeline({ u }: Props) {
  const { ref, w, h } = useSize<HTMLDivElement>()
  const scroller = useRef<HTMLDivElement>(null)
  const [scroll, setScroll] = useState(0)
  const [box, setBox] = useState<{ a: number; b: number; y1: number; y2: number }>()
  const head = w < 620 ? 154 : w < 930 ? 192 : 226
  const width = Math.max(20, w - head)
  const ppf = u.pps / RATE
  const { height, items, groups } = useMemo(
    () => arrangeRows(u.arrangement, u.rowHeight),
    [u.arrangement.tracks, u.song.collapsedFolders, u.rowHeight],
  )
  const mapHeight = u.tempoLane ? 112 : 0
  const rulerH = 44 + mapHeight
  const visibleEnd = u.origin + width / ppf
  const selection = useMemo(() => new Set(u.selected), [u.selected])
  const guide = u.snapGuide === undefined ? undefined : (u.snapGuide - u.origin) * ppf
  const spacing = u.snapStep === VISIBLE_GRID ? gridLabel(u.grid, u.map, u.meter, u.origin) : undefined
  const gridText = spacing && 'Grid ' + spacing.replace(/ samples?$/, ' fr')
  const seconds = u.pps < 2
  const scale = seconds
    ? Number((1 / u.pps).toFixed(2)) + ' s / px'
    : u.pps >= RATE
      ? Number((u.pps / RATE).toFixed(2)) + ' px / sample'
      : (RATE / u.pps).toFixed(1) + ' samples / px'
  const scaleText = gridText && head < 226 ? scale.replace(/ samples?/, ' fr').replace(' / ', '/') : scale

  const viewProps = { origin: u.origin, w: width, map: u.map, meter: u.meter, pps: u.pps }
  const timelineEnd = Math.max(extent(u.arrangement) + RATE * 4, visibleEnd + RATE * 2, RATE * 24)
  const xPos = (f: number) => (f - u.origin) * ppf
  const fAt = (x: number) => u.origin + (x - ref.current!.getBoundingClientRect().left - head) / ppf
  useLayoutEffect(() => {
    u.width = width
  }, [u, width])
  useLayoutEffect(() => {
    const area = scroller.current
    const selected = items.find((item) => item.t.id === u.trackId)
    if (!area || !selected) return
    if (selected.y < area.scrollTop) area.scrollTop = selected.y
    else if (selected.y + selected.row > area.scrollTop + area.clientHeight)
      area.scrollTop = Math.max(selected.y, selected.y + selected.row - area.clientHeight)
  }, [u.trackId, u.dock, items.length, groups.length, u.tempoLane])
  useEffect(() => {
    const elem = ref.current!
    const modifier = (e: KeyboardEvent) =>
      elem.classList.toggle('stretch-key', (e.ctrlKey || e.metaKey) && !e.altKey)
    const reset = () => elem.classList.remove('stretch-key')
    window.addEventListener('keydown', modifier, true)
    window.addEventListener('keyup', modifier, true)
    window.addEventListener('blur', reset)
    function wheel(e: WheelEvent) {
      if (u.edgePreview) {
        e.preventDefault()
        return
      }
      if (
        e.defaultPrevented ||
        !(e.target instanceof Element) ||
        e.target.closest('input,select,textarea,[contenteditable=true]')
      )
        return
      const dx = wheelPixels(e.deltaX, e.deltaMode),
        dy = wheelPixels(e.deltaY, e.deltaMode)
      const local = e.clientX - elem.getBoundingClientRect().left - head
      const zoomModifier = e.ctrlKey || e.metaKey || e.altKey
      // Track headers remain a vertical scroll surface. The ruler, clips
      // and empty timeline use the exact frame beneath the pointer.
      if (!zoomModifier && !e.shiftKey && local < 0) return
      if (!zoomModifier && (e.shiftKey || Math.abs(dx) > Math.abs(dy))) {
        e.preventDefault()
        const amount = Math.abs(dx) > Math.abs(dy) ? dx : dy
        u.scroll(u.origin + (amount * RATE) / u.pps)
      } else if (dy !== 0) {
        e.preventDefault()
        u.zoom(Math.exp(-clamp(dy, -240, 240) * (zoomModifier ? 0.004 : 0.0028)), clamp(local, 0, u.width))
      }
    }
    elem.addEventListener('wheel', wheel, { passive: false })
    return () => {
      elem.removeEventListener('wheel', wheel)
      window.removeEventListener('keydown', modifier, true)
      window.removeEventListener('keyup', modifier, true)
      window.removeEventListener('blur', reset)
    }
  }, [ref, head, u])
  function select(e: PointerEvent, ruler = false) {
    if (e.button !== 0) return
    if (ruler && (u.scrub.enabled || e.altKey) && !u.scrub.busy && u.scrub.available) {
      const position = (clientX: number) => clamp(Math.round(fAt(clientX)), 0, 1e12)
      if (!u.scrub.begin(position(e.clientX), e.timeStamp)) return
      edgeDrag(
        e,
        u,
        (m) => u.scrub.move(position(m.clientX), m.timeStamp),
        (m) => {
          void u.scrub.end(position(m.clientX))
        },
        () => {
          void u.scrub.end()
        },
      )
      return
    }
    if (u.scrub.active) return
    if (ruler && e.currentTarget instanceof HTMLElement) e.currentTarget.focus({ preventScroll: true })
    const raw = fAt(e.clientX)
    const pos = u.snapped(raw, e.ctrlKey || e.metaKey)
    const saved = u.range
    const near = saved ? Math.min(Math.abs(raw - saved.start), Math.abs(raw - saved.end)) * ppf : Infinity
    const resize = ruler && !!saved && (e.shiftKey || ((e.ctrlKey || e.metaKey) && near <= 9))
    const a =
      resize && saved
        ? Math.abs(raw - saved.start) <= Math.abs(raw - saved.end)
          ? saved.end
          : saved.start
        : pos
    const prevIds = u.selected
    const top = ref.current!.getBoundingClientRect().top + rulerH
    const y1 = e.clientY - top + scroll
    let moved = false
    edgeDrag(
      e,
      u,
      (m) => {
        if (!moved && Math.abs(m.clientX - e.clientX) < 2 && Math.abs(m.clientY - e.clientY) < 3) return
        moved = true
        const b = u.snapped(fAt(m.clientX), m.ctrlKey || m.metaKey)
        const y2 = m.clientY - top + scroll
        if (a !== b) u.range = { start: Math.min(a, b), end: Math.max(a, b) }
        if (!ruler) {
          setBox({ a, b, y1, y2 })
          const ids = items
            .filter((o) => o.y < Math.max(y1, y2) && o.y + o.row > Math.min(y1, y2))
            .flatMap((o) =>
              o.t.clips
                .filter(
                  (c) => visibleClip(c) && c.start < Math.max(a, b) && c.start + c.length > Math.min(a, b),
                )
                .map((c) => c.id),
            )
          u.selected = e.shiftKey ? Array.from(new Set([...prevIds, ...ids])) : ids
        }
        u.notify()
      },
      () => {
        if (!moved) {
          if (resize) u.range = a === pos ? undefined : { start: Math.min(pos, a), end: Math.max(pos, a) }
          else {
            u.range = undefined
            if (!ruler && !e.shiftKey) u.selected = []
            u.seek(a)
          }
        }
        setBox(undefined)
        u.notify()
      },
      () => {
        u.range = saved
        u.selected = prevIds
        setBox(undefined)
        u.notify()
      },
    )
  }
  function drop(e: React.DragEvent) {
    e.preventDefault()
    e.stopPropagation()
    const trackId = (e.target as Element).closest<HTMLElement>('[data-track]')?.dataset.track
    const frame = items.length || groups.length ? u.snapped(fAt(e.clientX), e.ctrlKey) : 0
    const asset = u.project.assets[e.dataTransfer.getData('application/x-mixelry-id')]
    if (asset) u.addAudio([asset], [], frame, trackId)
    else void u.files.import(Array.from(e.dataTransfer.files), frame, trackId)
  }
  return (
    <div className="arrange">
      <div className="arrange-toolbar toolbar">
        <Btn title="Add audio track" command="audio" onClick={() => u.addTrack()}>
          <Plus /> Audio
        </Btn>
        <Btn title="Add instrument track" command="synth" onClick={() => u.addTrack('instrument')}>
          <Piano /> Instrument
        </Btn>
        <Btn title="Add drum track" onClick={() => u.addTrack('instrument', 'drums')}>
          <Drum />
        </Btn>
        <i className="divider" />
        <Btn title="Import files" onClick={() => u.files.choose()}>
          <Upload />
        </Btn>
        {!!u.selected.length && (
          <>
            <Btn title="Split clips" command="split" onClick={u.split}>
              <Scissors />
            </Btn>
            <Btn
              title="Stretch selected clips"
              command="stretch"
              onClick={() => u.open('stretch')}
              disabled={u.timingLocked || !!u.job}
            >
              <MoveHorizontal />
            </Btn>
            {u.selected.length === 1 && u.clip && !(u.clip.kind === 'audio' && u.clip.picture) && (
              <Btn title="Add one loop" disabled={u.track?.locked || u.timingLocked} onClick={u.repeatOnce}>
                <Repeat1 />
              </Btn>
            )}
            <Btn title="Clip gain envelopes" active={u.inlineGain} onClick={u.toggleInlineGain}>
              <AudioWaveform />
            </Btn>
            <Btn
              title="Fit selection"
              onClick={() =>
                u.fit(
                  u.range ??
                    (u.clip ? { start: u.clip.start, end: u.clip.start + u.clip.length } : undefined),
                )
              }
            >
              <SquareDashed />
            </Btn>
          </>
        )}
        <span className="spacer" />
        <Btn
          title="Tempo and regions lane"
          command="tempoLane"
          active={u.tempoLane}
          onClick={u.toggleTempoLane}
        >
          <ChartSpline />
        </Btn>
        {u.scrub.available && (
          <Btn
            title="Scrub audio (Alt-drag ruler)"
            aria-label="Scrub audio"
            disabled={u.scrub.busy}
            active={u.scrub.enabled || u.scrub.active}
            onClick={u.scrub.toggle}
          >
            <Volume2 />
          </Btn>
        )}
        <div className="snap">
          <Btn
            title="Toggle snapping"
            active={u.snapStep !== 0}
            command="toggleSnap"
            onClick={u.toggleSnap}
            aria-description="Turn on to snap to the visible grid. Shift-drag temporarily bypasses it."
          >
            <Magnet />
          </Btn>
          <Btn
            title="Snap relative to clip position"
            aria-description="Keep an off-grid clip’s starting offset. Turn off to land exactly on grid lines."
            active={u.relativeSnap}
            onClick={() => {
              u.relativeSnap = !u.relativeSnap
              remember('relativeSnap', u.relativeSnap)
              u.notify()
            }}
          >
            <AlignStartVertical />
          </Btn>
          <select
            title={spacing ? 'Grid follows zoom · ' + spacing : 'Snap to grid'}
            aria-description={spacing ? 'Grid follows zoom · ' + spacing : undefined}
            aria-label="Snap"
            value={u.snapStep}
            onChange={(e) => (+e.target.value === VISIBLE_GRID ? u.snapToGrid() : u.setSnap(+e.target.value))}
          >
            <option value={VISIBLE_GRID}>Grid</option>
            {[...snaps, ...additionalSteps].map(([step, label]) => (
              <option key={step} value={step}>
                {label}
              </option>
            ))}
          </select>
        </div>
        <i className="divider" />
        <Btn title="Zoom out" command="zoomOut" onClick={() => u.zoom(0.5)}>
          <Minus />
        </Btn>
        <input
          aria-label="Horizontal zoom"
          type="range"
          min={-5}
          max={20.55}
          step={0.01}
          value={Math.log2(u.pps)}
          onChange={(e) => u.zoom(2 ** +e.target.value / u.pps)}
        />
        <Btn title="Zoom in" command="zoomIn" onClick={() => u.zoom(2)}>
          <Plus />
        </Btn>
        <Btn
          title="Fit song"
          command="fit"
          onClick={() => {
            u.range = undefined
            u.fit()
          }}
        >
          <Maximize2 />
        </Btn>
      </div>
      <div className="timeline" ref={ref} onDragOver={(e) => e.preventDefault()} onDrop={drop}>
        <div className="ruler-line" style={{ height: 44 }}>
          <button className="tracks-title" style={{ width: head }} onClick={() => u.open('routing')}>
            Tracks <span>{items.length}</span>
            <ChevronDown />
          </button>
          <div
            className={'ruler' + (u.scrub.enabled && !u.scrub.busy && u.scrub.available ? ' scrub-mode' : '')}
            title="Click to seek · drag a range · Shift-click to adjust its nearest edge · Alt-drag to hear dry audio"
            role="slider"
            tabIndex={0}
            aria-label="Timeline ruler"
            aria-keyshortcuts="Shift+F10"
            aria-valuenow={u.cursor()}
            aria-valuemin={0}
            aria-valuemax={Math.max(timelineEnd, u.cursor())}
            style={{ width }}
            onKeyDown={(e) => {
              if (menuKey(e, u, 'timeline')) return
              if (e.ctrlKey || e.metaKey) return
              if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
                e.preventDefault()
                const dir = e.key === 'ArrowRight' ? 1 : -1
                if (e.altKey || (u.scrub.enabled && !u.scrub.busy && u.scrub.available))
                  void u.scrub.jog(dir * (e.shiftKey ? RATE : RATE / 10))
                else u.seekVisible(u.cursor() + dir * (e.shiftKey ? RATE : 1))
              }
            }}
            onPointerDown={(e) => select(e, true)}
          >
            <Grid {...viewProps} h={44} ruler />
            {u.song.loopEnabled && (
              <div
                className="loop-strip"
                style={{
                  left: xPos(u.song.loop.start),
                  width: Math.max(1, (u.song.loop.end - u.song.loop.start) * ppf),
                }}
              />
            )}
            {u.song.markers
              .filter((m) => m.frame >= u.origin && m.frame <= visibleEnd)
              .map((m) => (
                <button
                  key={m.id}
                  className="marker"
                  style={{ left: xPos(m.frame) }}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={() => u.seek(m.frame)}
                >
                  {m.name}
                </button>
              ))}
          </div>
        </div>
        {mapHeight > 0 && <TempoLane u={u} width={width} head={head} height={mapHeight} />}
        <div className="lanes-bg" style={{ left: head, top: rulerH }}>
          <Grid {...viewProps} h={Math.max(1, h - rulerH)} />
        </div>
        <div
          ref={scroller}
          className="lanes"
          onScroll={(e) => setScroll(e.currentTarget.scrollTop)}
          onPointerDown={(e) => {
            if ((e.target as Element).closest('.track-head,.clip,.empty-start,button,input')) return
            if (e.clientX - ref.current!.getBoundingClientRect().left < head) return
            const row = (e.target as HTMLElement).closest<HTMLElement>('[data-track]')?.dataset.track
            if (row) u.trackId = row
            select(e)
          }}
          onContextMenu={(e) => {
            if ((e.target as Element).closest('.track-head,.clip')) return
            e.preventDefault()
            u.contextMenu = { x: e.clientX, y: e.clientY, kind: 'timeline' }
            u.notify()
          }}
        >
          <div style={{ height, position: 'relative' }}>
            <div className="order-guide" role="status" hidden>
              <span />
            </div>
            {groups.map((folder) =>
              folder.y + folder.row < scroll - 90 || folder.y > scroll + h + 90 ? null : (
                <FolderRow u={u} folder={folder} head={head} width={width} key={folder.path} />
              ),
            )}
            {items.map(({ t, y, row, index: i }) =>
              y + row < scroll - 200 || y > scroll + h + 200 ? null : (
                <div
                  data-track={t.id}
                  className="lane-row"
                  key={t.id}
                  style={{ ...color(t.color), top: y, height: row, gridTemplateColumns: head + 'px 1fr' }}
                >
                  <TrackHeader
                    u={u}
                    t={t}
                    index={i}
                    selected={u.trackId === t.id}
                    isArmed={u.capture.armed.has(t.id)}
                    writingLevel={u.writer.accepts(t.id, 'gainDb') ? u.writer.controlValue() : undefined}
                    choice={u.capture.armed.get(t.id)}
                    inputCount={
                      u.capture.busId
                        ? 2
                        : u.capture.stream && u.transport.diagnostics.inputSteadyFrames
                          ? u.capture.channels
                          : 0
                    }
                    canArm={!u.capture.busy && !t.locked && !u.files.readOnly && u.capture.busId !== t.id}
                    monitor={u.capture.monitor}
                  />
                  <div
                    className={'lane' + (t.id === u.trackId ? ' current' : '')}
                    onDoubleClick={(e) => {
                      if (e.target === e.currentTarget && t.kind === 'instrument')
                        u.addMidi(t.id, u.snapped(fAt(e.clientX)))
                    }}
                  >
                    <LaneContent u={u} t={t} width={width} row={row} selection={selection} end={visibleEnd} />
                    {u.capture.active && u.capture.armed.has(t.id) && (
                      <Recording u={u} track={t.id} w={width} h={row - 5} />
                    )}
                  </div>
                </div>
              ),
            )}
          </div>
          <div className="track-rest" style={{ width: head, minHeight: Math.max(h - rulerH - height, 78) }}>
            <Btn title="Add track" onClick={() => u.addTrack()}>
              <Plus /> Add track
            </Btn>
          </div>
        </div>
        {u.range && (
          <div
            className="range-highlight"
            style={{
              left: head + Math.max(0, xPos(u.range.start)),
              width: Math.max(0, Math.min(width, xPos(u.range.end)) - Math.max(0, xPos(u.range.start))),
            }}
          />
        )}
        {box && (
          <div
            className="marquee"
            style={{
              left: head + xPos(Math.min(box.a, box.b)),
              width: Math.abs(box.a - box.b) * ppf,
              top: rulerH + Math.min(box.y1, box.y2) - scroll,
              height: Math.abs(box.y1 - box.y2),
            }}
          />
        )}
        {u.edgePreview && !u.job && (
          <div
            className="stretch-hint"
            role="status"
            style={{
              left: clamp(u.edgePreview.x + 12, 8, Math.max(8, window.innerWidth - 270)),
              top: clamp(u.edgePreview.y - 56, 8, window.innerHeight - 64),
            }}
          >
            <strong>
              {u.edgePreview.repeat
                ? 'Loop'
                : u.edgePreview.trim
                  ? 'Trim'
                  : Number((u.edgePreview.ratio * 100).toFixed(2)) + '%'}
            </strong>
            <span>{clock(u.edgePreview.length)}</span>
            <span>
              {u.edgePreview.repeat
                ? u.edgePreview.repeat.copies.length + ' new'
                : u.edgePreview.clips.size + (u.edgePreview.clips.size === 1 ? ' clip' : ' clips')}
            </span>
          </div>
        )}
        <div className="cursor-layer" style={{ left: head }}>
          <i className="playhead" data-playhead="" />
          {guide !== undefined && u.snapGuide !== undefined && (
            <div
              aria-hidden="true"
              data-snap-frame={u.snapGuide}
              className={guide < 0 || guide >= width ? 'snap-line outside' : 'snap-line'}
              style={{ left: clamp(Math.round(guide), 0, width - 1) }}
            >
              <span style={guide > width - 126 ? { right: 3 } : { left: 3 }}>
                {guide < 0 && '← '}
                {u.pps >= RATE / 40 ? u.snapGuide.toLocaleString() + ' fr' : bbt(u.snapGuide, u.map, u.meter)}
                {guide >= width && ' →'}
              </span>
            </div>
          )}
        </div>
        {!items.length && !groups.length && (
          <div className="start-area" style={{ left: head, top: rulerH }}>
            <div className="empty-start">
              <div className="start-wave" aria-hidden="true">
                {[6, 10, 18, 9, 27, 43, 21, 33, 55, 30, 18, 44, 63, 38, 21, 28, 48, 23, 12, 19, 9, 6].map(
                  (n, i) => (
                    <i key={i} style={{ height: n }} />
                  ),
                )}
              </div>
              <h1>
                {u.song.tracks.length
                  ? 'All tracks hidden'
                  : u.song.picture?.length
                    ? 'Add a soundtrack'
                    : 'Drop audio here'}
              </h1>
              {u.song.tracks.length ? (
                <Btn title="Show hidden tracks" onClick={() => u.open('routing')}>
                  Show tracks
                </Btn>
              ) : (
                <>
                  <p>Drag files into the timeline or start a new take.</p>
                  <div className="flex">
                    <Btn className="primary" title="Import audio" onClick={() => u.files.choose()}>
                      <Upload />
                      Import audio
                    </Btn>
                    <Btn title="Record a take" onClick={u.capture.toggleRecord}>
                      <Mic />
                      Record
                    </Btn>
                    <Btn title="Create instrument" onClick={() => u.addTrack('instrument')}>
                      <Music2 />
                      Instrument
                    </Btn>
                  </div>
                  {!u.song.picture?.length && (
                    <nav className="start-projects" aria-label="Project shortcuts">
                      <button title="New project and templates" onClick={() => u.open('new')}>
                        <FilePlus2 />
                        New
                      </button>
                      <button title="Recent projects and open file" onClick={() => u.files.show('recent')}>
                        <FolderOpen />
                        {u.files.recent.length ? 'Open recent' : 'Open'}
                      </button>
                      <button
                        title="Review recovery"
                        className={u.files.recoveries ? 'has-recovery' : ''}
                        onClick={() => u.files.show('recovery')}
                      >
                        <History />
                        Recovery{!!u.files.recoveries && <span>{u.files.recoveries}</span>}
                      </button>
                    </nav>
                  )}
                </>
              )}
            </div>
          </div>
        )}
      </div>
      <div className="timeline-foot">
        <span style={{ width: head }} title={spacing ? 'Grid ' + spacing + ' · ' + scale : scale}>
          {u.range ? (
            clock(u.range.start) + ' – ' + clock(u.range.end)
          ) : (
            <>
              {gridText && <strong className="grid-spacing">{gridText}</strong>} {scaleText}
            </>
          )}
        </span>
        <input
          aria-label="Scroll timeline"
          data-wheel-direction="scroll"
          type="range"
          min={0}
          max={Math.max(1, timelineEnd - width / ppf)}
          value={u.origin}
          onChange={(e) => u.scroll(+e.target.value)}
        />
      </div>
    </div>
  )
}
