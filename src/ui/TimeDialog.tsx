import { useRef, useState } from 'react'
import { Flag, Plus, Trash2 } from 'lucide-react'
import { bbt, clock, id, retime } from '../domain'
import {
  minorKeys,
  parsePosition,
  putAtTick,
  rateChoices,
  setMeter,
  setTempo,
  signatures,
  smpte,
  TapTempo,
} from '../timing'
import { remember } from '../studio'
import { Btn, Dialog, Field, Num, TextBox, type Props } from './common'
export function TimeDialog({ u }: Props) {
  const s = u.song,
    range = u.range ?? s.loop
  const [at, setAt] = useState(Math.round(u.map.frameToTick(u.cursor())))
  const [bpm, setBpm] = useState(+u.map.bpmAt(at).toFixed(3))
  const [beats, setBeats] = useState(s.meters[0].beats),
    [unit, setUnit] = useState(s.meters[0].unit)
  const [name, setName] = useState(''),
    [key, setKey] = useState(7),
    [error, setError] = useState('')
  const tap = useRef(new TapTempo())
  const click = s.clickSettings ?? { accent: -13, level: -18, highHz: 1450, lowHz: 890, subdivisions: 1 }
  function clickSetting(key: keyof typeof click, value: number) {
    u.edit('Change click', (s) => {
      s.clickSettings = { ...click, [key]: value }
    })
  }
  function go(v: string, unit: 'clock' | 'bars' | 'smpte') {
    try {
      const f = parsePosition(v, unit, u.map, u.meter, u.fps)
      u.seekVisible(f)
      setAt(Math.round(u.map.frameToTick(f)))
      setError('')
    } catch (e) {
      setError((e as Error).message)
    }
  }
  function mark(region: boolean) {
    const frame = region ? range.start : u.cursor()
    u.edit(region ? 'Add region' : 'Add marker', (song) => {
      song.markers.push({
        id: id(),
        name: name.trim() || (region ? 'Region ' : 'Marker ') + (song.markers.length + 1),
        frame,
        ...(region ? { end: range.end } : {}),
      })
      song.markers.sort((a, b) => a.frame - b.frame)
    })
    setName('')
  }
  return (
    <Dialog u={u} title="Position and loop" wide>
      <div className="time-grid">
        <Field label="Playhead (frames)">
          <Num
            label="Playhead frame"
            value={u.cursor()}
            min={0}
            onSet={(n) => {
              u.seekVisible(n)
              setAt(Math.round(u.map.frameToTick(n)))
            }}
          />
        </Field>
        <Field label="Bars, beats, ticks">
          <TextBox
            label="Bars beats ticks"
            value={bbt(u.cursor(), u.map, u.meter)}
            onSet={(v) => go(v, 'bars')}
          />
        </Field>
        <Field label="Time">
          <TextBox label="Time" value={clock(u.cursor())} onSet={(v) => go(v, 'clock')} />
        </Field>
        <Field label="SMPTE (non-drop)">
          <TextBox label="SMPTE time" value={smpte(u.cursor(), u.fps)} onSet={(v) => go(v, 'smpte')} />
        </Field>
      </div>
      {error && (
        <p role="alert" className="hot">
          {error}
        </p>
      )}
      {u.scrub.available && (
        <details>
          <summary>Scrub and jog</summary>
          <div className="stack">
            <p>
              Alt-drag the ruler to hear dry audio in either direction. Release to seek, or press Escape to
              return. J and K jog one second. Hold Shift for 100 ms.
            </p>
            <p>
              Preview uses clip edits and fades. MIDI, track processing, monitor input and click are silent.
            </p>
            <label>
              <input
                type="checkbox"
                checked={u.scrub.selectedOnly}
                onChange={(e) => {
                  u.scrub.selectedOnly = e.target.checked
                  remember('scrubSelected', u.scrub.selectedOnly)
                  u.notify()
                }}
              />{' '}
              Solo selected audio clips for scrubbing, even on muted tracks
            </label>
            <div className="flex wrap">
              <Field label="Preview trim (dB)">
                <Num
                  label="Scrub trim dB"
                  value={u.scrub.gainDb}
                  min={-60}
                  max={0}
                  step={0.5}
                  onSet={(n) => {
                    u.scrub.gainDb = n
                    remember('scrubLevel', n)
                    u.notify()
                  }}
                />
              </Field>
              <Btn title="Jog back 100 ms" disabled={u.scrub.busy} onClick={() => void u.scrub.jog(-4800)}>
                −100 ms
              </Btn>
              <Btn title="Jog forward 100 ms" disabled={u.scrub.busy} onClick={() => void u.scrub.jog(4800)}>
                +100 ms
              </Btn>
            </div>
          </div>
        </details>
      )}
      <div className="flex wrap">
        <Field label="Position display">
          <select
            value={u.timeDisplay}
            onChange={(e) => {
              u.timeDisplay = e.target.value as typeof u.timeDisplay
              remember('timeDisplay', u.timeDisplay)
              u.notify()
            }}
          >
            <option value="bars">Bars and beats</option>
            <option value="frames">Samples</option>
            <option value="clock">Clock time</option>
            <option value="smpte">SMPTE</option>
          </select>
        </Field>
        <Field label="Frames per second">
          <select
            value={u.fps}
            onChange={(e) => {
              u.fps = +e.target.value
              remember('fps', u.fps)
              u.notify()
            }}
          >
            {rateChoices.map((f) => (
              <option key={f}>{f}</option>
            ))}
          </select>
        </Field>
        <small>48,000 frames/s · 960 ticks per quarter</small>
      </div>
      <div className="time-grid">
        <Field label="Selection start">
          <Num
            label="Selection start"
            min={0}
            max={range.end - 1}
            value={range.start}
            onSet={(v) => {
              u.setEditRange({ ...range, start: v }, u.editRange?.tracks)
              u.notify()
            }}
          />
        </Field>
        <Field label="Selection end">
          <Num
            label="Selection end"
            min={range.start + 1}
            value={range.end}
            onSet={(v) => {
              u.setEditRange({ ...range, end: v }, u.editRange?.tracks)
              u.notify()
            }}
          />
        </Field>
        <Field label="Loop start">
          <Num
            label="Loop start"
            value={s.loop.start}
            min={0}
            max={s.loop.end - 1}
            onSet={(n) =>
              u.edit('Loop start', (s) => {
                s.loop.start = n
              })
            }
          />
        </Field>
        <Field label="Loop end">
          <Num
            label="Loop end"
            value={s.loop.end}
            min={s.loop.start + 1}
            onSet={(n) =>
              u.edit('Loop end', (s) => {
                s.loop.end = n
              })
            }
          />
        </Field>
      </div>
      <div className="flex wrap">
        <Btn title="Loop selection" active={s.loopEnabled} onClick={u.toggleLoop}>
          {s.loopEnabled ? 'Loop on' : 'Loop selection'}
        </Btn>
        <Btn
          title="Select loop"
          onClick={() => {
            u.setEditRange({ ...s.loop })
            u.notify()
          }}
        >
          Select loop
        </Btn>
        <Btn
          title="Clear range"
          onClick={() => {
            u.range = undefined
            u.notify()
          }}
        >
          Clear range
        </Btn>
        <Btn title="Arrange section" onClick={() => u.open('section')}>
          Arrange section
        </Btn>
        <Btn
          title="Play range"
          onClick={() => {
            u.open()
            void u.playRange(range.start, range.end)
          }}
        >
          Play range
        </Btn>
      </div>
      <details>
        <summary>Click accents and loop edges</summary>
        <div className="time-grid">
          <Field label="Accent (dBFS)">
            <Num
              label="Accent level"
              min={-90}
              max={0}
              value={click.accent}
              onSet={(n) => clickSetting('accent', n)}
            />
          </Field>
          <Field label="Click (dBFS)">
            <Num
              label="Click level"
              min={-90}
              max={0}
              value={click.level}
              onSet={(n) => clickSetting('level', n)}
            />
          </Field>
          <Field label="Accent Hz">
            <Num
              label="Accent frequency"
              min={100}
              max={8000}
              value={click.highHz}
              onSet={(n) => clickSetting('highHz', n)}
            />
          </Field>
          <Field label="Click Hz">
            <Num
              label="Click frequency"
              min={100}
              max={8000}
              value={click.lowHz}
              onSet={(n) => clickSetting('lowHz', n)}
            />
          </Field>
          <Field label="Subdivisions">
            <Num
              label="Click subdivisions"
              min={1}
              max={8}
              value={click.subdivisions}
              onSet={(n) => clickSetting('subdivisions', n)}
            />
          </Field>
          <Field label="Loop fade (frames)">
            <Num
              label="Loop edge fade"
              min={0}
              max={4800}
              value={s.loopFade ?? 0}
              onSet={(v) =>
                u.edit('Loop edge fade', (s) => {
                  s.loopFade = v
                })
              }
            />
          </Field>
        </div>
        <small>
          Loop edge fades affect monitoring only. A zero-length fade preserves every original sample.
        </small>
      </details>
      <details open>
        <summary>Tempo, meter and key</summary>
        <div className="flex wrap">
          <Field label="At tick">
            <Num label="At tick" min={0} value={at} onSet={setAt} />
          </Field>
          <Field label="Tempo">
            <Num label="Tempo point BPM" min={20} max={400} step={0.01} value={bpm} onSet={setBpm} />
          </Field>
          <Btn
            title="Tap tempo"
            onClick={() => {
              const n = tap.current.tap(performance.now())
              if (n) setBpm(n)
            }}
          >
            Tap
          </Btn>
          <Btn
            title="Set tempo point"
            disabled={u.timingLocked}
            onClick={() =>
              u.edit('Set tempo', (s) =>
                setTempo(s, { ...s.tempo.find((t) => t.tick === at), tick: at, bpm }),
              )
            }
          >
            <Plus />
            Tempo
          </Btn>
        </div>
        <div className="flex wrap">
          <Field label="Beats per measure">
            <Num label="Beats per measure" min={1} max={32} value={beats} onSet={setBeats} />
          </Field>
          <Field label="Beat unit">
            <select value={unit} onChange={(e) => setUnit(+e.target.value)}>
              {[1, 2, 4, 8, 16, 32].map((n) => (
                <option key={n}>{n}</option>
              ))}
            </select>
          </Field>
          <Btn
            title="Set meter"
            disabled={u.timingLocked}
            onClick={() => u.edit('Set meter', (s) => setMeter(s, { tick: at, beats, unit }))}
          >
            <Plus />
            Meter
          </Btn>
          <select aria-label="Key" value={key} onChange={(e) => setKey(+e.target.value)}>
            {[...signatures, ...minorKeys].map((n, i) => (
              <option key={i} value={i}>
                {n} {i < 15 ? 'major' : 'minor'}
              </option>
            ))}
          </select>
          <Btn
            title="Set key"
            onClick={() =>
              u.edit('Set key', (s) =>
                putAtTick((s.keys ??= []), { tick: at, fifths: (key % 15) - 7, minor: key >= 15 }),
              )
            }
          >
            <Plus />
            Key
          </Btn>
        </div>
        <div className="tempo-list">
          {s.tempo.map((t, i) => (
            <div className="between" key={t.tick}>
              <button
                onClick={() => {
                  setAt(t.tick)
                  setBpm(t.bpm)
                  u.seekVisible(u.map.tickToFrame(t.tick))
                }}
              >
                {+t.tick.toFixed(4)} · {+t.bpm.toFixed(3)} BPM
              </button>
              {i < s.tempo.length - 1 && (
                <label>
                  <input
                    type="checkbox"
                    checked={t.ramp ?? false}
                    onChange={(e) =>
                      u.edit('Tempo ramp', (s) => {
                        s.tempo[i].ramp = e.target.checked
                        delete s.tempo[i].endBpm
                        retime(s)
                      })
                    }
                  />{' '}
                  Ramp to next
                </label>
              )}
              {t.ramp && s.tempo[i + 1] && (
                <label>
                  End BPM{' '}
                  <Num
                    label={'Ramp end BPM ' + (i + 1)}
                    value={t.endBpm ?? s.tempo[i + 1].bpm}
                    min={1}
                    max={1000}
                    step={0.01}
                    onSet={(v) =>
                      u.edit('Set ramp endpoint', (song) => {
                        song.tempo[i].endBpm = v
                        retime(song)
                      })
                    }
                  />
                </label>
              )}
              {t.ramp && t.endBpm !== undefined && (
                <Btn
                  title="Follow next tempo"
                  onClick={() =>
                    u.edit('Link ramp to next tempo', (song) => {
                      delete song.tempo[i].endBpm
                      retime(song)
                    })
                  }
                >
                  Link
                </Btn>
              )}
              {i > 0 && (
                <Btn
                  title="Remove tempo change"
                  onClick={() =>
                    u.edit('Delete tempo', (s) => {
                      s.tempo.splice(i, 1)
                      retime(s)
                    })
                  }
                >
                  <Trash2 />
                </Btn>
              )}
            </div>
          ))}
          {s.meters.map((m, i) => (
            <div className="between" key={m.tick}>
              <button
                onClick={() => {
                  setAt(m.tick)
                  setBeats(m.beats)
                  setUnit(m.unit)
                }}
              >
                {m.tick} · {m.beats}/{m.unit}
              </button>
              {i > 0 && (
                <Btn
                  title="Remove meter change"
                  onClick={() =>
                    u.edit('Delete meter', (s) => {
                      s.meters.splice(i, 1)
                    })
                  }
                >
                  <Trash2 />
                </Btn>
              )}
            </div>
          ))}
          {s.keys?.map((k, i) => (
            <div className="between" key={i}>
              <span>
                {k.tick} · {(k.minor ? minorKeys : signatures)[k.fifths + 7]} {k.minor ? 'minor' : 'major'}
              </span>
              <Btn
                title="Remove key change"
                onClick={() =>
                  u.edit('Delete key', (s) => {
                    s.keys!.splice(i, 1)
                  })
                }
              >
                <Trash2 />
              </Btn>
            </div>
          ))}
        </div>
      </details>
      <div className="flex wrap">
        <input
          aria-label="Marker name"
          placeholder="Marker or region name"
          value={name}
          maxLength={120}
          onChange={(e) => setName(e.target.value)}
        />
        <Btn title="Add marker at playhead" onClick={() => mark(false)}>
          <Flag />
          Add marker
        </Btn>
        <Btn title="Create region" onClick={() => mark(true)}>
          Create region
        </Btn>
      </div>
      {s.markers.map((m, i) => (
        <div className="between" key={m.id}>
          <TextBox
            label="Marker name"
            value={m.name}
            onSet={(v) =>
              u.edit('Rename marker', (s) => {
                s.markers[i].name = v
              })
            }
          />
          <button
            onClick={() => {
              u.seekVisible(m.frame)
              if (m.end) u.range = { start: m.frame, end: m.end }
              u.notify()
            }}
          >
            {clock(m.frame)} {m.end ? '– ' + clock(m.end) : ''}
          </button>
          <Btn
            title="Remove marker"
            onClick={() =>
              u.edit('Delete marker', (s) => {
                s.markers.splice(i, 1)
              })
            }
          >
            <Trash2 />
          </Btn>
        </div>
      ))}
    </Dialog>
  )
}
