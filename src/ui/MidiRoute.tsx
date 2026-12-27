import { useState } from 'react'
import { findTrack, id } from '../domain'
import { routedClips, type Generator } from '../engine/midi-route'
import type { MidiInput, Track } from '../model'
import { Btn, Field, Num, TextBox, type Props } from './common'

export function MidiRoute({ u, t }: Props & { t: Track }) {
  const input = t.midiInput,
    g = input?.generator
  const list = u.song.tracks.filter((v) => v.kind === 'instrument' && v.id !== t.id)
  const [error, setError] = useState('')
  if (!list.length && !input) return null
  function change(fn: (m: MidiInput) => void) {
    u.trackEdit(t.id, 'Configure MIDI input', (d) => {
      if (d.midiInput) fn(d.midiInput)
    })
  }
  function setGenerator(data: Partial<Generator>) {
    change((m) => {
      m.generator = { mode: 'up', ...m.generator, ...data }
    })
  }
  function print() {
    try {
      const items = routedClips(u.song, t.id)
      if (!items.length) throw Error('The source has no playable notes or matching events.')
      const copies = items.map((c) => {
        const item = { ...structuredClone(c), id: id(), name: c.name + ' · generated' }
        delete item.group
        return item
      })
      const before = u.project.head
      u.trackEdit(t.id, 'Print linked MIDI', (d) => {
        delete d.midiInput
        d.clips.push(...copies)
      })
      if (before === u.project.head) throw Error(u.toast?.text || 'Could not print these clips.')
      u.dock = 'piano'
      u.select(t.id, copies[0].id)
      u.open()
    } catch (e) {
      setError((e as Error).message)
    }
  }
  return (
    <details open={!!input}>
      <summary>Linked MIDI and generators</summary>
      <div className="stack">
        <p>
          Layer this instrument over a source performance. Muting its source channel preserves linked notes.
          Muting a source clip stops them.
        </p>
        <Field label="MIDI source">
          <select
            value={input?.trackId ?? ''}
            onChange={(e) => {
              const key = e.target.value
              setError('')
              u.trackEdit(t.id, 'Link MIDI source', (d) => {
                if (!key) delete d.midiInput
                else
                  d.midiInput = {
                    ...d.midiInput,
                    trackId: key,
                    transpose: input?.transpose ?? 0,
                    velocity: input?.velocity ?? 1,
                  }
              })
              if (key && findTrack(u.song, t.id)?.midiInput?.trackId !== key)
                setError('Cannot route this instrument back into its source.')
            }}
          >
            <option value="">Local notes only</option>
            {list.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name}
              </option>
            ))}
          </select>
        </Field>
        {input && (
          <>
            <div className="zone-grid">
              <Field label="Transpose">
                <Num
                  label="Route transpose"
                  value={input.transpose}
                  min={-127}
                  max={127}
                  onSet={(n) =>
                    change((m) => {
                      m.transpose = n
                    })
                  }
                />
              </Field>
              <Field label="Velocity ×">
                <Num
                  label="Velocity multiplier"
                  value={input.velocity}
                  min={0}
                  max={2}
                  step={0.01}
                  onSet={(n) =>
                    change((m) => {
                      m.velocity = n
                    })
                  }
                />
              </Field>
              <Field label="Channel">
                <select
                  aria-label="Route channel"
                  value={input.channel ?? -1}
                  onChange={(e) =>
                    change((m) => {
                      const num = +e.target.value
                      if (num >= 0) m.channel = num
                      else delete m.channel
                    })
                  }
                >
                  <option value={-1}>All</option>
                  {Array.from({ length: 16 }, (_, i) => (
                    <option value={i} key={i}>
                      {i + 1}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Note generator">
                <select
                  value={g?.mode ?? ''}
                  onChange={(e) =>
                    change((m) => {
                      if (e.target.value) m.generator = { mode: e.target.value as Generator['mode'] }
                      else delete m.generator
                    })
                  }
                >
                  <option value="">Thru</option>
                  <option value="up">Arp up</option>
                  <option value="down">Arp down</option>
                  <option value="bounce">Arp bounce</option>
                  <option value="chord">Intervals</option>
                  <option value="echo">Echo</option>
                </select>
              </Field>
              {g && g.mode !== 'chord' && (
                <>
                  <Field label="Step (ticks)">
                    <Num
                      label="Step ticks"
                      min={1}
                      max={245760}
                      value={g.stepTicks ?? 240}
                      onSet={(stepTicks) => setGenerator({ stepTicks })}
                    />
                  </Field>
                  {g.mode === 'echo' ? (
                    <>
                      <Field label="Repeats">
                        <Num
                          label="Echo repeats"
                          min={1}
                          max={16}
                          value={g.repeats ?? 3}
                          onSet={(repeats) => setGenerator({ repeats })}
                        />
                      </Field>
                      <Field label="Decay">
                        <Num
                          label="Echo decay"
                          min={0}
                          max={1}
                          step={0.01}
                          value={g.decay ?? 0.65}
                          onSet={(decay) => setGenerator({ decay })}
                        />
                      </Field>
                    </>
                  ) : (
                    <>
                      <Field label="Gate">
                        <Num
                          label="Arp gate"
                          min={0.001}
                          max={1}
                          step={0.01}
                          value={g.gate ?? 0.8}
                          onSet={(gate) => setGenerator({ gate })}
                        />
                      </Field>
                      <Field label="Octaves">
                        <Num
                          label="Arp octaves"
                          min={1}
                          max={4}
                          value={g.octaves ?? 1}
                          onSet={(octaves) => setGenerator({ octaves })}
                        />
                      </Field>
                    </>
                  )}
                </>
              )}
              {g?.mode === 'chord' && (
                <Field label="Intervals in semitones">
                  <TextBox
                    label="Semitones"
                    value={(g.intervals ?? [4, 7]).join(', ')}
                    onSet={(text) => {
                      const intervals = text.split(',').map(Number)
                      if (
                        intervals.length > 16 ||
                        intervals.some((v) => !Number.isInteger(v) || Math.abs(v) > 127)
                      ) {
                        setError('Enter up to 16 comma-separated integer intervals.')
                        return
                      }
                      setError('')
                      setGenerator({ intervals })
                    }}
                  />
                </Field>
              )}
            </div>
            <Btn title="Print linked MIDI" onClick={print}>
              Print linked MIDI
            </Btn>
            <small>Printing creates editable notes and disconnects this route.</small>
          </>
        )}
        {error && (
          <p role="alert" className="hot">
            {error}
          </p>
        )}
      </div>
    </details>
  )
}
