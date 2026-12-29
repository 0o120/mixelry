import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
} from 'react'
import {
  ChevronLeft,
  ChevronRight,
  Eraser,
  Pencil,
  Plus,
  Trash2,
  Volume2,
  VolumeX,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import { clamp, findClip } from '../domain'
import { PPQ, type MidiClip, type Note, type Track } from '../model'
import { createNotes, tie } from '../notes'
import { preference, remember } from '../studio'
import { Btn, Num, drag, useSize, type Props } from '../ui/common'
import { PAGE, ScoreStrip, measureWidth, prefixWidth } from './geometry'
import { moveScoreNotes, scoreMotion, scorePreview, scoreSelection } from './edit'
import { GRIDS, Score, type Head } from './notation'
import { ScorePrint } from './Print'
import { Bar, Prefix, type Actions } from './Sheet'
import {
  keyName,
  majorNames,
  minorNames,
  pitchForStep,
  topLine,
  spell,
  type Key,
  type StaffMode,
} from './signature'
import './score.css'

const NO_KEYS: Key[] = []
const lengths = [
  [3840, 'Whole'],
  [1920, 'Half'],
  [960, 'Quarter'],
  [480, 'Eighth'],
  [320, 'Eighth triplet'],
  [240, '16th'],
  [160, '16th triplet'],
  [120, '32nd'],
  [60, '64th'],
] as const

export function ScorePanel({ u }: Props) {
  const clip = u.sourceClip
  if (clip?.kind !== 'midi' || !u.track)
    return (
      <div className="padded">
        <p>Select a MIDI clip to read, edit or print its score.</p>
        <div className="flex">
          {u.track?.kind === 'instrument' && (
            <Btn
              title="New score clip"
              onClick={() => {
                u.addMidi(u.trackId)
                u.dock = 'score'
                u.notify()
              }}
            >
              <Plus />
              Add note clip
            </Btn>
          )}
          <Btn
            title="New score instrument"
            onClick={() => {
              u.addTrack('instrument')
              u.dock = 'score'
              u.notify()
            }}
          >
            <Plus />
            New instrument
          </Btn>
        </div>
      </div>
    )
  const pending = u.edgePreview?.clips.get(clip.id)
  return <Part key={clip.id} u={u} clip={scorePreview(clip, pending)} track={u.track} />
}

function Part({ u, clip, track }: Props & { clip: MidiClip; track: Track }) {
  const { ref, w, h } = useSize<HTMLDivElement>()
  const [mode, setMode] = useState<StaffMode>(
    preference<StaffMode>('scoreClef', 'auto', (v) => ['auto', 'treble', 'bass', 'grand'].includes(v)),
  )
  const [grid, setGrid] = useState(() => {
    const saved = preference('scoreGrid', 240)
    return GRIDS.some((item) => item[0] === saved) ? saved : 240
  })
  const [zoom, setZoom] = useState(() => clamp(preference('scoreZoom', 1), 0.65, 1.8))
  const [draw, setDraw] = useState(false)
  const [preview, setPreview] = useState(preference('scorePreview', true))
  const [pitch, setPitch] = useState(60)
  const [velocity, setVelocity] = useState(96)
  const [length, setLength] = useState(PPQ)
  const [dotted, setDotted] = useState(false)
  const [cursor, setCursor] = useState(() =>
    clamp(u.map.frameToTick(u.cursor()) - clip.startTick, 0, Math.max(0, clip.lengthTicks - 1)),
  )
  const [entry, setEntry] = useState<{ id: string; revision: string }>()
  const [scroll, setScroll] = useState(0)
  const [page, setPage] = useState(0)
  const head = useRef<HTMLDivElement>(null)
  const pendingBar = useRef<number | undefined>(undefined)
  const currentVoice = useRef<{ pitch: number; timer: number } | undefined>(undefined)
  const generation = useRef(0)
  const keys = u.song.keys ?? NO_KEYS
  const score = useMemo(
    () => new Score(clip, u.song.meters, keys, grid, mode),
    [clip, u.song.meters, keys, grid, mode],
  )
  const chosen = useMemo(() => new Set(u.noteSelection), [u.noteSelection])
  const selected = useMemo(
    () => [...chosen].map((id) => score.note(id)).filter((n): n is Note => !!n),
    [score, chosen],
  )
  const leadNote = selected[0]
  const unisons = leadNote && score.unisons.get(leadNote.id)
  const canTie = useMemo(
    () =>
      selected.length > 1 &&
      new Set(selected.map((note) => note.pitch + ':' + (note.channel ?? 0))).size < selected.length,
    [selected],
  )
  const stretching = !!u.edgePreview?.clips.has(clip.id)
  const editing = u.editing
  const locked = !!track.locked || u.files.readOnly || !!u.audition || !!u.edgePreview
  const pageStart = score.first + Math.min(page, Math.floor((score.last - score.first) / PAGE)) * PAGE
  const pageEnd = Math.min(score.last, pageStart + PAGE - 1)
  const prefix = prefixWidth(score),
    prefixPx = prefix * zoom
  const baseWidth = measureWidth(score)
  const width = Math.max(
    baseWidth,
    Math.min(baseWidth * 1.35, (w / zoom - prefix - 32) / (pageEnd - pageStart + 1)),
  )
  const strip = useMemo(
    () => new ScoreStrip(score, pageStart, pageEnd, width),
    [score, pageStart, pageEnd, width],
  )
  const paperH = score.height * zoom
  // Sequential entry deliberately advances past the newly added note. A
  // selected existing note follows its exact onset through moves and stretches.
  const advancing = entry && entry.id === leadNote?.id && entry.revision === u.project.head && !editing
  const entryTick = leadNote && !advancing ? leadNote.tick : clamp(cursor, 0, clip.lengthTicks)
  const cursorTick = clip.startTick + entryTick
  const activeTick = leadNote ? clip.startTick + leadNote.tick : cursorTick
  const activeBar = clamp(score.map.position(activeTick).bar, score.first, score.last)
  if (activeBar >= pageStart && activeBar <= pageEnd) strip.scale(activeBar)
  const { first, from, to, squeezed } = strip.viewport(scroll / zoom, Math.max(0, (w - prefixPx) / zoom))
  const key = score.key(activeTick)
  const keyOption = key.fifths + 7 + (key.minor ? 15 : 0)
  const entryLength = length * (dotted ? 1.5 : 1)

  function release() {
    generation.current++
    if (!currentVoice.current) return
    const voice = currentVoice.current
    window.clearTimeout(voice.timer)
    u.transport.note(track.id, voice.pitch, 0)
    currentVoice.current = undefined
  }
  useEffect(() => {
    window.addEventListener('blur', release)
    return () => {
      window.removeEventListener('blur', release)
      release()
    }
  }, [track.id, u])
  function listen(p: number) {
    if (!preview || !globalThis.AudioContext || u.playing) return
    release()
    const call = generation.current
    void u.run(async () => {
      await u.transport.resume()
      if (call !== generation.current) return
      u.transport.note(track.id, p, velocity)
      currentVoice.current = { pitch: p, timer: window.setTimeout(release, 180) }
    })
  }

  function adjustZoom(factor: number) {
    const next = clamp(Math.round(zoom * factor * 100) / 100, 0.65, 1.8)
    remember('scoreZoom', next)
    setZoom(next)
  }
  function scrollToBar(bar: number) {
    if (!ref.current) return
    if (bar < pageStart || bar > pageEnd) {
      pendingBar.current = bar
      setPage(Math.floor((bar - score.first) / PAGE))
    } else ref.current.scrollLeft = strip.left(bar) * zoom
  }
  useLayoutEffect(() => {
    const bar = pendingBar.current
    if (bar !== undefined && bar >= pageStart && bar <= pageEnd && ref.current) {
      ref.current.scrollLeft = strip.left(bar) * zoom
      pendingBar.current = undefined
    }
  }, [strip, zoom, pageStart, pageEnd, ref])

  function scaleFor(bar: number) {
    return strip.scale(bar)
  }
  function withinBar(bar: number, tick: number) {
    return scaleFor(bar).x(tick)
  }
  function worldX(bar: number, tick: number) {
    return zoom * (strip.left(bar) + withinBar(bar, tick))
  }
  useLayoutEffect(() => {
    const pane = ref.current
    if (!pane || u.editing || !w || u.playing) return
    if (activeBar < pageStart || activeBar > pageEnd) {
      scrollToBar(activeBar)
      return
    }
    const x = worldX(activeBar, activeTick)
    if (x < pane.scrollLeft + 4 || x > pane.scrollLeft + w - prefixPx - 44)
      pane.scrollLeft = Math.max(0, x - 36)
  }, [activeBar, activeTick, zoom, w, grid, strip, editing])
  useLayoutEffect(() => {
    if (!leadNote || u.editing || u.playing) return
    const pane = ref.current
    const target = pane?.querySelector<SVGRectElement>('.score-head[tabindex="0"] .score-hit')
    if (!pane || !target) return
    const note = target.getBoundingClientRect(),
      area = pane.getBoundingClientRect()
    if (note.top < area.top + 12) pane.scrollTop -= area.top + 24 - note.top
    else if (note.bottom > area.top + pane.clientHeight - 12)
      pane.scrollTop += note.bottom - area.top - pane.clientHeight + 24
  }, [leadNote, zoom, h, mode, ref, from, to, u, editing])
  useEffect(() => {
    let raf = 0,
      previous = -1
    function move() {
      const frame = u.cursor(),
        mark = head.current,
        pane = ref.current
      if (frame !== previous && mark && pane) {
        previous = frame
        const tick = u.map.frameToTick(frame)
        const bar = score.map.position(tick).bar
        const inside = tick >= clip.startTick && tick < clip.startTick + clip.lengthTicks
        const follow = u.follow && u.playing && !u.editing
        if (inside && follow && (bar < pageStart || bar > pageEnd)) scrollToBar(bar)
        const visible = inside && bar >= pageStart && bar <= pageEnd
        mark.style.display = visible ? 'block' : 'none'
        if (visible) {
          const x = worldX(bar, tick)
          mark.style.transform = 'translateX(' + (x + prefixPx) + 'px)'
          if (follow && (x < pane.scrollLeft || x > pane.scrollLeft + pane.clientWidth - prefixPx - 32))
            pane.scrollLeft = Math.max(0, x - 24)
        }
      }
      raf = requestAnimationFrame(move)
    }
    move()
    return () => cancelAnimationFrame(raf)
  }, [score, clip, pageStart, pageEnd, strip, zoom, prefixPx, u, u.map, ref])

  function focus() {
    ref.current?.focus({ preventScroll: true })
  }
  function pick(ids: string[], advance = false) {
    setEntry(advance ? { id: ids[0], revision: u.project.head } : undefined)
    u.noteSelection = ids
    u.notify()
  }
  function edit(
    label: string,
    changes: (part: MidiClip, notes: Note[]) => void,
    ids = u.noteSelection,
    temporary = false,
  ) {
    if (u.edgePreview) return
    if (track.locked) {
      u.warn('Unlock the track before editing its score.')
      return
    }
    const selected = new Set(ids)
    const perform = temporary ? u.preview : u.edit
    perform(label, (song) => {
      const part = findClip(song, clip.id)?.clip
      if (part?.kind === 'midi')
        changes(
          part,
          part.notes.filter((note) => selected.has(note.id)),
        )
    })
  }
  function choose(id: string, extend: boolean) {
    const note = score.note(id)
    if (!note) return
    const ids = scoreSelection(u.noteSelection, id, extend)
    pick(ids)
    setCursor(note.tick)
    setPitch(note.pitch)
    setVelocity(note.velocity)
    listen(note.pitch)
  }
  function moveNotes(dp: number, dt: number, ids = u.noteSelection, temporary = false) {
    if (locked) return
    if (!ids.length) {
      setPitch((value) => clamp(value + dp, 0, 127))
      setCursor((value) => clamp(value + dt, 0, Math.max(0, clip.lengthTicks - 1)))
      return
    }
    edit('Move score notes', (part, notes) => moveScoreNotes(notes, part.lengthTicks, dp, dt), ids, temporary)
  }
  function add(at = entryTick, notePitch = leadNote?.pitch ?? pitch) {
    if (locked) return
    const start = clamp(at, 0, Math.max(0, clip.lengthTicks - 1))
    let ids: string[] = []
    edit('Enter score note', (part) => {
      ids = createNotes(part, start, notePitch, entryLength, velocity)
    })
    if (!ids.length) return
    pick(ids, true)
    setPitch(notePitch)
    setCursor(start + entryLength >= clip.lengthTicks ? 0 : start + entryLength)
    listen(notePitch)
  }
  function remove() {
    if (locked || !selected.length) return
    edit('Delete score notes', (part) => {
      part.notes = part.notes.filter((note) => !chosen.has(note.id))
    })
    pick([])
  }
  function setKey(value: number) {
    const change = { tick: score.map.tickAt(activeBar), fifths: (value % 15) - 7, minor: value >= 15 }
    u.edit('Change score key', (song) => {
      song.keys = [...(song.keys ?? []).filter((k) => k.tick !== change.tick), change].sort(
        (a, b) => a.tick - b.tick,
      )
    })
  }
  function jump(bar: number) {
    const tick = clamp(score.map.tickAt(bar) - clip.startTick, 0, Math.max(0, clip.lengthTicks - 1))
    pick([])
    setCursor(tick)
    u.seekVisible(u.map.tickToFrame(clip.startTick + tick))
    scrollToBar(bar)
  }
  function navigate(dir: number) {
    const at = score.indices.get(leadNote?.id) ?? -1
    if (!score.ordered.length) return
    const next = at < 0 && dir < 0 ? score.ordered.length - 1 : clamp(at + dir, 0, score.ordered.length - 1)
    choose(score.ordered[next].id, false)
  }
  function keysDown(e: KeyboardEvent) {
    if (u.edgePreview) return
    const key = e.key.toLowerCase()
    const commands: Record<string, () => void> = {
      arrowleft: () => (e.altKey ? navigate(-1) : moveNotes(0, -grid)),
      arrowright: () => (e.altKey ? navigate(1) : moveNotes(0, grid)),
      arrowup: () => moveNotes(e.shiftKey ? 12 : 1, 0),
      arrowdown: () => moveNotes(e.shiftKey ? -12 : -1, 0),
      backspace: remove,
      delete: remove,
      escape: () => {
        setCursor(entryTick)
        pick([])
      },
      insert: () => add(),
      home: () => jump(score.first),
      end: () => jump(score.last),
    }
    if (e.ctrlKey || e.metaKey) commands.a = () => pick(score.ordered.map((note) => note.id))
    if (Object.hasOwn(commands, key)) {
      e.preventDefault()
      e.stopPropagation()
      commands[key]()
    }
  }
  function position(e: MouseEvent<SVGSVGElement>, bar: number) {
    const rect = e.currentTarget.getBoundingClientRect()
    const x = (e.clientX - rect.left) / zoom,
      y = (e.clientY - rect.top) / zoom
    const scale = scaleFor(bar)
    const time = score.round(scale.tickAt(x))
    const staff = score.staves.reduce((a, b) => (Math.abs(a.top + 20 - y) < Math.abs(b.top + 20 - y) ? a : b))
    const step = topLine(staff.clef) - Math.round((y - staff.top) / 5)
    const accidental = e.altKey ? -1 : e.ctrlKey ? 1 : undefined
    const p = clamp(pitchForStep(step, score.key(time).fifths, accidental), 0, 127)
    return { tick: clamp(time - clip.startTick, 0, Math.max(0, clip.lengthTicks - grid)), pitch: p }
  }
  function absoluteTick(clientX: number) {
    const pane = ref.current!
    const x = clientX - pane.getBoundingClientRect().left + pane.scrollLeft - prefixPx - 16
    const bar = strip.at(x / zoom)
    return scaleFor(bar).tickAt(x / zoom - strip.left(bar))
  }
  function start(e: PointerEvent, note: Head) {
    if (e.button !== 0 || u.edgePreview) return
    e.stopPropagation()
    focus()
    const here = score.note(note.id)
    if (!here) return
    if (e.ctrlKey || e.metaKey || (locked && e.shiftKey)) {
      e.preventDefault()
      choose(note.id, true)
      return
    }
    const shift = e.shiftKey
    const prior = u.noteSelection
    const selected = chosen.has(note.id)
    const ids = selected ? prior : [note.id]
    if (!shift) {
      if (!selected) choose(note.id, false)
      else listen(here.pitch)
    }
    if (locked) return
    const startX = e.clientX,
      startY = e.clientY
    const initial = shift ? 0 : absoluteTick(startX)
    const key = score.key(clip.startTick + here.tick)
    let dragged = false,
      previewed = false
    let lastPitch = 0,
      lastTime = 0
    function move(pointer: globalThis.PointerEvent) {
      if (!dragged) {
        if (Math.hypot(pointer.clientX - startX, pointer.clientY - startY) < 3) return
        dragged = true
        if (shift && !selected) choose(note.id, false)
      }
      const fixed = shift || pointer.shiftKey
      const { ticks, semitones } = scoreMotion(
        fixed ? 0 : absoluteTick(pointer.clientX) - initial,
        (startY - pointer.clientY) / zoom,
        grid,
        fixed,
        note.step,
        note.pitch,
        key.fifths,
      )
      if (ticks === lastTime && semitones === lastPitch) return
      lastTime = ticks
      lastPitch = semitones
      previewed = true
      moveNotes(semitones, ticks, ids, true)
    }
    drag(
      e,
      move,
      (pointer) => {
        move(pointer)
        if (previewed) u.commitPreview()
        else if (!dragged) {
          if (shift) choose(note.id, true)
          else if (ids.length > 1) pick([note.id])
        }
      },
      () => {
        if (previewed) u.cancel()
        if (dragged && shift && !selected) pick(prior)
      },
      ref.current ?? undefined,
    )
  }
  const actions: Actions = {
    selected: chosen,
    focus: leadNote?.id ?? score.ordered[0]?.id,
    choose,
    start,
    technique: (id) => score.note(id)?.technique,
  }
  const bars = Array.from({ length: to - from + 1 }, (_, i) => from + i)
  const tickForCursor = clamp(score.map.position(cursorTick).bar, score.first, score.last)
  return (
    <div className="score-editor">
      <div className="score-tools">
        <select
          aria-label="Score clef"
          value={mode}
          onChange={(e) => {
            const value = e.target.value as StaffMode
            setMode(value)
            remember('scoreClef', value)
          }}
        >
          <option value="auto">Auto clef</option>
          <option value="treble">Treble</option>
          <option value="bass">Bass</option>
          <option value="grand">Grand staff</option>
        </select>
        <label title="Changes only the printed and displayed rhythm">
          Display
          <select
            aria-label="Score display grid"
            value={grid}
            onChange={(e) => {
              setGrid(+e.target.value)
              remember('scoreGrid', +e.target.value)
            }}
          >
            {GRIDS.map(([ticks, name]) => (
              <option key={ticks} value={ticks}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <select
          aria-label="Score key signature"
          value={keyOption}
          disabled={locked}
          title={'Key from measure ' + activeBar}
          onChange={(e) => setKey(+e.target.value)}
        >
          {[majorNames, minorNames].map((list, i) => (
            <optgroup key={i} label={i ? 'Minor' : 'Major'}>
              {list.map((_, j) => (
                <option key={j} value={i * 15 + j}>
                  {keyName({ tick: 0, fifths: j - 7, minor: !!i })}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
        <Btn
          title="Preview score notes"
          active={preview}
          onClick={() => {
            setPreview(!preview)
            remember('scorePreview', !preview)
            release()
          }}
        >
          {preview ? <Volume2 /> : <VolumeX />}
        </Btn>
        <i className="divider" />
        <Btn title="Draw score notes" active={draw} disabled={locked} onClick={() => setDraw(!draw)}>
          <Pencil />
          Draw
        </Btn>
        <select aria-label="Score entry duration" value={length} onChange={(e) => setLength(+e.target.value)}>
          {lengths.map(([ticks, label]) => (
            <option key={ticks} value={ticks}>
              {label}
            </option>
          ))}
        </select>
        <Btn title="Dotted duration" active={dotted} onClick={() => setDotted(!dotted)}>
          Dot
        </Btn>
        <Btn
          title="Add score note"
          disabled={locked}
          onClick={() => {
            add()
            focus()
          }}
        >
          <Plus />
          Note
        </Btn>
        <Btn title="Turn selected notes into rests" disabled={!selected.length || locked} onClick={remove}>
          <Eraser />
          Rest
        </Btn>
        <Btn
          title="Tie matching score pitches"
          disabled={locked || !canTie}
          onClick={() => {
            let ids: string[] = []
            edit('Tie score notes', (part, notes) => {
              ids = tie(part, notes)
            })
            pick(ids)
          }}
        >
          Tie
        </Btn>
        <Btn title="Articulations" active={!!leadNote?.technique} onClick={() => u.open('articulations')}>
          Articulations
        </Btn>
        <span className="spacer" />
        <Btn title="Zoom score out" onClick={() => adjustZoom(1 / 1.2)}>
          <ZoomOut />
        </Btn>
        <Btn title="Zoom score in" onClick={() => adjustZoom(1.2)}>
          <ZoomIn />
        </Btn>
        <ScorePrint u={u} score={score} />
      </div>
      <div
        ref={ref}
        tabIndex={0}
        className={'score-scroll' + (draw ? ' draw' : '')}
        role="region"
        aria-label="Editable score"
        onScroll={(e) => setScroll(e.currentTarget.scrollLeft)}
        onKeyDown={keysDown}
      >
        <div className="score-paper" style={{ width: prefixPx + strip.width * zoom, height: paperH }}>
          <svg
            aria-hidden="true"
            style={{ width: prefixPx, height: paperH }}
            viewBox={'0 0 ' + prefix + ' ' + score.height}
            className="score-music score-prefix"
          >
            <Prefix score={score} bar={first} width={prefix} prepared={strip.signature(scroll / zoom)} />
          </svg>
          {bars.map((bar) => (
            <svg
              className="score-music score-bar"
              key={bar}
              style={{
                left: prefixPx + strip.left(bar) * zoom,
                width: scaleFor(bar).width * zoom,
                height: paperH,
              }}
              viewBox={'0 0 ' + scaleFor(bar).width + ' ' + score.height}
              onPointerDown={(e) => {
                if (e.button !== 0 || (e.target as Element).closest('.score-head')) return
                focus()
                const point = position(e, bar)
                if (draw) add(point.tick, point.pitch)
                else {
                  setPitch(point.pitch)
                  setCursor(point.tick)
                  pick([])
                  u.seekVisible(u.map.tickToFrame(clip.startTick + point.tick))
                }
              }}
              onDoubleClick={(e) => {
                if (draw || (e.target as Element).closest('.score-head')) return
                const point = position(e, bar)
                add(point.tick, point.pitch)
              }}
            >
              <Bar
                score={score}
                number={bar}
                width={width}
                first={bar === pageStart}
                actions={actions}
                prepared={scaleFor(bar)}
              />
              {bar === tickForCursor && (
                <line
                  className="score-cursor"
                  x1={withinBar(bar, cursorTick)}
                  x2={withinBar(bar, cursorTick)}
                  y1={score.staves[0].top - 15}
                  y2={score.staves.at(-1)!.top + 55}
                />
              )}
            </svg>
          ))}
          <div className="score-playhead" ref={head} />
        </div>
      </div>
      <div className="score-tools score-details">
        <label>
          Bar <Num label="Score measure" min={score.first} max={score.last} value={activeBar} onSet={jump} />
        </label>
        <small>of {score.last.toLocaleString()}</small>
        {pageStart > score.first && (
          <Btn title="Previous measure page" onClick={() => jump(pageStart - 1)}>
            Previous page
          </Btn>
        )}
        {pageEnd < score.last && (
          <Btn title="Next measure page" onClick={() => jump(pageEnd + 1)}>
            Next page
          </Btn>
        )}
        <Btn title="Previous score note" disabled={!score.ordered.length} onClick={() => navigate(-1)}>
          <ChevronLeft />
        </Btn>
        <Btn title="Next score note" disabled={!score.ordered.length} onClick={() => navigate(1)}>
          <ChevronRight />
        </Btn>
        <span className="score-pitch">{spell(leadNote?.pitch ?? pitch, key.fifths).name}</span>
        {unisons && (
          <Btn
            title="Select next unison"
            onClick={() => {
              choose(unisons[(unisons.indexOf(leadNote.id) + 1) % unisons.length], false)
              focus()
            }}
          >
            Unison {unisons.indexOf(leadNote.id) + 1}/{unisons.length} · Ch {(leadNote.channel ?? 0) + 1}
          </Btn>
        )}
        <label>
          Pitch{' '}
          <Num
            label="Score pitch"
            min={0}
            max={127}
            value={leadNote?.pitch ?? pitch}
            onSet={(value) => {
              if (leadNote) moveNotes(value - leadNote.pitch, 0)
              setPitch(value)
              listen(value)
            }}
          />
        </label>
        <label>
          Tick{' '}
          <Num
            label="Score note tick"
            min={0}
            max={clip.lengthTicks}
            step={0.001}
            digits={5}
            value={leadNote?.tick ?? entryTick}
            onSet={(n) => {
              if (leadNote) moveNotes(0, n - leadNote.tick)
              else setCursor(n)
            }}
          />
        </label>
        {leadNote && (
          <label>
            Length{' '}
            <Num
              label="Score note length"
              min={0.001}
              max={clip.lengthTicks}
              step={0.001}
              digits={5}
              value={leadNote.duration}
              onSet={(n) =>
                edit('Change note length', (part, notes) => {
                  for (const note of notes) note.duration = Math.min(n, part.lengthTicks - note.tick)
                })
              }
            />
          </label>
        )}
        <label>
          Velocity{' '}
          <Num
            label="Score note velocity"
            min={1}
            max={127}
            value={leadNote?.velocity ?? velocity}
            onSet={(n) => {
              setVelocity(n)
              if (leadNote)
                edit('Score velocity', (_, notes) => {
                  for (const note of notes) note.velocity = n
                })
            }}
          />
        </label>
        {leadNote && (
          <Btn title="Delete score notes" disabled={locked} onClick={remove}>
            <Trash2 />
          </Btn>
        )}
        <small role="status">
          {stretching
            ? u.sourceClip === clip
              ? 'Score updates on release'
              : 'Stretch preview'
            : squeezed
              ? 'Very dense measure · Choose a coarser display grid'
              : locked
                ? 'Read-only'
                : selected.length
                  ? selected.length + ' selected · Ctrl-click toggles · Shift-drag changes pitch'
                  : 'Double-click to add · Display grid preserves MIDI timing'}
        </small>
      </div>
    </div>
  )
}
