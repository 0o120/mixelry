import { useEffect, useMemo, useState } from 'react'
import { Download, Play, Plus, Square, Trash2 } from 'lucide-react'
import { cleanName, clock } from '../domain'
import { editableParts, type Part } from '../groove/project'
import { RATE, type Song } from '../model'
import { noteName } from '../notes'
import { writeMidi } from '../smf'
import { download } from '../session'
import { Btn, Dialog, Field, Num, type Props } from '../ui/common'
import {
  addLibrary,
  assignTechnique,
  bakeMidi,
  removeLibrary,
  selectLibrary,
  techniquePlans,
  updateRule,
} from './project'
import { currentLibrary } from './resolve'
import { intent, validTechnique, type TechniqueRule } from './state'
import './articulations.css'

function startRule(name: string, type: TechniqueRule['type'] = 'cc'): TechniqueRule {
  if (type === 'channel') return { name, type, channel: 1 }
  if (type === 'key') return { name, type, pitch: 24, velocity: 96, leadTicks: 24, gateTicks: 30 }
  return { name, type, cc: 74, value: 64, leadTicks: 0 }
}
function description(rule: TechniqueRule) {
  const channel = rule.channel !== undefined ? 'Ch ' + (rule.channel + 1) : 'Note channel'
  if (rule.type === 'channel') return channel
  if (rule.type === 'cc') return 'CC ' + rule.cc + ' → ' + rule.value + ' · ' + channel
  return noteName(rule.pitch) + ' · ' + channel
}
type RuleProps = { rule: TechniqueRule; replace: (r: TechniqueRule) => void; disabled: boolean }
function RuleEditor({ rule, replace, disabled }: RuleProps) {
  return (
    <div className="tech-fields">
      <Field label="Trigger type">
        <select
          aria-label="Trigger type"
          disabled={disabled}
          value={rule.type}
          onChange={(e) => replace(startRule(rule.name, e.target.value as TechniqueRule['type']))}
        >
          <option value="cc">Controller</option>
          <option value="key">Switch key</option>
          <option value="channel">Channel</option>
        </select>
      </Field>
      <Field label="MIDI channel">
        <select
          aria-label="Mapping MIDI channel"
          disabled={disabled}
          value={rule.channel ?? -1}
          onChange={(e) => {
            const n = +e.target.value
            const next = { ...rule, channel: n }
            if (rule.type !== 'channel' && n < 0) Reflect.deleteProperty(next, 'channel')
            replace(next)
          }}
        >
          {rule.type !== 'channel' && <option value="-1">Note channel</option>}
          {Array.from({ length: 16 }, (_, i) => (
            <option key={i} value={i}>
              {i + 1}
            </option>
          ))}
        </select>
      </Field>
      {rule.type === 'cc' && (
        <>
          <Field label="Controller">
            <Num
              label="Mapping controller"
              disabled={disabled}
              min={0}
              max={119}
              value={rule.cc}
              onSet={(cc) => replace({ ...rule, cc })}
            />
          </Field>
          <Field label="Value">
            <Num
              label="Controller value"
              disabled={disabled}
              min={0}
              max={127}
              value={rule.value}
              onSet={(value) => replace({ ...rule, value })}
            />
          </Field>
        </>
      )}
      {rule.type === 'key' && (
        <>
          <Field label={'Switch key · ' + noteName(rule.pitch)}>
            <Num
              label="Switch key"
              disabled={disabled}
              min={0}
              max={127}
              value={rule.pitch}
              onSet={(pitch) => replace({ ...rule, pitch })}
            />
          </Field>
          <Field label="Velocity">
            <Num
              label="Switch velocity"
              disabled={disabled}
              min={1}
              max={127}
              value={rule.velocity}
              onSet={(velocity) => replace({ ...rule, velocity })}
            />
          </Field>
          <Field label="Gate ticks">
            <Num
              label="Gate ticks"
              disabled={disabled}
              min={1}
              max={960}
              value={rule.gateTicks}
              onSet={(gateTicks) => replace({ ...rule, gateTicks })}
            />
          </Field>
        </>
      )}
      {rule.type !== 'channel' && (
        <Field label="Lead ticks">
          <Num
            label="Lead ticks"
            disabled={disabled}
            min={0}
            max={3840}
            value={rule.leadTicks}
            onSet={(leadTicks) => replace({ ...rule, leadTicks })}
          />
        </Field>
      )}
    </div>
  )
}

export function ArticulationPanel({ u }: Props) {
  const parts = useMemo(() => editableParts(u.song).filter((p) => p.track.instrument), [u.song])
  const [key, choose] = useState(
    () => u.selected.find((id) => parts.some((p) => p.clip.id === id)) ?? parts[0]?.clip.id,
  )
  const current = parts.find((p) => p.clip.id === key) ?? parts[0]
  return (
    <Dialog u={u} title="Articulations" wide>
      {current ? (
        <>
          <Field label="Instrument part">
            <select
              aria-label="Instrument part"
              value={current.clip.id}
              onChange={(e) => {
                u.endAudition('articulations')
                choose(e.target.value)
              }}
            >
              {parts.map(({ track, clip }) => (
                <option key={clip.id} value={clip.id}>
                  {track.name} · {clip.name} · {clock(clip.start)}
                </option>
              ))}
            </select>
          </Field>
          <Editor key={current.clip.id} u={u} part={current} />
        </>
      ) : (
        <p>Add an instrument part with notes before assigning techniques.</p>
      )}
    </Dialog>
  )
}

function Editor({ u, part }: Props & { part: Part }) {
  const { track, clip } = part
  const library = currentLibrary(track)
  const libraries = track.instrument?.techniques?.libraries ?? []
  const [selected, setSelected] = useState(() => new Set(u.selected[0] === clip.id ? u.noteSelection : []))
  const notes = useMemo(
    () => clip.notes.slice().sort((a, b) => a.tick - b.tick || a.pitch - b.pitch),
    [clip.notes],
  )
  const [offset, setOffset] = useState(0)
  const [newName, setNewName] = useState('')
  const [rule, setRule] = useState<TechniqueRule>(() => {
    const name = notes.find((n) => selected.has(n.id))?.technique ?? 'Short'
    return library?.rules.find((r) => intent(r.name) === intent(name)) ?? startRule(name)
  })
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')
  const [confirm, setConfirm] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const plans = useMemo(() => techniquePlans(u.song, track, clip), [u.song, track, clip])
  const choices = useMemo(() => {
    const options = new Set(['Short', 'Legato', 'Pizzicato', 'Sustain'])
    for (const r of library?.rules ?? []) options.add(r.name)
    for (const n of notes) if (n.technique && options.size < 160) options.add(n.technique)
    return [...options]
  }, [notes, library])
  const existing = library?.rules.find((r) => intent(r.name) === intent(rule.name))
  const marked = notes.filter((n) => n.technique).length
  const page = 24,
    first = Math.min(offset, Math.max(0, Math.floor((notes.length - 1) / page) * page))
  const audition = u.pairOwner === 'articulations'
  const blocked =
    u.booting ||
    u.capture.busy ||
    u.midi.recording ||
    u.live.recording ||
    u.live.capturing ||
    u.stretches.busy ||
    !!u.edgePreview ||
    !!u.job ||
    u.scrub.active ||
    (!audition && !!u.audition)
  const locked = blocked || u.files.readOnly || !!track.locked
  function stop() {
    u.endAudition('articulations')
  }
  useEffect(() => () => u.endAudition('articulations'), [u])

  function edit(title: string, fn: (s: Song) => void) {
    if (locked) return false
    setConfirm(false)
    setDeleting(false)
    setError('')
    setStatus('')
    stop()
    const before = u.project
    u.edit(title, fn)
    if (before === u.project) {
      if (u.toast?.alert) setError(u.toast.text)
      return false
    }
    setStatus(title + ' · saved in project history')
    return true
  }
  function changeName(name: string) {
    const chosen = library?.rules.find((r) => intent(r.name) === intent(name))
    setRule(chosen ? { ...chosen, name } : { ...rule, name })
  }
  function pickLibrary(key: string) {
    if (edit('Select articulation library', (s) => selectLibrary(s, track.id, key))) {
      const next = libraries.find((l) => l.id === key)
      setRule(next?.rules.find((r) => intent(r.name) === intent(rule.name)) ?? startRule(rule.name))
    }
  }
  async function play(mode: 'a' | 'b') {
    if (audition && mode === u.auditionMode) return stop()
    setError('')
    const start = clip.start
    try {
      await u.auditionPair(
        plans.plain,
        plans.solo,
        mode,
        0,
        { start, end: start + clip.length + Math.floor(RATE / 4) },
        'articulations',
      )
    } catch (e) {
      setError((e as Error).message)
    }
  }
  function listen(mode: 'a' | 'b') {
    const active = audition && mode === u.auditionMode
    const label = mode === 'a' ? 'Written' : 'Mapped'
    return (
      <Btn
        title={active ? 'Stop technique preview' : 'Audition ' + label.toLowerCase() + ' techniques'}
        active={active}
        disabled={blocked || !clip.notes.length}
        onClick={() => void play(mode)}
      >
        {active ? <Square /> : <Play />}
        {active ? 'Stop' : label}
      </Btn>
    )
  }
  function exportFile(mapped: boolean) {
    stop()
    setConfirm(false)
    setError('')
    try {
      const blob = mapped ? bakeMidi(u.song) : writeMidi(u.song)
      download(blob, cleanName(u.song.name) + (mapped ? ' - mapped' : ' - plain') + '.mid')
      setStatus(mapped ? 'Mapped MIDI download requested.' : 'Plain MIDI download requested.')
    } catch (e) {
      setError((e as Error).message)
    }
  }
  return (
    <div className="tech-editor">
      <div className="tech-columns">
        <section className="tech-card" aria-label="Musical intent">
          <div className="tech-row">
            <h3>Musical intent</h3>
            <small>
              {marked} of {notes.length} marked
            </small>
          </div>
          <Field label="Technique name">
            <input
              aria-label="Technique name"
              list="mx-technique-list"
              maxLength={64}
              value={rule.name}
              disabled={locked}
              onChange={(e) => changeName(e.target.value)}
            />
            <datalist id="mx-technique-list">
              {choices.map((name) => (
                <option key={name} value={name} />
              ))}
            </datalist>
          </Field>
          <div className="tech-row">
            <Btn
              title="Select all notes"
              disabled={locked || !notes.length}
              onClick={() => setSelected(new Set(notes.map((n) => n.id)))}
            >
              All notes
            </Btn>
            <Btn
              title="Deselect notes"
              disabled={locked || !selected.size}
              onClick={() => setSelected(new Set())}
            >
              Deselect
            </Btn>
            <small>{selected.size} selected</small>
          </div>
          <div className="tech-list">
            {notes.slice(first, first + page).map((n, i) => (
              <label key={n.id}>
                <input
                  type="checkbox"
                  aria-label={'Select note ' + (first + i + 1) + ' ' + noteName(n.pitch) + ' at ' + n.tick}
                  disabled={locked}
                  checked={selected.has(n.id)}
                  onChange={(e) => {
                    const next = new Set(selected)
                    if (e.target.checked) next.add(n.id)
                    else next.delete(n.id)
                    setSelected(next)
                  }}
                />
                <span>{noteName(n.pitch)}</span>
                <small>{Number(n.tick.toFixed(3))}</small>
                <strong title={n.technique}>{n.technique ?? '—'}</strong>
              </label>
            ))}
            {!notes.length && <small>Draw notes in the piano roll to assign a technique.</small>}
          </div>
          {notes.length > page && (
            <div className="tech-row">
              <Btn title="Previous notes" disabled={!first} onClick={() => setOffset(first - page)}>
                Previous
              </Btn>
              <small>
                {first + 1}–{Math.min(first + page, notes.length)}
              </small>
              <Btn
                title="Next notes"
                disabled={first + page >= notes.length}
                onClick={() => setOffset(first + page)}
              >
                Next
              </Btn>
            </div>
          )}
          <div className="tech-row">
            <Btn
              title="Assign technique"
              className="primary"
              disabled={locked || !selected.size || !validTechnique(rule.name)}
              onClick={() =>
                edit('Assign technique', (s) => assignTechnique(s, clip.id, selected, rule.name))
              }
            >
              Assign technique
            </Btn>
            <Btn
              title="Clear technique"
              disabled={locked || !selected.size}
              onClick={() => edit('Clear technique', (s) => assignTechnique(s, clip.id, selected))}
            >
              Clear
            </Btn>
          </div>
          <small>Names stay on the notes when libraries change. Unmatched names leave the notes alone.</small>
        </section>
        <section className="tech-card" aria-label="Instrument mappings">
          <h3>Instrument library</h3>
          <div className="tech-row">
            <select
              aria-label="Active articulation library"
              disabled={locked || !libraries.length}
              value={library?.id ?? ''}
              onChange={(e) => pickLibrary(e.target.value)}
            >
              <option value="">No mapping</option>
              {libraries.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </select>
            <Btn
              title="Delete articulation library"
              disabled={!library || locked}
              onClick={() => setDeleting(!deleting)}
            >
              <Trash2 />
            </Btn>
          </div>
          {deleting && library && (
            <div className="tech-row">
              <small>Keep note names and remove this library?</small>
              <Btn
                title="Confirm library removal"
                onClick={() => {
                  if (edit('Delete articulation library', (s) => removeLibrary(s, track.id)))
                    setRule(startRule(rule.name))
                }}
              >
                Confirm
              </Btn>
            </div>
          )}
          <div className="tech-row">
            <input
              type="text"
              aria-label="New library name"
              disabled={locked}
              maxLength={64}
              placeholder={'Library ' + (libraries.length + 1)}
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
            />
            <Btn
              title="Add library"
              disabled={locked}
              onClick={() => {
                if (
                  edit('Add articulation library', (s) => {
                    addLibrary(s, track.id, newName || 'Library ' + (libraries.length + 1))
                  })
                ) {
                  setRule(startRule(rule.name))
                  setNewName('')
                }
              }}
            >
              <Plus />
              Add library
            </Btn>
          </div>
          {library ? (
            <>
              <div className="tech-rules">
                {library.rules.map((r) => (
                  <button
                    type="button"
                    key={r.name}
                    aria-pressed={r === existing}
                    onClick={() => {
                      setRule(r)
                      setError('')
                    }}
                  >
                    <strong>{r.name}</strong> <small>{description(r)}</small>
                  </button>
                ))}
              </div>
              <strong className="tech-rule-title">Map {rule.name || 'a technique'}</strong>
              <RuleEditor rule={rule} replace={setRule} disabled={locked} />
              <div className="tech-row">
                <Btn
                  title={existing ? 'Update mapping' : 'Add mapping'}
                  disabled={locked || !validTechnique(rule.name)}
                  onClick={() => edit('Save technique mapping', (s) => updateRule(s, track.id, rule))}
                >
                  {existing ? 'Update mapping' : 'Add mapping'}
                </Btn>
                {existing && (
                  <Btn
                    title="Remove mapping"
                    disabled={locked}
                    onClick={() =>
                      edit('Remove technique mapping', (s) => updateRule(s, track.id, existing, true))
                    }
                  >
                    Remove
                  </Btn>
                )}
              </div>
            </>
          ) : (
            <p>
              Add or select a library to connect the technique name to a switch key, controller or MIDI
              channel.
            </p>
          )}
        </section>
      </div>
      <div className="tech-row">
        {listen('a')}
        {listen('b')}
        <Btn title="MIDI devices and mapping" onClick={() => u.open('midi')}>
          MIDI devices
        </Btn>
        <Btn title="Export plain MIDI" disabled={blocked} onClick={() => exportFile(false)}>
          Export plain MIDI
        </Btn>
        <Btn title="Export mapped MIDI" disabled={blocked} onClick={() => setConfirm(!confirm)}>
          <Download />
          Export mapped MIDI
        </Btn>
      </div>
      {confirm && (
        <div className="tech-confirm">
          <p>
            The mapped file includes real switch notes and controllers for every active library. On other
            instruments these notes may be audible.
          </p>
          <Btn
            title="Download mapped MIDI"
            className="primary"
            disabled={blocked}
            onClick={() => exportFile(true)}
          >
            Download mapped MIDI
          </Btn>
        </div>
      )}
      <small>
        Software audition uses channel and controller rules only. Switch notes require a mapped export or
        separate permission in MIDI devices.
        {u.midi.techniquesEnabled ? ' Mapped hardware output is enabled for this session.' : ''}
      </small>
      {error ? <p role="alert">{error}</p> : status ? <p role="status">{status}</p> : null}
    </div>
  )
}
