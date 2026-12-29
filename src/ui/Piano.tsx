import { adjacentNote, noteMotion } from '../note-motion'
import { composePart, distributePart, noteKey, partOf, pianoParts, type Part } from '../parts'
import { useTouchKeys } from './keys'
import { ChordLane } from '../harmony/ChordLane'
import { Expression } from './Expression'
import { Patterns } from './Alternates'
import { download } from '../session'
import { cleanName } from '../domain'
import { writeMidi } from '../smf'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, Copy, KeyboardMusic, Music2, Plus, Scissors, Trash2 } from 'lucide-react'
import { clamp, findClip, snaps } from '../domain'
import { drumPads } from '../engine/instruments'
import { isDrumKit } from '../library/drum-map'
import { PPQ, type MidiClip, type Note } from '../model'
import {
  arpeggiate,
  chords,
  createNotes,
  duplicateNotes,
  inScale,
  keys,
  names,
  noteName,
  quantize,
  randomize,
  repeatNotes,
  scales,
  snapPitch,
  tie,
} from '../notes'
import { Btn, color, drag, Num, type Props, useSize } from './common'

const noteRows = Array.from({ length: 128 }, (_, i) => 127 - i)
const drumRows = drumPads.map((p) => p.pitch)
const keyWidth = 74
const gridSteps = snaps.slice(1)
function drumName(pitch: number) {
  return drumPads.find((d) => d.pitch === pitch)?.name ?? noteName(pitch)
}

export function Piano({ u }: Props) {
  const [together, setTogether] = useState(true)
  const pointed = u.selected.length ? undefined : u.sourceClip?.id
  const parts = useMemo(
    () => pianoParts(u.arrangement, pointed ? [pointed] : u.selected),
    [u.arrangement, u.selected, pointed],
  )
  const source = parts[0]
  if (!source)
    return (
      <div className="padded">
        <p>Select a note clip, or start a new instrument part.</p>
        <div className="flex">
          <Btn title="New instrument part" onClick={() => u.addTrack('instrument')}>
            <Plus />
            Instrument
          </Btn>
          {u.track?.kind === 'instrument' && (
            <Btn title="Add note clip" onClick={() => u.addMidi(u.trackId)}>
              <Music2 />
              Note clip
            </Btn>
          )}
        </div>
      </div>
    )
  const joint = together && parts.length > 1
  const key = joint
    ? parts
        .map((part) => part.clip.id)
        .sort()
        .join('/')
    : source.clip.id
  return <Roll key={key} u={u} parts={parts} joint={joint} toggle={() => setTogether(!together)} />
}

function Roll({ u, parts, joint, toggle }: Props & { parts: Part[]; joint: boolean; toggle: () => void }) {
  const { ref, w } = useSize<HTMLDivElement>()
  const source = parts[0].clip,
    t = parts[0].track
  const multi = useMemo(() => (joint ? composePart(parts) : undefined), [joint, parts])
  const c = multi?.combined ?? source
  const begin = multi?.offset ?? 0,
    end = begin + source.lengthTicks
  const [picked, setLocalPicked] = useState<string[]>(() =>
    joint ? u.noteSelection.map((k) => noteKey(source.id, k)) : u.noteSelection,
  )
  const selectedKeys = useMemo(() => new Set(picked), [picked])
  let conversions = new Map<string, string>()
  let pendingSelection: string[] | undefined
  let editing = false
  const setPicked = (ids: string[]) => {
    if (editing && multi) {
      pendingSelection = ids
      return
    }
    const keys = joint ? ids.map((k) => conversions.get(k) ?? k) : ids
    u.noteSelection = joint
      ? keys.filter((k) => k.startsWith(source.id + '/')).map((k) => k.slice(source.id.length + 1))
      : keys
    setLocalPicked(keys)
  }
  const [tool, setTool] = useState<'draw' | 'select' | 'erase'>('draw')
  const [marquee, setMarquee] = useState<{ x: number; y: number; w: number; h: number }>()
  const [step, setStep] = useState(PPQ / 4)
  const [chord, setChord] = useState('Single')
  const [root, setRoot] = useState(0),
    [scale, setScale] = useState('Chromatic')
  const [velocity, setVelocity] = useState(96),
    [strength, setStrength] = useState(100),
    [swing, setSwing] = useState(0)
  const [zoom, setZoom] = useState(1)
  const [typing, setTyping] = useState(false),
    [enter, setEnter] = useState(false)
  const [channel, setChannel] = useState(0)
  const [cc, setCC] = useState(-99)
  const [drum, setDrum] = useState(() => t.instrument?.type === 'drums' || isDrumKit(t.instrument))
  const [ghost, setGhost] = useState(true)
  const [first, setFirst] = useState(0)
  const [cursor, setCursor] = useState(begin)
  useEffect(() => {
    setCursor(begin)
  }, [begin, source.id])
  const [scrollY, setScrollY] = useState(0)
  const [editor, setEditor] = useState(false)
  const held = useRef(new Map<number, { preview: boolean; timer?: number }>())
  const touch = useTouchKeys(u, t.id, velocity, channel)
  const rows = drum ? drumRows : noteRows
  const rowH = drum ? 24 : 18
  const available = Math.max(80, w - keyWidth - 30)
  const span = Math.min(c.lengthTicks, PPQ * 32) / zoom
  const scaleX = available / Math.max(1, span)
  const origin = clamp(first, 0, Math.max(0, c.lengthTicks - span))
  const right = origin + span
  const firstNote = c.notes.find((n) => n.id === picked[0])
  const enoughTicks = Math.max(1, Math.min(step, c.lengthTicks))
  const x = (tick: number) => (tick - origin) * scaleX
  const y = (pitch: number) => rows.indexOf(pitch) * rowH
  const playRef = useRef<HTMLDivElement>(null)
  const drumRef = useRef(drum)
  const targetPitch = useRef(c.notes[0]?.pitch ?? 60)
  const focusGrid = () => ref.current?.focus({ preventScroll: true })
  useLayoutEffect(() => {
    const el = ref.current
    if (el) {
      el.scrollTop = drum ? 0 : Math.max(0, (127 - targetPitch.current) * rowH - el.clientHeight / 2)
      setScrollY(el.scrollTop)
    }
    drumRef.current = drum
  }, [ref, drum, rowH])
  useEffect(() => {
    let raf = 0,
      last = -1
    function move() {
      const frame = u.cursor()
      if (frame !== last && playRef.current) {
        last = frame
        const p = (u.map.frameToTick(frame) - c.startTick - origin) * scaleX
        playRef.current.style.display = p >= 0 && p < available ? 'block' : 'none'
        playRef.current.style.transform = 'translateX(' + p + 'px)'
      }
      raf = requestAnimationFrame(move)
    }
    move()
    return () => cancelAnimationFrame(raf)
  }, [u, c.startTick, origin, scaleX, available])
  function change(label: string, fn: (clip: MidiClip, chosen: Note[]) => void, preview = false) {
    if (t.locked && !joint) {
      u.warn('Unlock the track to edit its notes.')
      return
    }
    const op = preview ? u.preview : u.edit
    editing = true
    op(label, (s) => {
      if (multi) {
        const view = composePart(pianoParts(s, u.selected, source.id))
        const a = view.combined
        fn(
          a,
          a.notes.filter((n) => selectedKeys.has(n.id)),
        )
        conversions = distributePart(view)
      } else {
        const a = findClip(s, c.id)?.clip
        if (a?.kind === 'midi')
          fn(
            a,
            a.notes.filter((n) => selectedKeys.has(n.id)),
          )
      }
    })
    editing = false
    if (pendingSelection) {
      const ids = pendingSelection
      pendingSelection = undefined
      setPicked(ids)
    }
  }
  function release(p: number) {
    const current = held.current.get(p)
    if (!current) return
    window.clearTimeout(current.timer)
    held.current.delete(p)
    u.midi.keyboard(t.id, p, 0, channel, current.preview ? 'preview' : 'typing')
  }
  async function audition(p: number, duration?: number) {
    const active = held.current.get(p)
    if (active && !active.preview) return
    if (active) release(p)
    const key: { preview: boolean; timer?: number } = { preview: !!duration }
    held.current.set(p, key)
    // Remember a typing gesture at key-down, even during cold audio startup.
    // Timed piano-roll previews do not belong to the player's performance.
    if (!duration)
      u.midi.phrase.receive('typing', t.id, { kind: 'note', pitch: p, velocity, channel }, performance.now())
    if (!globalThis.AudioContext) return
    try {
      await u.transport.resume()
      if (held.current.get(p) !== key) return
      u.midi.keyboard(t.id, p, velocity, channel, 'preview')
      if (duration)
        key.timer = window.setTimeout(() => {
          if (held.current.get(p) === key) release(p)
        }, duration)
    } catch (e) {
      u.warn(e)
    }
  }
  const enterNote = (pitch: number, time: number, gate = step) => {
    let ids: string[] = []
    const start = clamp(time, begin, Math.max(begin, end - enoughTicks))
    change('Draw notes', (a) => {
      ids = createNotes(a, start, pitch, gate, velocity, drum ? 'Single' : chord, channel)
    })
    setPicked(ids)
    setCursor(start + step >= end ? begin : start + step)
    return ids
  }
  function playKey(p: number) {
    if (enter) enterNote(p, cursor)
    void audition(p)
  }
  const playFunc = useRef(playKey)
  playFunc.current = playKey
  useEffect(() => {
    const set = held.current
    function down(e: KeyboardEvent) {
      if (
        !u.panel &&
        !e.isComposing &&
        !e.getModifierState('AltGraph') &&
        (e.ctrlKey || e.metaKey) &&
        e.altKey &&
        !e.shiftKey &&
        e.key.toLowerCase() === 'k' &&
        !(e.target as Element)?.closest('input,textarea,select,[contenteditable=true]')
      ) {
        e.preventDefault()
        e.stopPropagation()
        if (!e.repeat) setTyping((v) => !v)
        return
      }
      if (
        !typing ||
        u.panel ||
        e.ctrlKey ||
        e.altKey ||
        e.metaKey ||
        (e.target as Element)?.closest('input,textarea,select')
      )
        return
      const i = keys.indexOf(e.key.toLowerCase())
      if (i < 0) return
      e.preventDefault()
      e.stopPropagation()
      if (!e.repeat) playFunc.current(drum ? drumRows[i % drumRows.length] : 60 + i)
    }
    function up(e: KeyboardEvent) {
      const i = keys.indexOf(e.key.toLowerCase())
      if (i >= 0 && typing) {
        const p = drum ? drumRows[i % drumRows.length] : 60 + i
        if (!set.get(p)?.preview) release(p)
      }
    }
    function panic() {
      for (const p of set.keys()) release(p)
      set.clear()
      u.transport.panic()
    }
    window.addEventListener('keydown', down, true)
    window.addEventListener('keyup', up, true)
    window.addEventListener('blur', panic)
    return () => {
      window.removeEventListener('keydown', down, true)
      window.removeEventListener('keyup', up, true)
      window.removeEventListener('blur', panic)
      panic()
    }
  }, [u, t.id, typing, drum, channel])
  function remove() {
    change('Delete notes', (a) => {
      a.notes = a.notes.filter((n) => !picked.includes(n.id))
    })
    setPicked([])
  }
  function shift(dp: number, dt = 0) {
    change('Move notes', (a, chosen) => {
      for (const n of chosen) {
        n.pitch = clamp(n.pitch + dp, 0, 127)
        n.tick = clamp(n.tick + dt, 0, a.lengthTicks - n.duration)
      }
    })
  }
  function duplicate() {
    let next: string[] = []
    change('Duplicate notes', (a, list) => {
      next = duplicateNotes(a, list, step)
    })
    if (next.length) setPicked(next)
  }
  const rowStart = Math.max(0, Math.floor(scrollY / rowH) - 3)
  const lastRow = Math.min(
    rows.length,
    rowStart + Math.max(20, Math.ceil((ref.current?.clientHeight ?? 600) / rowH) + 6),
  )
  const noteGrid = useRef<HTMLDivElement>(null)
  function tickAt(clientX: number) {
    const xx = clientX - noteGrid.current!.getBoundingClientRect().left
    return clamp(Math.floor((origin + xx / scaleX) / step) * step, 0, c.lengthTicks - enoughTicks)
  }
  function pitchAt(clientY: number) {
    const yy = clientY - noteGrid.current!.getBoundingClientRect().top
    const pitch = rows[clamp(Math.floor(yy / rowH), 0, rows.length - 1)]
    return drum ? pitch : snapPitch(pitch, root, scale)
  }
  const visible = (n: Note) => n.tick + n.duration > origin && n.tick < right && rows.includes(n.pitch)
  const rollLabels = Array.from(
    { length: Math.ceil(span / PPQ) + 1 },
    (_, i) => Math.floor(origin / PPQ + i) * PPQ,
  )
  return (
    <div className="piano" style={color(t.color)}>
      <div className="piano-tools">
        {parts.length > 1 ? (
          <>
            <Btn title="Edit selected parts together" active={joint} onClick={toggle}>
              {parts.length} parts
            </Btn>
            <select
              aria-label="Writing part"
              value={source.id}
              onChange={(e) => {
                const next = parts.find((p) => p.clip.id === e.target.value)!
                u.trackId = next.track.id
                u.selected = [next.clip.id, ...u.selected.filter((k) => k !== next.clip.id)]
                u.noteSelection = []
                setLocalPicked([])
                u.notify()
              }}
            >
              {parts.map(({ track, clip }) => (
                <option key={clip.id} value={clip.id}>
                  {track.name} · {clip.name} · {Math.round(clip.startTick)} ticks
                </option>
              ))}
            </select>
          </>
        ) : (
          <strong>{c.name}</strong>
        )}
        <Btn title="Open instrument" onClick={() => u.open('instruments')}>
          Instrument
        </Btn>
        <Patterns u={u} c={source} clear={() => setPicked([])} />
        <select
          aria-label="Grid mode"
          value={drum ? 'drum' : 'piano'}
          onChange={(e) => setDrum(e.target.value === 'drum')}
        >
          <option value="piano">Piano roll</option>
          <option value="drum">Drum grid</option>
        </select>
        <select
          aria-label="Note editing tool"
          value={tool}
          onChange={(e) => {
            setTool(e.target.value as typeof tool)
            focusGrid()
          }}
          title="Note tool · D draw · W select · E erase"
        >
          <option value="draw">Draw</option>
          <option value="select">Select</option>
          <option value="erase">Erase</option>
        </select>
        <select aria-label="Note grid" value={step} onChange={(e) => setStep(+e.target.value)}>
          {gridSteps.map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
        <label>
          Velocity{' '}
          <Num
            label="Note velocity"
            min={1}
            max={127}
            value={firstNote?.velocity ?? velocity}
            onSet={(n) => {
              setVelocity(n)
              if (firstNote)
                change('Note velocity', (_, chosen) => {
                  for (const v of chosen) v.velocity = n
                })
            }}
          />
        </label>
        <Btn
          title="Typing piano (Ctrl+Alt+K · A to semicolon)"
          aria-label="Typing piano"
          active={typing}
          onClick={() => setTyping(!typing)}
        >
          <KeyboardMusic />
        </Btn>
        <Btn
          title={u.midi.recording ? 'Stop MIDI' : 'Record MIDI'}
          className="arm"
          active={u.midi.recording}
          onClick={u.midi.toggle}
        >
          {u.midi.recording ? 'Stop MIDI' : 'Record MIDI'}
        </Btn>
        <Btn
          title="Step input"
          active={enter}
          onClick={() => {
            setEnter(!enter)
            if (!enter) setTyping(true)
          }}
        >
          Step
        </Btn>
        <Btn title="Add note at cursor" onClick={() => enterNote(drum ? 36 : 60, cursor)}>
          <Plus />
          Note
        </Btn>
        <Btn title="Select all notes" onClick={() => setPicked(c.notes.map((n) => n.id))}>
          All
        </Btn>
        <Btn
          title="Quantize notes"
          onClick={() =>
            change('Quantize', (a, list) =>
              quantize(list.length ? list : a.notes, step, strength / 100, swing / 100, a.lengthTicks),
            )
          }
        >
          Quantize
        </Btn>
        <Btn title="More note tools" active={editor} onClick={() => setEditor(!editor)}>
          Tools
        </Btn>
        <Btn title="Grooves and note chain" active={!!source.noteChain} onClick={() => u.open('groove')}>
          Grooves
        </Btn>
        <Btn
          title="Chords and harmony"
          active={!!source.harmony && source.harmony.mode !== 'fixed'}
          onClick={() => u.open('harmony')}
        >
          Chords
        </Btn>
        <Btn title="Articulations" active={!!firstNote?.technique} onClick={() => u.open('articulations')}>
          Articulations
        </Btn>
        <Btn title="Duplicate selected notes" disabled={!firstNote} onClick={duplicate}>
          <Copy />
        </Btn>
        <Btn title="Delete notes" disabled={!firstNote} onClick={remove}>
          <Trash2 />
        </Btn>
        <Btn title="MIDI devices" onClick={() => u.open('midi')}>
          MIDI
        </Btn>
        <Btn
          title="Export MIDI"
          onClick={() =>
            void u.run(() => download(writeMidi(u.arrangement), cleanName(u.song.name) + '.mid'))
          }
        >
          MIDI ↓
        </Btn>
        <label>
          Zoom{' '}
          <input
            type="range"
            aria-label="Piano roll zoom"
            min={1}
            max={8}
            step={0.25}
            value={zoom}
            onChange={(e) => setZoom(+e.target.value)}
          />
        </label>
      </div>
      {editor && (
        <div className="piano-tools extras">
          {!drum && (
            <>
              <select aria-label="Scale root" value={root} onChange={(e) => setRoot(+e.target.value)}>
                {names.map((n, i) => (
                  <option key={n} value={i}>
                    {n}
                  </option>
                ))}
              </select>
              <select aria-label="Snap to scale" value={scale} onChange={(e) => setScale(e.target.value)}>
                {Object.keys(scales).map((n) => (
                  <option key={n}>{n}</option>
                ))}
              </select>
              <select aria-label="Chord entry" value={chord} onChange={(e) => setChord(e.target.value)}>
                {Object.keys(chords).map((n) => (
                  <option key={n} value={n}>
                    {n === 'Single' ? 'Single note' : n + ' chord'}
                  </option>
                ))}
              </select>
              <Btn title="Ghost notes" active={ghost} onClick={() => setGhost(!ghost)}>
                Ghost
              </Btn>
            </>
          )}
          <label>
            Ch{' '}
            <Num
              label="Note channel"
              min={1}
              max={16}
              value={(firstNote?.channel ?? channel) + 1}
              onSet={(v) => {
                setChannel(v - 1)
                change('Note channel', (_, ns) => {
                  for (const n of ns) n.channel = v - 1
                })
              }}
            />
          </label>
          <label>
            Strength <Num label="Quantize strength" min={0} max={100} value={strength} onSet={setStrength} />%
          </label>
          <label>
            Swing <Num label="Swing" min={-50} max={50} value={swing} onSet={setSwing} />%
          </label>
          <Btn
            title="Humanize notes"
            onClick={() =>
              change('Humanize', (a, ns) =>
                randomize(ns.length ? ns : a.notes, 137, Math.min(18, step / 8), 8, a.lengthTicks),
              )
            }
          >
            Humanize
          </Btn>
          <Btn title="Transpose down" onClick={() => shift(-1)} disabled={!firstNote}>
            <ArrowDown />
          </Btn>
          <Btn title="Transpose up" onClick={() => shift(1)} disabled={!firstNote}>
            <ArrowUp />
          </Btn>
          <Btn
            title="Split notes in half"
            onClick={() => change('Split notes', (a, ns) => setPicked(repeatNotes(a, ns)))}
            disabled={!firstNote}
          >
            <Scissors />
          </Btn>
          <Btn
            title="Ratchet four hits"
            onClick={() => change('Repeat notes', (a, ns) => setPicked(repeatNotes(a, ns, 4)))}
            disabled={!firstNote}
          >
            ×4
          </Btn>
          <Btn
            title="Tie matching pitches"
            onClick={() =>
              change('Tie pitches', (a, ns) => {
                const keys = new Set(ns.map(partOf))
                setPicked(
                  [...keys].flatMap((key) =>
                    tie(
                      a,
                      ns.filter((n) => partOf(n) === key),
                    ),
                  ),
                )
              })
            }
            disabled={!firstNote}
          >
            Tie
          </Btn>
          <Btn
            title="Arpeggiate selection"
            onClick={() =>
              change('Arpeggiate', (a, ns) => {
                const keys = new Set(ns.map(partOf))
                setPicked(
                  [...keys].flatMap((key) =>
                    arpeggiate(
                      a,
                      ns.filter((n) => partOf(n) === key),
                      step,
                    ),
                  ),
                )
              })
            }
            disabled={!firstNote}
          >
            Arp
          </Btn>
          {firstNote && (
            <>
              <label>
                Chance{' '}
                <Num
                  label="Probability percent"
                  min={0}
                  max={100}
                  value={(firstNote.probability ?? 1) * 100}
                  onSet={(v) =>
                    change('Note probability', (_, ns) => {
                      for (const n of ns) n.probability = v / 100
                    })
                  }
                />
                %
              </label>
              <label>
                Length{' '}
                <Num
                  label="Note length in ticks"
                  value={firstNote.duration}
                  min={1}
                  onSet={(v) =>
                    change('Note length', (a, ns) => {
                      for (const n of ns) n.duration = Math.min(a.lengthTicks - n.tick, v)
                    })
                  }
                />
              </label>
            </>
          )}
        </div>
      )}
      <div
        className="piano-ruler"
        style={{ marginLeft: keyWidth, width: available }}
        onPointerDown={(e) => {
          const tick = tickAt(e.clientX)
          setCursor(tick)
          u.seekVisible(u.map.tickToFrame(c.startTick + tick))
        }}
      >
        {rollLabels.map((t) => {
          const pos = u.meter.position(c.startTick + t)
          return (
            <span key={t} style={{ left: x(t) }}>
              {pos.bar}.{pos.beat}
            </span>
          )
        })}
        {multi && (
          <b className="writing-span" style={{ left: x(begin), width: source.lengthTicks * scaleX }} />
        )}
        <i style={{ left: x(cursor) }} />
      </div>
      <ChordLane
        u={u}
        head={keyWidth}
        width={available}
        roll={{ startTick: c.startTick + origin, scale: scaleX }}
      />
      <div
        className="roll-area"
        ref={ref}
        aria-label="Piano roll"
        aria-description="Tab or Shift Tab to navigate selected notes. Escape clears selection. D draws, W selects and E erases. Shift-drag to change pitch only. Alt-drag to copy."
        tabIndex={0}
        onScroll={(e) => setScrollY(e.currentTarget.scrollTop)}
        onKeyDown={(e) => {
          if ((e.target as Element).closest('input,select')) return
          const key = e.key.toLowerCase()
          if (key === 'tab' && !e.ctrlKey && !e.metaKey && !e.altKey && firstNote) {
            const next = adjacentNote(c, firstNote.id, e.shiftKey ? -1 : 1, rows)
            if (!next) return
            e.preventDefault()
            e.stopPropagation()
            setPicked([next.id])
            setCursor(next.tick)
            if (next.tick < origin || next.tick >= right)
              setFirst(clamp(next.tick - span * 0.25, 0, Math.max(0, c.lengthTicks - span)))
            const area = ref.current!
            if (y(next.pitch) < area.scrollTop || y(next.pitch) + rowH > area.scrollTop + area.clientHeight)
              area.scrollTop = Math.max(0, y(next.pitch) - area.clientHeight * 0.5)
            requestAnimationFrame(() => {
              if (!noteGrid.current || !ref.current?.contains(document.activeElement)) return
              const match = Array.from(
                noteGrid.current.querySelectorAll<HTMLButtonElement>('button.note'),
              ).find((el) => el.dataset.note === next.id)
              match?.focus({ preventScroll: true })
            })
            return
          }
          if ((e.ctrlKey || e.metaKey) && e.shiftKey && key === 'a') return
          const action: Record<string, () => void> = {
            delete: remove,
            backspace: remove,
            arrowup: () => shift(1),
            arrowdown: () => shift(-1),
            arrowleft: () => shift(0, -step),
            arrowright: () => shift(0, step),
          }
          if (e.ctrlKey || e.metaKey) {
            action.d = duplicate
            action.a = () => setPicked(c.notes.map((n) => n.id))
          } else if (!e.altKey && !typing && !e.shiftKey) {
            action.d = () => setTool('draw')
            action.w = () => setTool('select')
            action.e = () => setTool('erase')
          }
          if (picked.length)
            action.escape = () => {
              setPicked([])
              focusGrid()
            }
          if (Object.hasOwn(action, key)) {
            e.preventDefault()
            e.stopPropagation()
            action[key]()
          }
        }}
      >
        <div
          className="roll-grid"
          data-tool={tool}
          ref={noteGrid}
          style={{ marginLeft: keyWidth, height: rows.length * rowH, width: available }}
          onPointerDown={(e) => {
            if (e.button !== 0) return
            focusGrid()
            const tick = tickAt(e.clientX),
              pitch = pitchAt(e.clientY)
            if (tool === 'erase' && !e.shiftKey) {
              e.preventDefault()
              return
            }
            if (e.shiftKey || tool === 'select') {
              const additive = e.ctrlKey || e.metaKey,
                initial = picked.slice()
              const r = e.currentTarget.getBoundingClientRect()
              if (!additive) setPicked([])
              drag(
                e,
                (m) => {
                  const end = tickAt(m.clientX),
                    p = pitchAt(m.clientY)
                  const ids = c.notes
                    .filter(
                      (n) =>
                        n.tick >= Math.min(tick, end) &&
                        n.tick <= Math.max(tick, end) &&
                        n.pitch >= Math.min(pitch, p) &&
                        n.pitch <= Math.max(pitch, p),
                    )
                    .map((n) => n.id)
                  setPicked(additive ? [...new Set([...initial, ...ids])] : ids)
                  setMarquee({
                    x: Math.min(e.clientX, m.clientX) - r.left,
                    y: Math.min(e.clientY, m.clientY) - r.top,
                    w: Math.abs(e.clientX - m.clientX),
                    h: Math.abs(e.clientY - m.clientY),
                  })
                },
                () => setMarquee(undefined),
                () => {
                  setMarquee(undefined)
                  setPicked(initial)
                },
              )
              return
            }
            if (tick < begin || tick >= end) {
              u.alert('Choose the part covering this time in Writing part.')
              return
            }
            if (t.locked) {
              u.warn('Unlock this track to draw notes.')
              return
            }
            const drawing: MidiClip = { ...c, notes: [], lengthTicks: end }
            const ids = createNotes(drawing, tick, pitch, step, velocity, drum ? 'Single' : chord, channel)
            const place = (length: number) => {
              change(
                'Draw notes',
                (a) => {
                  for (const n of drawing.notes)
                    a.notes.push({ ...n, duration: Math.min(end - tick, Math.max(1, length)) })
                },
                true,
              )
              setPicked(ids)
            }
            place(step)
            void audition(pitch, 135)
            drag(
              e,
              (m) => place(tickAt(m.clientX) + step - tick),
              () => {
                u.commitPreview()
                setCursor(tick + step >= end ? begin : tick + step)
              },
              () => {
                u.cancel()
                setPicked(picked)
              },
            )
          }}
        >
          {rows.slice(rowStart, lastRow).map((p) => (
            <div
              key={p}
              className={
                'key-row' +
                (names[p % 12].includes('♯') ? ' black' : '') +
                (!drum && !inScale(p, root, scale) ? ' outside' : '')
              }
              style={{ top: y(p), height: rowH }}
            >
              <button
                className="piano-key"
                aria-label={'Play ' + (drum ? drumName(p) : noteName(p))}
                onPointerDown={(e) => {
                  e.stopPropagation()
                  e.preventDefault()
                  e.currentTarget.setPointerCapture(e.pointerId)
                  if (enter) enterNote(p, cursor)
                  if (globalThis.AudioContext) touch.press(p)
                }}
                onPointerUp={() => touch.release(p)}
                onPointerCancel={() => touch.release(p, true)}
                onLostPointerCapture={() => touch.release(p)}
                onClick={(e) => {
                  if (!e.detail) {
                    if (enter) enterNote(p, cursor)
                    if (globalThis.AudioContext) touch.trigger(p)
                  }
                }}
              >
                {drum ? drumName(p) : noteName(p)}
              </button>
            </div>
          ))}
          <div
            className="roll-gridlines"
            style={{
              backgroundSize: step * scaleX + 'px 100%, ' + PPQ * scaleX + 'px 100%',
              backgroundPosition: -origin * scaleX + 'px 0',
            }}
          />
          {ghost &&
            u.arrangement.tracks
              .flatMap((tr) => tr.clips)
              .flatMap((g) =>
                g.kind === 'midi' &&
                g.id !== c.id &&
                !multi?.table.has(g.id) &&
                g.startTick <= c.startTick + right &&
                g.startTick + g.lengthTicks >= c.startTick + origin
                  ? g.notes.map((n) => {
                      const tick = n.tick + g.startTick - c.startTick
                      return tick > right || tick + n.duration < origin || y(n.pitch) < 0 ? null : (
                        <i
                          key={g.id + n.id}
                          className="ghost-note"
                          style={{
                            left: x(tick),
                            top: y(n.pitch) + 2,
                            width: n.duration * scaleX,
                            height: rowH - 4,
                          }}
                        />
                      )
                    })
                  : [],
              )}
          {c.notes.filter(visible).map((n) => (
            <button
              key={n.id}
              data-note={n.id}
              data-technique={n.technique}
              aria-pressed={selectedKeys.has(n.id)}
              className={'note' + (selectedKeys.has(n.id) ? ' chosen' : '')}
              title={
                noteName(n.pitch) +
                (n.technique ? ' · ' + n.technique : '') +
                ' · tick ' +
                n.tick +
                ' · velocity ' +
                n.velocity +
                (multi ? ' · ' + multi.table.get(partOf(n)!)?.track.name : '')
              }
              aria-label={
                noteName(n.pitch) +
                (n.technique ? ' · ' + n.technique : '') +
                ' note, tick ' +
                Math.round(n.tick) +
                ', velocity ' +
                n.velocity +
                (multi ? ', ' + multi.table.get(partOf(n)!)?.track.name : '')
              }
              style={{
                ...(multi ? color(multi.table.get(partOf(n)!)!.track.color) : {}),
                top: y(n.pitch) + 1,
                left: x(n.tick),
                width: Math.max(3, n.duration * scaleX - 1),
                height: rowH - 2,
                opacity: 0.5 + n.velocity / 254,
              }}
              onPointerDown={(e) => {
                if (e.button !== 0) return
                focusGrid()
                if (tool === 'erase') {
                  if (t.locked && !joint) {
                    e.preventDefault()
                    e.stopPropagation()
                    u.warn('Unlock this track to erase notes.')
                    return
                  }
                  const erased = new Set<string>()
                  function erase(key: string) {
                    if (erased.has(key)) return
                    erased.add(key)
                    change(
                      'Erase notes',
                      (a) => {
                        a.notes = a.notes.filter((v) => !erased.has(v.id))
                      },
                      true,
                    )
                  }
                  const area = ref.current!
                  drag(
                    e,
                    (m) => {
                      const el = document
                        .elementFromPoint(m.clientX, m.clientY)
                        ?.closest<HTMLElement>('[data-note]')
                      if (el?.dataset.note && area.contains(el)) erase(el.dataset.note)
                    },
                    () => {
                      u.commitPreview()
                      setPicked(picked.filter((k) => !erased.has(k)))
                    },
                    u.cancel,
                    area,
                  )
                  erase(n.id)
                  return
                }
                const toggle = e.shiftKey || e.ctrlKey || e.metaKey
                const active = picked.includes(n.id)
                const ids = active ? picked : [n.id]
                const resize = !!(e.target as HTMLElement).dataset.resize
                const copying = e.altKey && !resize
                if (!joint && t.locked) {
                  e.preventDefault()
                  e.stopPropagation()
                  setPicked(ids)
                  u.warn('Unlock the track to edit notes.')
                  return
                }
                let moveNotes: ReturnType<typeof noteMotion>
                try {
                  moveNotes = noteMotion(c, ids, rows, multi?.table, copying)
                } catch (error) {
                  e.preventDefault()
                  e.stopPropagation()
                  u.warn(error)
                  return
                }
                setPicked(ids)
                const owner = multi?.table.get(partOf(n)!)?.track
                if (owner && owner.id !== t.id && globalThis.AudioContext)
                  void u.run(async () => {
                    await u.transport.resume()
                    u.transport.note(owner.id, n.pitch, n.velocity, n.channel)
                    window.setTimeout(() => u.transport.note(owner.id, n.pitch, 0, n.channel), 125)
                  })
                else void audition(n.pitch, 125)
                const left = e.clientX,
                  top = e.clientY,
                  original = picked
                let moved = false
                drag(
                  e,
                  (m) => {
                    if (!moved && Math.abs(m.clientX - left) + Math.abs(m.clientY - top) < 3) return
                    moved = true
                    const quantum = m.ctrlKey || m.metaKey ? 1 : step
                    const dx =
                      !resize && (m.shiftKey || e.shiftKey)
                        ? 0
                        : Math.round((m.clientX - left) / scaleX / quantum) * quantum
                    const dy = Math.round((m.clientY - top) / rowH)
                    change(
                      resize ? 'Resize notes' : copying ? 'Copy notes' : 'Move notes',
                      (a) => {
                        const next = moveNotes(a, dx, dy, resize, (p) =>
                          drum ? p : snapPitch(p, root, scale),
                        )
                        if (copying) setPicked(next)
                      },
                      true,
                    )
                  },
                  () => {
                    if (!moved && toggle && !resize)
                      setPicked(active ? original.filter((k) => k !== n.id) : [n.id, ...original])
                    else if (drum && !moved && tool === 'draw' && !resize && !copying) {
                      change('Remove hit', (a) => {
                        a.notes = a.notes.filter((v) => v.id !== n.id)
                      })
                      setPicked(original.filter((k) => k !== n.id))
                    } else u.commitPreview()
                  },
                  () => {
                    u.cancel()
                    setPicked(original)
                  },
                  ref.current ?? undefined,
                )
              }}
              onClick={(e) => {
                if (!e.detail) {
                  setPicked([n.id])
                  void audition(n.pitch, 120)
                }
              }}
              onContextMenu={(e) => {
                e.preventDefault()
                change('Erase note', (a) => {
                  a.notes = a.notes.filter((v) => v.id !== n.id)
                })
              }}
            >
              {n.duration * scaleX > 28 && noteName(n.pitch)}
              {n.technique && n.duration * scaleX > 54 && ' · ' + n.technique}
              <i data-resize="yes" title="Resize note" />
            </button>
          ))}
          {marquee && (
            <div
              className="note-box"
              style={{ left: marquee.x, top: marquee.y, width: marquee.w, height: marquee.h }}
            />
          )}
          <div className="roll-playhead" ref={playRef} />
        </div>
      </div>
      <Expression
        u={u}
        c={c}
        cc={cc}
        setCC={setCC}
        channel={channel}
        setChannel={setChannel}
        step={step}
        available={available}
        begin={begin}
        end={end}
        tickAt={tickAt}
        x={x}
        change={change}
        picked={selectedKeys}
      />
      {span < c.lengthTicks && (
        <input
          type="range"
          aria-label="Scroll piano roll"
          data-wheel-direction="scroll"
          min={0}
          max={c.lengthTicks - span}
          value={origin}
          onChange={(e) => setFirst(+e.target.value)}
        />
      )}
    </div>
  )
}
