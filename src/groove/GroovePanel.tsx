import { useEffect, useMemo, useState } from 'react'
import { Copy, Music2, Play, Square, Trash2 } from 'lucide-react'
import { clock } from '../domain'
import { RATE, type MidiClip, type Song } from '../model'
import { Btn, Dialog, Field, Num, TextBox, type Props } from '../ui/common'
import { realizePart } from './realize'
import {
  addTemplate,
  assignGroove,
  deleteTemplate,
  editChain,
  editableParts,
  insertPrint,
  measureGroove,
  printedPart,
  references,
  template,
  type Part,
} from './project'
import { grooveLibrary, type GrooveTemplate, type NoteChain } from './state'
import { Grid, Steps } from './Steps'
import './groove.css'

function label(part: Part) {
  return part.track.name + ' · ' + part.clip.name + ' · ' + clock(part.clip.start)
}

function Chart({ groove, depth }: { groove: GrooveTemplate; depth: number }) {
  const scale = 300 / groove.slots.length
  const n = groove.slots.filter((s) => s.hits).length
  return (
    <div className="groove-chart">
      <svg viewBox="0 0 320 84" preserveAspectRatio="none" aria-hidden="true">
        {groove.slots.map((s, i) => {
          const x = 10 + (i + 0.5) * scale
          const target = x + ((scale * s.ticks) / groove.stepTicks) * depth
          const height = Math.max(2, (55 * s.velocity) / 127)
          return (
            <g key={i}>
              <line x1={x} x2={x} y1={7} y2={77} stroke={i % 4 ? '#303640' : '#58606b'} />
              {!!s.hits && (
                <>
                  <rect
                    x={target - scale * 0.18}
                    y={63 - height}
                    width={scale * 0.36}
                    height={height}
                    rx={Math.min(2, scale * 0.1)}
                    fill="var(--accent)"
                    opacity={0.3 + 0.7 * depth}
                  />
                  <line x1={x} x2={target} y1={73} y2={73} stroke="#88cfed" strokeWidth={1.6} />
                  <circle cx={target} cy={73} r={Math.min(2, scale * 0.25)} fill="#88cfed" />
                </>
              )}
            </g>
          )
        })}
      </svg>
      <small>
        {groove.source === 'midi' ? 'MIDI' : 'Audio'} · {n} of {groove.slots.length} slots ·{' '}
        {groove.stepTicks} ticks per step
      </small>
    </div>
  )
}

function Depth({
  groove,
  change,
  disabled,
}: {
  groove: GrooveTemplate
  change: (v: number) => void
  disabled: boolean
}) {
  const [draft, setDraft] = useState<number>()
  const depth = draft ?? Math.round(groove.depth * 100)
  function commit(value: number) {
    setDraft(undefined)
    if (value / 100 !== groove.depth) change(value / 100)
  }
  return (
    <>
      <Chart groove={groove} depth={depth / 100} />
      <div className="groove-row">
        <span>Shared depth</span>
        <input
          type="range"
          aria-label="Shared depth slider"
          value={depth}
          min={0}
          max={100}
          disabled={disabled}
          onChange={(e) => setDraft(+e.target.value)}
          onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
          onPointerUp={(e) => commit(+e.currentTarget.value)}
          onPointerCancel={() => setDraft(undefined)}
          onKeyUp={(e) => commit(+e.currentTarget.value)}
          onBlur={(e) => {
            if (draft !== undefined) commit(+e.currentTarget.value)
          }}
        />
        <Num label="Shared groove depth" min={0} max={100} value={depth} onSet={commit} disabled={disabled} />
        %
      </div>
    </>
  )
}

function preview(song: Song, part: Part) {
  const rendered = realizePart(part.clip, grooveLibrary(song.grooves))
  const plan = (clip: MidiClip): Song => ({
    ...song,
    tracks: song.tracks.map((t) => ({
      ...t,
      clips: t === part.track ? [{ ...clip, muted: false }] : [],
      muted: false,
      solo: false,
    })),
  })
  const { noteChain: _chain, ...dry } = part.clip
  return { rendered, original: plan(dry), processed: plan(rendered) }
}

export function GroovePanel({ u }: Props) {
  const parts = useMemo(() => editableParts(u.song), [u.song])
  const grooves = u.song.grooves ?? []
  const [active, setActive] = useState(
    () => u.selected.find((id) => parts.some((p) => p.clip.id === id)) ?? parts[0]?.clip.id,
  )
  const primary = parts.find((p) => p.clip.id === active) ?? parts[0]
  const [chosen, setChosen] = useState<string[]>(() => {
    const selected = new Set(u.selected)
    const eligible = parts.filter((p) => !p.track.locked && selected.has(p.clip.id)).map((p) => p.clip.id)
    return !eligible.length && primary && !primary.track.locked ? [primary.clip.id] : eligible
  })
  const [query, setQuery] = useState('')
  const pickable = parts.filter((p) => !p.track.locked)
  const labels = pickable.filter((p) => !query || label(p).toLowerCase().includes(query.trim().toLowerCase()))
  const [templateId, setTemplate] = useState(grooves.at(-1)?.id)
  const groove = grooves.find((g) => g.id === templateId) ?? grooves.at(-1)
  const assigned = useMemo(() => (groove ? references(u.song, groove.id) : 0), [groove, u.song])
  const [name, setName] = useState('')
  const [grid, setGrid] = useState(240),
    [bars, setBars] = useState(1)
  const [selected, select] = useState(0)
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')
  const [capture, setCapture] = useState(!grooves.length)
  const audition = u.pairOwner === 'groove'
  const blocked =
    u.booting ||
    u.capture.busy ||
    u.live.recording ||
    u.live.capturing ||
    u.midi.recording ||
    u.stretches.busy ||
    !!u.job ||
    u.scrub.active ||
    !!u.edgePreview ||
    (!audition && !!u.audition)
  const readOnly = blocked || u.files.readOnly
  const disabled = readOnly || !primary || !!primary.track.locked
  const result = useMemo(() => {
    if (!primary) return
    try {
      return { value: preview(u.song, primary) }
    } catch (e) {
      return { error: (e as Error).message }
    }
  }, [u.song, primary])
  const plans = result?.value
  function stop() {
    u.endAudition('groove')
  }
  useEffect(() => () => u.endAudition('groove'), [u])

  function edit(title: string, fn: (s: Song) => void) {
    if (readOnly) return false
    stop()
    setError('')
    setStatus('')
    const previous = u.project
    u.edit(title, fn)
    if (previous === u.project) {
      if (u.toast?.alert) setError(u.toast.text)
      return false
    }
    return true
  }
  function update(label: string, fn: (chain: NoteChain) => void) {
    if (!primary || disabled) return
    edit(label, (s) => editChain(s, primary.clip.id, fn))
  }
  function adjust(title: string, fn: (t: GrooveTemplate) => void) {
    if (!groove) return
    edit(title, (s) => {
      const t = s.grooves?.find((v) => v.id === groove.id)
      if (!t) throw Error('Choose an available groove.')
      fn(t)
    })
  }
  function save() {
    if (!primary) return
    try {
      const data = measureGroove(primary.clip, u.song.meters, grid, bars)
      const entry = template(name || primary.clip.name + ' groove', 'midi', grid, data)
      if (edit('Capture MIDI groove', (s) => addTemplate(s, entry))) {
        setTemplate(entry.id)
        setName('')
        setCapture(false)
        setStatus('Saved ' + entry.name + '. Choose the parts that should follow it.')
      }
    } catch (e) {
      setError((e as Error).message)
    }
  }
  function assign() {
    if (!groove) return
    if (edit('Assign groove', (s) => assignGroove(s, chosen, groove.id))) {
      const key = chosen.includes(primary?.clip.id) ? primary.clip.id : chosen[0]
      setActive(key)
      const steps = editableParts(u.song).find((p) => p.clip.id === key)?.clip.noteChain?.steps
      select(steps?.findIndex((s) => s.type === 'groove' && s.templateId === groove.id) ?? 0)
      setStatus(
        'Assigned ' + groove.name + ' to ' + chosen.length + (chosen.length === 1 ? ' part.' : ' parts.'),
      )
    }
  }
  function print() {
    if (disabled || !primary || !plans) return
    try {
      const emitted = printedPart(u.song, primary.clip)
      if (!edit('Print note chain', (s) => insertPrint(s, primary.clip.id, emitted))) return
      u.open()
      u.dock = 'piano'
      u.select(primary.track.id, emitted.id)
      u.seekVisible(emitted.start)
      u.alert('Printed one editable part. The source is muted.')
    } catch (e) {
      setError((e as Error).message)
    }
  }
  async function listen(mode: 'a' | 'b') {
    if (!plans || !primary || blocked) return
    if (audition && u.auditionMode === mode) return stop()
    setError('')
    try {
      const c = primary.clip
      await u.auditionPair(
        plans.original,
        plans.processed,
        mode,
        0,
        { start: c.start, end: Math.min(1e12, c.start + c.length + Math.floor(RATE * 0.25)) },
        'groove',
      )
    } catch (e) {
      setError((e as Error).message)
    }
  }
  function play(mode: 'a' | 'b') {
    const playing = audition && u.auditionMode === mode
    const original = mode === 'a'
    return (
      <Btn
        title={playing ? 'Stop note preview' : original ? 'Audition source notes' : 'Audition note chain'}
        active={playing}
        disabled={blocked || !plans || !primary?.clip.notes.length}
        onClick={() => void listen(mode)}
      >
        {playing ? <Square /> : <Play />}
        {playing ? 'Stop' : original ? 'Source' : 'Chain'}
      </Btn>
    )
  }
  const footer = !primary ? (
    <div className="groove-footer">
      <Btn
        title="Open piano roll"
        className="primary"
        onClick={() => {
          u.dock = 'piano'
          u.open()
        }}
      >
        Open piano roll
      </Btn>
    </div>
  ) : (
    <div className="groove-footer">
      {play('a')}
      {play('b')}
      <Btn
        title="Print to new part"
        className="primary"
        disabled={disabled || !primary?.clip.noteChain || !plans?.rendered.notes.length}
        onClick={print}
      >
        <Copy />
        Print to new part
      </Btn>
    </div>
  )
  return (
    <Dialog u={u} title="Grooves and note chain" wide footer={footer}>
      <div className="groove-body">
        {primary ? (
          <Field label="Active MIDI part">
            <select
              aria-label="Active MIDI part"
              value={primary.clip.id}
              onChange={(e) => {
                stop()
                setActive(e.target.value)
                select(0)
                setName('')
                setStatus('')
                setError('')
              }}
            >
              {parts.map((p) => (
                <option key={p.clip.id} value={p.clip.id}>
                  {label(p)}
                  {p.track.locked ? ' · locked' : ''}
                </option>
              ))}
            </select>
          </Field>
        ) : (
          <p>Add a MIDI part to assign templates or preview a note chain.</p>
        )}
        <div className={'groove-columns' + (primary ? '' : ' library-only')}>
          <section className="groove-card" aria-label="Project grooves">
            <div className="groove-row">
              <h3>Project grooves</h3>
              <Btn
                title="Capture groove from MIDI"
                active={capture}
                disabled={readOnly || !primary}
                onClick={() => setCapture(!capture)}
              >
                <Music2 />
                Capture
              </Btn>
            </div>
            {primary && capture && (
              <div className="groove-capture">
                <Field label="New groove name">
                  <input
                    aria-label="New groove name"
                    maxLength={120}
                    value={name}
                    disabled={readOnly}
                    placeholder={primary.clip.name + ' groove'}
                    onChange={(e) => setName(e.target.value)}
                  />
                </Field>
                <div className="groove-settings">
                  <Grid label="Capture grid" value={grid} set={setGrid} disabled={readOnly} />
                  <Field label="Cycle">
                    <select
                      aria-label="Groove cycle"
                      value={bars}
                      disabled={readOnly}
                      onChange={(e) => setBars(+e.target.value)}
                    >
                      {[1, 2, 4, 8].map((n) => (
                        <option key={n} value={n}>
                          {n} {n === 1 ? 'bar' : 'bars'}
                        </option>
                      ))}
                    </select>
                  </Field>
                </div>
                <small>Measure timing and velocity from the active part’s original notes.</small>
                <Btn
                  title="Save MIDI groove"
                  disabled={readOnly || !primary.clip.notes.length}
                  onClick={save}
                >
                  Save groove
                </Btn>
              </div>
            )}
            {groove ? (
              <>
                <div className="groove-row">
                  <select
                    aria-label="Project groove"
                    value={groove.id}
                    onChange={(e) => {
                      setTemplate(e.target.value)
                      setStatus('')
                      setError('')
                    }}
                  >
                    {grooves.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                  </select>
                  <Btn
                    title="Delete unused groove"
                    disabled={readOnly || !!assigned}
                    onClick={() => edit('Delete groove', (s) => deleteTemplate(s, groove.id))}
                  >
                    <Trash2 />
                  </Btn>
                </div>
                <Field label="Name">
                  {readOnly ? (
                    <input aria-label="Groove name" value={groove.name} disabled />
                  ) : (
                    <TextBox
                      label="Groove name"
                      maxLength={120}
                      value={groove.name}
                      onSet={(v) =>
                        adjust('Rename groove', (t) => {
                          t.name = v.trim() || t.name
                        })
                      }
                    />
                  )}
                </Field>
                <Depth
                  key={groove.id}
                  groove={groove}
                  disabled={readOnly}
                  change={(depth) =>
                    adjust('Set shared groove depth', (t) => {
                      t.depth = depth
                    })
                  }
                />
                <small>
                  {assigned
                    ? assigned +
                      (assigned === 1
                        ? ' assigned part uses this depth.'
                        : ' assigned parts share this depth.')
                    : pickable.length
                      ? 'Choose target parts below.'
                      : 'This groove is saved in the project.'}
                </small>
                {!!pickable.length && (
                  <>
                    <details open={pickable.length <= 4 || undefined}>
                      <summary>Assign to parts · {chosen.length} selected</summary>
                      {pickable.length > 8 && (
                        <input
                          type="search"
                          aria-label="Filter MIDI destinations"
                          placeholder="Find a MIDI part"
                          value={query}
                          onChange={(e) => setQuery(e.target.value)}
                        />
                      )}
                      <div className="groove-targets">
                        {labels.slice(0, 100).map((p) => (
                          <label key={p.clip.id}>
                            <input
                              type="checkbox"
                              aria-label={'Assign to ' + label(p)}
                              disabled={readOnly}
                              checked={chosen.includes(p.clip.id)}
                              onChange={(e) =>
                                setChosen(
                                  e.target.checked
                                    ? [...chosen, p.clip.id]
                                    : chosen.filter((k) => k !== p.clip.id),
                                )
                              }
                            />
                            <span>{label(p)}</span>
                          </label>
                        ))}
                        {labels.length > 100 && (
                          <small>Showing 100 matches. Refine the search to see others.</small>
                        )}
                      </div>
                    </details>
                    <Btn
                      title="Assign groove to parts"
                      disabled={readOnly || !chosen.length}
                      onClick={assign}
                    >
                      Assign groove
                    </Btn>
                  </>
                )}
              </>
            ) : (
              !capture && <p>Capture from MIDI or save an analyzed beat grid to get started.</p>
            )}
          </section>
          <section className="groove-card" aria-label="Ordered note effects">
            <div className="groove-row">
              <h3>Note chain</h3>
              {primary && plans && (
                <small>
                  {primary.clip.notes.length} → {plans.rendered.notes.length} notes
                </small>
              )}
            </div>
            <Steps
              templates={grooves}
              chain={primary?.clip.noteChain}
              disabled={disabled}
              edit={update}
              selected={selected}
              select={select}
            />
            <small>
              Steps run from top to bottom on the active part. Printing creates a playable copy and mutes its
              source.
            </small>
            {primary?.track.locked && <p role="status">Unlock this instrument to change its chain.</p>}
          </section>
        </div>
        {error || result?.error ? (
          <p role="alert">{error || result?.error}</p>
        ) : status ? (
          <p role="status">{status}</p>
        ) : null}
      </div>
    </Dialog>
  )
}
