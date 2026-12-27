import { useState } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import { Btn, Dialog, Field, Num, Slider, TextBox, type Props } from './common'
import type { Macro, Track, Vca } from '../model'
import { id } from '../domain'
import { targets } from '../automation'
import { insertPoint } from '../automation'

export function VcaPanel({ u }: Props) {
  const [selection, setSelection] = useState('')
  const groups = u.song.vcas ?? []
  const v = groups.find((v) => v.id === selection) ?? groups[0]
  const update = (label: string, fn: (v: Vca) => void, preview = false) => {
    if (!v) return
    const op = preview ? u.preview : u.edit
    op(label, (s) => fn(s.vcas!.find((g) => g.id === v.id)!))
  }
  const env = v?.automation.find((l) => l.param === 'gainDb')
  const [gain, setGain] = useState(0)
  function point(frame: number) {
    update('Add VCA point', (g) => {
      let l = g.automation.find((l) => l.param === 'gainDb')
      if (!l) {
        l = { param: 'gainDb', points: [] }
        g.automation.push(l)
      }
      insertPoint(l.points, { frame, value: gain, curve: 0 })
    })
  }
  return (
    <Dialog u={u} title="VCA groups" wide>
      <div className="flex wrap">
        {groups.map((o) => (
          <Btn title={'Select ' + o.name} key={o.id} active={v === o} onClick={() => setSelection(o.id)}>
            {o.name}
          </Btn>
        ))}
        <Btn
          title="New VCA"
          onClick={() => {
            const next = id()
            u.edit('Create VCA', (s) => {
              ;(s.vcas ??= []).push({
                id: next,
                name: 'VCA ' + (groups.length + 1),
                gainDb: 0,
                members: [],
                automation: [],
              })
            })
            setSelection(next)
          }}
        >
          <Plus />
          New VCA
        </Btn>
      </div>
      <p>
        VCA gain combines with member faders after their automation. Post-fader sends follow this control.
        Pre-fader sends are independent.
      </p>
      {v && (
        <div className="settings-grid">
          <section className="stack">
            <TextBox
              label="VCA name"
              value={v.name}
              onSet={(value) =>
                update('Name VCA', (o) => {
                  o.name = value || o.name
                })
              }
            />
            <Slider
              u={u}
              label="VCA level"
              value={v.gainDb}
              min={-60}
              max={12}
              unit="dB"
              change={(n, p) =>
                update(
                  'Set VCA level',
                  (v) => {
                    v.gainDb = n
                  },
                  p,
                )
              }
            />
            <div className="flex">
              <Btn
                title="Mute VCA"
                active={!!v.muted}
                onClick={() =>
                  update('Mute VCA', (o) => {
                    o.muted = !o.muted
                  })
                }
              >
                Mute
              </Btn>
              <Btn
                title="Remove VCA"
                onClick={() =>
                  u.edit('Remove VCA', (s) => {
                    s.vcas = s.vcas!.filter((g) => g.id !== v.id)
                  })
                }
              >
                <Trash2 />
                Remove
              </Btn>
            </div>
            <h3>Members</h3>
            {u.song.tracks.map((t) => (
              <label key={t.id}>
                <input
                  type="checkbox"
                  checked={v.members.includes(t.id)}
                  onChange={(e) =>
                    update('Change VCA members', (d) => {
                      if (e.target.checked) d.members.push(t.id)
                      else d.members = d.members.filter((k) => k !== t.id)
                    })
                  }
                />
                {t.name}
              </label>
            ))}
          </section>
          <section className="stack">
            <h3>VCA automation</h3>
            <label>
              At playhead{' '}
              <Num label="VCA point gain" value={gain} min={-60} max={12} step={0.1} onSet={setGain} /> dB
            </label>
            <Btn title="Add VCA point" onClick={() => point(u.cursor())}>
              Add point
            </Btn>
            {env && (
              <Btn
                title="Toggle VCA automation"
                active={!env.disabled}
                onClick={() =>
                  update('Read VCA automation', (g) => {
                    g.automation[0].disabled = !env.disabled
                  })
                }
              >
                Read
              </Btn>
            )}
            {env?.points.map((p, i) => (
              <div className="between" key={p.frame}>
                <button onClick={() => u.seekVisible(p.frame)}>
                  {p.frame} · {p.value} dB
                </button>
                <Field label="Curve">
                  <Num
                    label={'Curve ' + (i + 1)}
                    value={p.curve}
                    min={-1}
                    max={1}
                    step={0.01}
                    onSet={(v) =>
                      update('Curve VCA', (g) => {
                        g.automation[0].points[i].curve = v
                      })
                    }
                  />
                </Field>
                <Btn
                  title="Remove VCA point"
                  onClick={() =>
                    update('Delete VCA point', (g) => {
                      g.automation[0].points.splice(i, 1)
                    })
                  }
                >
                  <Trash2 />
                </Btn>
              </div>
            ))}
          </section>
        </div>
      )}
    </Dialog>
  )
}
export function Macros({ u, t }: Props & { t: Track }) {
  const options = targets(t).filter((v) => !v.param.startsWith('macro:'))
  const groups = t.macros ?? []
  const change = (i: number, fn: (v: Macro) => void, preview = false) =>
    u.trackEdit(t.id, 'Adjust macro', (d) => fn(d.macros![i]), preview)
  return (
    <details>
      <summary>Macros · {groups.length}</summary>
      <div className="stack">
        {groups.map((v, i) => (
          <div className="stack" key={v.id}>
            <div className="between">
              <TextBox
                label="Macro label"
                value={v.name}
                onSet={(s) =>
                  change(i, (d) => {
                    d.name = s
                  })
                }
              />
              <Btn
                title="Delete macro"
                onClick={() =>
                  u.trackEdit(t.id, 'Remove macro', (d) => {
                    d.macros?.splice(i, 1)
                    d.automation = d.automation.filter((l) => l.param !== 'macro:' + v.id)
                  })
                }
              >
                <Trash2 />
              </Btn>
            </div>
            <Slider
              u={u}
              label={v.name}
              write={{ trackId: t.id, param: 'macro:' + v.id }}
              value={v.value}
              min={0}
              max={1}
              step={0.001}
              change={(n, p) =>
                change(
                  i,
                  (d) => {
                    d.value = n
                  },
                  p,
                )
              }
            />
            {v.targets.map((target, j) => {
              const selected = options.find((p) => p.param === target.param)
              return (
                <div className="macro-row" key={j}>
                  <span>{selected?.name ?? 'Missing parameter'}</span>
                  <Num
                    label={'Macro amount ' + (j + 1)}
                    min={-100000}
                    max={100000}
                    value={target.amount}
                    step={0.01}
                    onSet={(n) =>
                      change(i, (d) => {
                        d.targets[j].amount = n
                      })
                    }
                  />
                  <Btn
                    title="Remove macro target"
                    onClick={() =>
                      change(i, (d) => {
                        d.targets.splice(j, 1)
                      })
                    }
                  >
                    <Trash2 />
                  </Btn>
                </div>
              )
            })}
            <select
              aria-label="Assign macro parameter"
              value=""
              onChange={(e) =>
                change(i, (d) => {
                  const option = options.find((o) => o.param === e.target.value)!
                  d.targets.push({ param: option.param, amount: (option.max - option.min) * 0.1 })
                })
              }
            >
              <option disabled value="">
                Add target…
              </option>
              {options
                .filter((o) => !v.targets.some((t) => t.param === o.param))
                .map((o) => (
                  <option key={o.param} value={o.param}>
                    {o.name}
                  </option>
                ))}
            </select>
          </div>
        ))}
        <Btn
          title="New macro"
          onClick={() =>
            u.trackEdit(t.id, 'Add macro', (d) => {
              ;(d.macros ??= []).push({
                id: id(),
                name: 'Macro ' + (groups.length + 1),
                value: 0,
                targets: [],
              })
            })
          }
        >
          <Plus />
          New macro
        </Btn>
      </div>
    </details>
  )
}
