import { useState, type CSSProperties } from 'react'
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react'
import { targets, type Target } from '../automation'
import { clamp, id, lane } from '../domain'
import type { Macro, Track } from '../model'
import { noteName } from '../notes'
import { Btn, Field, Num, Slider, TextBox, type Props } from '../ui/common'
import { useTouchKeys } from '../ui/keys'
import { MidiRoute } from '../ui/MidiRoute'
import { addInput, graph } from './graph'
import { MAX_MACROS, type PatchSettings } from './state'

export const settings = (track: Track): PatchSettings =>
  track.patch ?? { name: track.name.trim().slice(0, 96) || 'My patch', columns: 2 }

function span(p: Target, depth: number) {
  const start = Number(p.value.toFixed(3))
  const end = Number(clamp(p.value + depth, p.min, p.max).toFixed(3))
  return start + ' → ' + end + ' ' + p.unit
}

function TestKeys({ u, t }: Props & { t: Track }) {
  let input = t
  try {
    input = graph(u.song.tracks, t.id).entry
  } catch {
    /* The dependency report names the unavailable route. */
  }
  const keys = useTouchKeys(u, input.id, 98)
  const pitches = t.instrument?.zones?.map((zone) => zone.root)
  const list = [...new Set(pitches?.length ? pitches : [36, 48, 60, 72])].slice(0, 6)
  return (
    <div className="patch-row">
      <small>Play · {input.name}</small>
      {list.map((pitch) => (
        <button
          type="button"
          key={pitch}
          className="btn patch-key"
          aria-label={'Play patch ' + noteName(pitch)}
          onPointerDown={(e) => {
            if (e.button !== 0) return
            e.preventDefault()
            e.currentTarget.setPointerCapture(e.pointerId)
            keys.press(pitch)
          }}
          onPointerMove={(e) => {
            if (e.currentTarget.hasPointerCapture(e.pointerId) && e.pointerType !== 'mouse')
              u.transport.control(input.id, 128 + pitch, Math.round(clamp(e.pressure, 0, 1) * 127), 0)
          }}
          onPointerUp={() => keys.release(pitch)}
          onLostPointerCapture={() => {
            keys.release(pitch)
            u.transport.control(input.id, 128 + pitch, 0, 0)
          }}
          onPointerCancel={() => keys.release(pitch, true)}
          onClick={(e) => {
            if (!e.detail) keys.trigger(pitch)
          }}
        >
          {noteName(pitch)}
        </button>
      ))}
    </div>
  )
}

type RackProps = Props & { t: Track; disabled: boolean }
function MacroEditor({
  u,
  t,
  m,
  index,
  options,
}: RackProps & { m: Macro; index: number; options: Target[] }) {
  const edit = (label: string, fn: (macro: Macro) => void, preview = false) =>
    u.trackEdit(t.id, label, (d) => fn(d.macros![index]), preview)
  function move(by: number) {
    u.trackEdit(t.id, 'Move patch control', (d) => {
      const [item] = d.macros!.splice(index, 1)
      d.macros!.splice(index + by, 0, item)
    })
  }
  return (
    <details className="patch-routing">
      <summary>
        {m.name} · {m.targets.length} shared {m.targets.length === 1 ? 'target' : 'targets'}
      </summary>
      <div className="patch-row">
        <TextBox
          label={'Control name ' + (index + 1)}
          value={m.name}
          maxLength={96}
          onSet={(v) =>
            edit('Name patch control', (macro) => {
              macro.name = v.trim() || macro.name
            })
          }
        />
        <Btn title={'Move control ' + (index + 1) + ' earlier'} disabled={!index} onClick={() => move(-1)}>
          <ArrowUp />
        </Btn>
        <Btn
          title={'Move control ' + (index + 1) + ' later'}
          disabled={index + 1 === t.macros?.length}
          onClick={() => move(1)}
        >
          <ArrowDown />
        </Btn>
        <Btn
          title={'Remove control ' + (index + 1)}
          onClick={() =>
            u.trackEdit(t.id, 'Remove patch control', (d) => {
              d.macros?.splice(index, 1)
              d.automation = d.automation.filter((l) => l.param !== 'macro:' + m.id)
            })
          }
        >
          <Trash2 />
        </Btn>
      </div>
      {m.targets.map((link, j) => {
        const p = options.find((a) => a.param === link.param)
        return (
          <div className="patch-row" key={link.param}>
            <div className="patch-name">
              <strong>{p?.name ?? 'Missing target'}</strong>
              {p && <small>{span(p, link.amount)}</small>}
            </div>
            <Num
              label={m.name + ' amount ' + (j + 1)}
              min={-100000}
              max={100000}
              step={0.001}
              value={link.amount}
              onSet={(n) =>
                edit('Adjust control range', (macro) => {
                  macro.targets[j].amount = n
                })
              }
            />
            <Btn
              title={'Remove ' + m.name + ' target ' + (j + 1)}
              onClick={() =>
                edit('Remove macro destination', (macro) => {
                  macro.targets.splice(j, 1)
                })
              }
            >
              <Trash2 />
            </Btn>
          </div>
        )
      })}
      <select
        aria-label={'Assign ' + m.name + ' parameter'}
        value=""
        onChange={(e) => {
          const target = options.find((item) => item.param === e.target.value)
          if (!target) return
          const delta = (target.max - target.min) * 0.1
          edit('Assign patch target', (macro) => {
            macro.targets.push({
              param: target.param,
              amount: target.value + delta > target.max ? -delta : delta,
            })
          })
        }}
      >
        <option disabled value="">
          Add destination…
        </option>
        {options
          .filter((v) => !m.targets.some((k) => k.param === v.param))
          .map((v) => (
            <option key={v.param} value={v.param}>
              {v.name}
            </option>
          ))}
      </select>
    </details>
  )
}

function Shared({ u, t }: RackProps) {
  const [type, setType] = useState<'cc' | 'notes' | 'lfo'>('cc')
  const options = targets(t)
  const rows = t.automation.filter((l) => l.lfo || l.mod)
  return (
    <details>
      <summary>Shared modulation · {rows.length}</summary>
      <small>
        Changes every sounding voice or the shared effect. The amount is added to the current setting.
      </small>
      {rows.map((l) => {
        const target = options.find((p) => p.param === l.param)
        const value = l.mod ?? l.lfo!
        return (
          <div key={l.param} className="patch-row">
            <div className="patch-name">
              <strong>
                {l.mod?.source === 'cc'
                  ? 'CC ' + (l.mod.cc ?? 1)
                  : l.mod?.source === 'notes'
                    ? 'Velocity'
                    : l.mod
                      ? 'Audio follower'
                      : 'LFO'}
                {' → '}
                {target?.name ?? l.param}
              </strong>
              {target && <small>{span(target, value.depth)}</small>}
            </div>
            {l.mod?.source === 'cc' && (
              <Num
                label={'CC for ' + l.param}
                min={0}
                max={119}
                value={l.mod.cc ?? 1}
                onSet={(n) =>
                  u.trackEdit(t.id, 'Set modulation CC', (d) => {
                    lane(d, l.param).mod!.cc = n
                  })
                }
              />
            )}
            {l.lfo && !l.mod && (
              <Num
                label={'LFO period ticks for ' + l.param}
                min={1}
                max={245760}
                value={l.lfo.periodTicks}
                onSet={(n) =>
                  u.trackEdit(t.id, 'Set modulation period', (d) => {
                    lane(d, l.param).lfo!.periodTicks = n
                  })
                }
              />
            )}
            <Num
              label={'Shared depth ' + l.param}
              min={-100000}
              max={100000}
              value={value.depth}
              step={0.001}
              onSet={(n) =>
                u.trackEdit(t.id, 'Set shared modulation range', (d) => {
                  const current = lane(d, l.param)
                  if (current.mod) current.mod.depth = n
                  else if (current.lfo) current.lfo.depth = n
                })
              }
            />
            <Btn
              title={'Remove shared modulation ' + l.param}
              onClick={() =>
                u.trackEdit(t.id, 'Remove shared modulation', (d) => {
                  const current = lane(d, l.param)
                  if (current.mod) delete current.mod
                  else delete current.lfo
                  if (!current.mod && !current.lfo && !current.points.length)
                    d.automation = d.automation.filter((item) => item.param !== l.param)
                })
              }
            >
              <Trash2 />
            </Btn>
          </div>
        )
      })}
      <div className="patch-row">
        <select
          aria-label="Shared modulation source"
          value={type}
          onChange={(e) => setType(e.target.value as typeof type)}
        >
          <option value="cc">CC input</option>
          <option value="notes">Note velocity</option>
          <option value="lfo">Sine LFO</option>
        </select>
        <select
          aria-label="Add shared modulation"
          value=""
          onChange={(e) => {
            const p = options.find((v) => v.param === e.target.value)
            if (!p) return
            u.trackEdit(t.id, 'Add shared modulation', (d) => {
              const l = lane(d, p.param)
              const depth = (p.max - p.min) * 0.1
              if (type === 'lfo') l.lfo = { shape: 'sine', periodTicks: 960, depth }
              else
                l.mod = {
                  source: type,
                  trackId: d.midiInput?.trackId ?? d.id,
                  depth,
                  ...(type === 'cc' ? { cc: 1 } : {}),
                }
              l.disabled = false
            })
          }}
        >
          <option disabled value="">
            Assign parameter…
          </option>
          {options
            .filter((p) => !rows.some((l) => l.param === p.param))
            .map((p) => (
              <option value={p.param} key={p.param}>
                {p.name}
              </option>
            ))}
        </select>
      </div>
    </details>
  )
}

export function Controls({ u, t, disabled }: RackProps) {
  const panel = settings(t)
  const controls = t.macros ?? []
  const options = targets(t).filter((v) => !v.param.startsWith('macro:'))
  function change(label: string, fn: (s: PatchSettings) => void) {
    if (disabled) return
    u.trackEdit(t.id, label, (d) => {
      fn((d.patch ??= { ...panel }))
    })
  }
  return (
    <fieldset className="patch-controls" disabled={disabled}>
      <div className="patch-row">
        <Field label="Patch name">
          <TextBox
            label="Patch name"
            value={panel.name}
            maxLength={96}
            onSet={(s) =>
              change('Rename patch', (p) => {
                p.name = s.trim() || p.name
              })
            }
          />
        </Field>
        <Field label="Columns">
          <select
            aria-label="Patch columns"
            value={panel.columns}
            onChange={(e) =>
              change('Change patch layout', (p) => {
                p.columns = +e.target.value
              })
            }
          >
            {[1, 2, 3, 4].map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
        </Field>
        <Btn
          title="Add control"
          disabled={controls.length >= MAX_MACROS}
          onClick={() =>
            u.trackEdit(t.id, 'Add patch control', (d) => {
              const macros = (d.macros ??= [])
              let index = macros.length + 1
              while (macros.some((m) => m.name === 'Control ' + index)) index++
              macros.push({ id: id(), name: 'Control ' + index, value: 0, targets: [] })
            })
          }
        >
          <Plus />
          Add control
        </Btn>
      </div>
      <TestKeys u={u} t={t} />
      {!!controls.length && (
        <div className="patch-board" style={{ '--columns': panel.columns } as CSSProperties}>
          {controls.map((m, i) => (
            <div className="patch-macro" key={m.id}>
              <Slider
                u={u}
                label={m.name}
                value={m.value}
                min={0}
                max={1}
                step={0.001}
                reset={0}
                write={{ trackId: t.id, param: 'macro:' + m.id }}
                change={(n, p) =>
                  u.trackEdit(
                    t.id,
                    'Set patch control',
                    (d) => {
                      d.macros![i].value = n
                    },
                    p,
                  )
                }
              />
            </div>
          ))}
        </div>
      )}
      {!controls.length && (
        <small>Add a named control, then assign one or more shared instrument or effect parameters.</small>
      )}
      {controls.map((m, index) => (
        <MacroEditor key={m.id} u={u} t={t} disabled={disabled} m={m} index={index} options={options} />
      ))}
      <details>
        <summary>Per-voice pressure · {panel.pressure ? 'Custom' : 'Default'}</summary>
        <label>
          <input
            type="checkbox"
            checked={!!panel.pressure}
            onChange={(e) =>
              change('Configure key pressure', (p) => {
                if (e.target.checked) p.pressure = { gainDb: -6, brightness: 0 }
                else delete p.pressure
              })
            }
          />
          Custom polyphonic pressure
        </label>
        {panel.pressure && (
          <div className="patch-row">
            <Field label="Gain at full pressure (dB)">
              <Num
                label="Gain at full pressure (dB)"
                min={-36}
                max={12}
                step={0.1}
                value={panel.pressure.gainDb}
                onSet={(n) =>
                  change('Set per-key pressure gain', (p) => {
                    p.pressure!.gainDb = n
                  })
                }
              />
            </Field>
            <Field label="Brightness change (%)">
              <Num
                label="Brightness change (%)"
                min={-100}
                max={100}
                step={0.1}
                value={100 * panel.pressure.brightness}
                onSet={(n) =>
                  change('Set per-key pressure color', (p) => {
                    p.pressure!.brightness = n / 100
                  })
                }
              />
            </Field>
          </div>
        )}
        <small>
          Each MIDI channel and key controls its own held voices. Gain applies to every layer. Brightness
          applies to compatible synth and modeled voices. Channel pressure stays shared.
        </small>
      </details>
      <Shared u={u} t={t} disabled={disabled} />
      {!t.midiInput && (
        <div className="patch-row">
          <Btn
            title="Add generator input"
            onClick={() => u.edit('Add generator input', (s) => addInput(s, t.id, u.cursor()))}
          >
            Add generator input
          </Btn>
          <small>Creates a muted channel for playing through a note generator.</small>
        </div>
      )}
      <MidiRoute u={u} t={t} />
    </fieldset>
  )
}
