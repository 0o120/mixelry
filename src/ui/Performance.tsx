import { CellGain } from './CellGain'
import { visibleTrack } from '../folders'
import { useTouchKeys } from './keys'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowLeft, Circle, Copy, Mic, Piano, Play, Plus, Square, Trash2, X } from 'lucide-react'
import { Btn, Num, TextBox, color, type Props } from './common'
import { audioClip, clock, findClip, findTrack } from '../domain'
import { emptyScene, type Destination, type Sync } from '../scenes'
import { remember } from '../studio'
import type { Cell, Scene, Track, LiveSet } from '../model'
import { noteName } from '../notes'

/** Observe the exact intervals compiled for the live graph. Updating a
 * stripe does not need a render of every control in the grid. */
function useLiveGrid({ u }: Props, set?: LiveSet) {
  const l = u.live,
    open = l.open
  const grid = useRef<HTMLDivElement>(null)
  const [playing, show] = useState(new Map<string, string>())
  useLayoutEffect(() => {
    const nodes = new Map<string, HTMLElement>()
    for (const node of grid.current?.querySelectorAll<HTMLElement>('[data-cell]') ?? [])
      nodes.set(node.dataset.cell!, node)
    function update() {
      const at = u.cursor()
      const result = new Map<string, string>()
      for (const track of l.active.keys()) {
        const row = l.playingCell(track, at)
        if (!row) continue
        result.set(track, row.cellId)
        const target = nodes.get(row.cellId)
        if (target) {
          target.style.setProperty('--progress', String((at - row.start) / (row.end - row.start)))
          target.dataset.pass = String(row.pass)
        }
      }
      show((old) => {
        if (old.size !== result.size) return result
        for (const [id, cell] of result) if (old.get(id) !== cell) return result
        return old
      })
    }
    update()
    if (!open) return
    const timer = window.setInterval(update, u.transport.diagnostics.pressure ? 125 : 50)
    return () => clearInterval(timer)
  }, [u, l, open, l.active, set])
  return { grid, playing }
}

function Slot({ u, t, scene, playing }: { t: Track; scene: Scene; playing?: string } & Props) {
  const l = u.live
  const cell = scene.cells.find((c) => c.trackId === t.id)
  const active = !!cell && playing === cell.id
  const queued = !!cell && l.queued?.cues.some((v) => v.cell?.id === cell.id)
  const dest = u.capture.destination ?? l.midi?.target
  const recording = dest?.trackId === t.id && dest.sceneId === scene.id
  const selected = l.scene?.id === scene.id && l.chosenTrack === t.id
  const text = scene.name + ' · ' + t.name
  const rowTitle = recording ? 'Recording' : queued ? 'Queued' : (cell?.clips[0].name ?? 'Empty')
  const details = cell
    ? (active ? 'Playing · ' : '') +
      (cell.mode === 'once' ? 'One shot' : cell.loop ? 'Loop' : 'Single') +
      (cell.clips.length > 1 ? ' · ' + cell.clips.length + ' layers' : '') +
      (cell.mapping !== undefined ? ' · ' + noteName(cell.mapping) : '')
    : ''
  const pointerKey = (n: number) => 'pointer:' + n
  const keyboard = 'key:' + cell?.id
  return (
    <div
      className={
        'live-slot' +
        (selected ? ' focus' : '') +
        (active ? ' sounding' : '') +
        (queued ? ' queued' : '') +
        (recording ? ' capture' : '')
      }
      data-cell={cell?.id}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault()
        e.stopPropagation()
        const asset = u.project.assets[e.dataTransfer.getData('application/x-mixelry-id')]
        const clip = findClip(u.song, e.dataTransfer.getData('application/x-mixelry-clip'))?.clip
        if (asset) l.put(scene, t.id, audioClip(asset), e.shiftKey)
        else if (clip) l.put(scene, t.id, clip, e.shiftKey)
      }}
    >
      {cell ? (
        <button
          className="launch-cell"
          title={'Launch ' + text}
          aria-label={'Launch ' + text}
          aria-pressed={active}
          onPointerDown={(e) => {
            if (cell.mode === 'gate' && e.button === 0) {
              e.currentTarget.setPointerCapture(e.pointerId)
              l.pressGate(pointerKey(e.pointerId), cell)
            }
          }}
          onPointerUp={(e) => l.releaseGate(pointerKey(e.pointerId))}
          onPointerCancel={(e) => l.releaseGate(pointerKey(e.pointerId))}
          onLostPointerCapture={(e) => l.releaseGate(pointerKey(e.pointerId))}
          onBlur={() => l.releaseGate(keyboard)}
          onKeyDown={(e) => {
            if (cell.mode === 'gate' && e.key === 'Enter') {
              e.preventDefault()
              e.stopPropagation()
              if (!e.repeat) l.pressGate(keyboard, cell)
            }
          }}
          onKeyUp={(e) => {
            if (e.key === 'Enter') l.releaseGate(keyboard)
          }}
          onClick={() => {
            if (cell.mode !== 'gate') {
              l.select(scene, t.id)
              void l.hit(cell)
            }
          }}
        >
          {active && cell.mode === 'toggle' ? <Square /> : <Play />}
        </button>
      ) : null}
      <button
        className="live-label"
        title={'Select ' + text}
        aria-label={'Select ' + text + ' · ' + rowTitle + (details ? ' ' + details : '')}
        aria-pressed={selected}
        onClick={() => l.select(scene, t.id)}
      >
        <span>{rowTitle}</span> {cell && <small>{details}</small>}
      </button>
    </div>
  )
}
export function Performance({ u }: Props) {
  const l = u.live,
    set = l.liveSet,
    scene = l.scene
  const { grid, playing } = useLiveGrid({ u }, set)
  const tracks = u.song.tracks.filter(
    (t) => visibleTrack(u.song, t) && !t.locked && (t.kind === 'audio' || t.kind === 'instrument'),
  )
  const t = tracks.find((track) => track.id === l.chosenTrack)
  const slot = l.cell
  const [overdub, setOverdub] = useState(false)
  const [index, setIndex] = useState(0)
  const [note, setNote] = useState(60)
  useEffect(
    () => () => {
      l.learning = undefined
      l.releaseControls()
    },
    [l],
  )

  function cellOption(label: string, fn: (c: Cell) => void) {
    l.edit(label, (_set, _scene, c) => {
      if (c) fn(c)
    })
  }
  const recording = u.capture.destination ?? l.midi?.target
  const destination: Destination | undefined =
    recording ??
    (scene && set && t ? { trackId: t.id, sceneId: scene.id, setId: set.id, overdub } : undefined)
  const selectedClip = u.clip
  const compatible = selectedClip?.kind === (t?.kind === 'instrument' ? 'midi' : 'audio')
  const midiTrack = recording ? findTrack(u.song, recording.trackId) : t
  const touch = useTouchKeys(u, midiTrack?.id)
  function cellStatus() {
    if (l.midi?.end) return 'Finishing on grid'
    if (l.midi) {
      const start =
        l.midi.take.journal?.checkpoint === 'waiting' ? 'Record from ' + clock(l.midi.start) + ' · ' : ''
      return start + u.midi.recoveryText
    }
    if (recording) return 'Record from ' + clock(u.capture.cellStart)
    return 'Capture replaces only the launched ranges. Undo restores the previous arrangement.'
  }
  return (
    <div ref={grid} className="performance">
      <div className="piano-tools">
        {!!set && (
          <select
            aria-label="Select live set"
            value={set.id}
            onChange={(e) => {
              l.releasePads()
              l.setKey = e.target.value
              l.sceneKey = ''
              u.notify()
            }}
          >
            {u.song.liveSets?.map((s) => (
              <option value={s.id} key={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        )}
        <Btn title="New set" onClick={l.addSet}>
          <Plus />
          Set
        </Btn>
        {set && (
          <Btn
            title="New scene"
            onClick={() =>
              l.edit('Add scene', (s) => {
                s.scenes.push(emptyScene(s.scenes.length))
              })
            }
          >
            <Plus />
            Scene
          </Btn>
        )}
        <label>
          Launch{' '}
          <select
            aria-label="Launch grid"
            value={l.quantize}
            onChange={(e) => {
              l.quantize = e.target.value as Sync
              remember('launchGrid', l.quantize)
              u.notify()
            }}
          >
            <option value="free">Immediate</option>
            <option value="beat">Beat</option>
            <option value="bar">Bar</option>
            <option value="two">2 bars</option>
          </select>
        </label>
        <Btn title="Capture launches" className="arm" active={l.capturing} onClick={() => l.togglePrint()}>
          <Circle />
          {l.capturing ? 'Finish capture' : 'Capture launches'}
        </Btn>
        <Btn title="Return to arrangement" disabled={!l.open} onClick={() => void l.returnAll()}>
          <ArrowLeft />
          Arrangement
        </Btn>
        {l.queued && (
          <Btn title="Cancel launch" onClick={() => l.cancel()}>
            <X />
            Queued · {clock(l.queued.frame)}
          </Btn>
        )}
        <span className="spacer" />
        <Btn title="Input settings" onClick={() => u.open('input')}>
          <Mic />
        </Btn>
        <Btn title="Performance MIDI" onClick={() => u.open('midi')}>
          <Piano />
        </Btn>
      </div>
      {!set ? (
        <div className="padded">
          <h2>Play a scene</h2>
          <p>
            A set holds scenes of audio and MIDI clips. Select a clip in the timeline and place it in a cell.
            Arm Capture launches to write your performance into the arrangement.
          </p>
          <div className="flex">
            <Btn title="Create live set" className="primary" onClick={l.addSet}>
              Create live set
            </Btn>
          </div>
        </div>
      ) : (
        <div className="launch-body">
          <div className="launch-scroll">
            <div
              className="launch-grid"
              style={{ gridTemplateColumns: '158px repeat(' + set.scenes.length + ', 145px)' }}
            >
              <div className="set-name">
                <TextBox
                  label="Set name"
                  value={set.name}
                  onSet={(v) =>
                    l.edit('Rename set', (s) => {
                      s.name = v || s.name
                    })
                  }
                />
              </div>
              {set.scenes.map((sc) => (
                <div className="scene-title" key={sc.id}>
                  <Btn
                    title={'Launch ' + sc.name}
                    disabled={!sc.cells.length}
                    onClick={() => void l.sceneLaunch(sc)}
                  >
                    <Play fill="currentColor" />
                  </Btn>
                  <TextBox
                    label={'Rename ' + sc.name}
                    value={sc.name}
                    onSet={(v) =>
                      l.edit('Rename scene', (set) => {
                        const target = set.scenes.find((s) => s.id === sc.id)!
                        target.name = v || target.name
                      })
                    }
                  />
                </div>
              ))}
              {tracks.map((t) => (
                <div className="live-row" key={t.id} style={color(t.color)}>
                  <div className="live-track">
                    <button title={'Select channel ' + t.name} onClick={() => u.select(t.id)}>
                      {t.name}
                    </button>
                    <Btn
                      title={'Stop ' + t.name}
                      disabled={!l.active.has(t.id)}
                      onClick={() => void l.silence(t.id)}
                    >
                      <Square />
                    </Btn>
                  </div>
                  {set.scenes.map((sc) => (
                    <Slot u={u} t={t} scene={sc} key={sc.id} playing={playing.get(t.id)} />
                  ))}
                </div>
              ))}
            </div>
            {!tracks.length && (
              <div className="padded">
                <p>Add an audio track, instrument or clip to use the grid.</p>
                <div className="flex">
                  <Btn title="Live audio track" onClick={() => u.addTrack()}>
                    + Audio
                  </Btn>
                  <Btn title="Live instrument track" onClick={() => u.addTrack('instrument')}>
                    + Instrument
                  </Btn>
                </div>
              </div>
            )}
          </div>
          <div className="slot-editor stack">
            {scene && t ? (
              <>
                <h3>
                  {scene.name} · {t.name}
                </h3>
                <div className="flex wrap">
                  <Btn
                    title="Place selected clip"
                    disabled={!selectedClip || !compatible || l.recording}
                    onClick={() => {
                      if (selectedClip) l.put(scene, t.id, selectedClip, overdub)
                    }}
                  >
                    <Copy />
                    Place selected clip
                  </Btn>
                  {destination && (
                    <Btn
                      title={
                        l.preparing
                          ? 'Cancel cell start'
                          : recording
                            ? 'Finish cell recording'
                            : 'Record cell'
                      }
                      className="arm"
                      active={!!recording}
                      disabled={!!l.midi?.end || u.capture.finishing}
                      onClick={() => void u.run(() => l.record(destination))}
                    >
                      <Circle />
                      {l.preparing ? 'Cancel' : recording ? 'Finish cell' : 'Record'}
                    </Btn>
                  )}
                </div>
                <label>
                  <input type="checkbox" checked={overdub} onChange={(e) => setOverdub(e.target.checked)} />{' '}
                  Overdub as layer
                </label>
                {!!t.clips.length && (
                  <select
                    aria-label="Fill from track"
                    value=""
                    onChange={(e) => {
                      const clip = t.clips.find((c) => c.id === e.target.value)
                      if (clip) l.put(scene, t.id, clip, overdub)
                    }}
                  >
                    <option value="">Choose track clip…</option>
                    {t.clips.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name} · {clock(c.start)}
                      </option>
                    ))}
                  </select>
                )}
                {slot && (
                  <>
                    <div className="flex">
                      <select
                        aria-label="Cell launch mode"
                        value={slot.mode}
                        onChange={(e) =>
                          cellOption('Cell mode', (c) => {
                            c.mode = e.target.value as Cell['mode']
                          })
                        }
                      >
                        <option value="toggle">Toggle</option>
                        <option value="gate">Gate</option>
                        <option value="once">One shot</option>
                      </select>
                      {slot.mode !== 'once' && (
                        <label>
                          <input
                            type="checkbox"
                            checked={slot.loop}
                            onChange={(e) =>
                              cellOption('Loop cell', (c) => {
                                c.loop = e.target.checked
                              })
                            }
                          />{' '}
                          Loop
                        </label>
                      )}
                      <Btn
                        title="Clear cell"
                        disabled={l.recording}
                        onClick={() =>
                          l.edit('Clear cell', (_, sc) => {
                            sc.cells = sc.cells.filter((c) => c.trackId !== t.id)
                          })
                        }
                      >
                        <Trash2 />
                      </Btn>
                    </div>
                    <label>
                      Level{' '}
                      <Num
                        label="Cell gain"
                        value={slot.gainDb}
                        min={-60}
                        max={12}
                        step={0.1}
                        onSet={(n) =>
                          cellOption('Cell gain', (c) => {
                            c.gainDb = n
                          })
                        }
                      />{' '}
                      dB
                    </label>
                    <div className="flex">
                      <select
                        aria-label="Follow action"
                        value={slot.follow ?? ''}
                        onChange={(e) =>
                          cellOption('Follow action', (c) => {
                            if (!e.target.value) delete c.follow
                            else c.follow = e.target.value as Cell['follow']
                          })
                        }
                      >
                        <option value="">No follow</option>
                        <option value="next">Next scene</option>
                        <option value="stop">Stop</option>
                      </select>
                      {slot.follow && slot.loop && (
                        <label>
                          After{' '}
                          <Num
                            label="Cell cycles"
                            value={slot.cycles}
                            min={1}
                            max={128}
                            onSet={(n) =>
                              cellOption('Follow cycles', (c) => {
                                c.cycles = n
                              })
                            }
                          />
                        </label>
                      )}
                    </div>
                    <div className="flex">
                      <label>
                        Note <Num label="Mapping pitch" value={note} min={0} max={127} onSet={setNote} />
                      </label>
                      <Btn
                        title="Map cell"
                        aria-label={
                          slot.mapping === undefined
                            ? 'Map cell'
                            : 'Clear cell pad · ' + noteName(slot.mapping) + ' ×'
                        }
                        active={slot.mapping !== undefined}
                        onClick={() => l.assign('cell', slot.mapping !== undefined ? undefined : note)}
                      >
                        {slot.mapping !== undefined ? noteName(slot.mapping) + ' ×' : 'Cell'}
                      </Btn>
                      <Btn
                        title="Map scene"
                        aria-label={
                          scene.mapping === undefined
                            ? 'Map scene'
                            : 'Clear scene pad · ' + noteName(scene.mapping) + ' ×'
                        }
                        active={scene.mapping !== undefined}
                        onClick={() => l.assign('scene', scene.mapping !== undefined ? undefined : note)}
                      >
                        {scene.mapping !== undefined ? noteName(scene.mapping) + ' ×' : 'Scene'}
                      </Btn>
                    </div>
                    {u.midi.inputConnected && (
                      <>
                        <div className="flex wrap">
                          <Btn
                            title="Learn cell pad"
                            active={l.learning === 'cell'}
                            onClick={() => l.learn('cell')}
                            disabled={l.recording || u.midi.recording}
                          >
                            Learn cell
                          </Btn>
                          <Btn
                            title="Learn scene pad"
                            active={l.learning === 'scene'}
                            onClick={() => l.learn('scene')}
                            disabled={l.recording || u.midi.recording}
                          >
                            Learn scene
                          </Btn>
                        </div>
                        {l.learning && (
                          <small role="status">
                            Play the pad for this {l.learning}. Press Learn again to cancel.
                          </small>
                        )}
                      </>
                    )}
                    {slot.mapping !== undefined || scene.mapping !== undefined ? (
                      <small>
                        Click a mapped note to clear it. Pads control the displayed set while Performance is
                        open or playing.
                      </small>
                    ) : null}
                    <CellGain
                      key={slot.id + ':' + (slot.clips[index]?.id ?? slot.clips[0].id)}
                      u={u}
                      clip={slot.clips[index] ?? slot.clips[0]}
                      cellId={slot.id}
                    />
                    {slot.clips.length > 1 && (
                      <div className="flex">
                        <select
                          value={slot.clips[index] ? index : 0}
                          aria-label="Cell layer"
                          onChange={(e) => setIndex(+e.target.value)}
                        >
                          {slot.clips.map((c, i) => (
                            <option key={c.id} value={i}>
                              {c.name}
                            </option>
                          ))}
                        </select>
                        <Btn
                          title="Remove layer"
                          onClick={() => {
                            cellOption('Remove layer', (c) =>
                              c.clips.splice(slot.clips[index] ? index : 0, 1),
                            )
                            setIndex(0)
                          }}
                        >
                          <Trash2 />
                        </Btn>
                      </div>
                    )}
                  </>
                )}
              </>
            ) : (
              <p>
                Select a grid cell. Use a timeline clip of the same type, drop a file from the library or
                record into the cell.
              </p>
            )}
            {midiTrack?.kind === 'instrument' && (
              <div className="flex wrap live-keys">
                {[0, 2, 4, 5, 7, 9, 11, 12].map((shift) => {
                  const pitch = (midiTrack.instrument?.type === 'drums' ? 36 : 60) + shift
                  return (
                    <button
                      key={pitch}
                      title={'Play cell ' + noteName(pitch)}
                      onPointerDown={(e) => {
                        e.currentTarget.setPointerCapture(e.pointerId)
                        touch.press(pitch)
                      }}
                      onPointerUp={() => touch.release(pitch)}
                      onPointerCancel={() => touch.release(pitch, true)}
                      onClick={(e) => {
                        if (!e.detail) {
                          touch.trigger(pitch)
                        }
                      }}
                    >
                      {noteName(pitch)}
                    </button>
                  )
                })}
              </div>
            )}
            <small role="status">{cellStatus()}</small>
          </div>
        </div>
      )}
    </div>
  )
}
import '../performance.css'
