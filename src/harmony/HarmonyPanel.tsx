import { useEffect, useMemo, useState } from 'react'
import { ChevronLeft, ChevronRight, Copy, Play, Plus, Square, Trash2 } from 'lucide-react'
import { clock, musicalTick } from '../domain'
import { editableParts, insertPrint } from '../groove/project'
import { RATE, type Song } from '../model'
import { noteName } from '../notes'
import { remember } from '../preferences'
import { Btn, Dialog, Field, Num, type Props } from '../ui/common'
import { requestedChord, clearRequestedChord } from './ChordLane'
import {
  chordAt,
  editChord,
  harmonyPrint,
  overrideNotes,
  proposed,
  removeChord,
  setFollow,
  writtenHarmony,
} from './project'
import { chordLabel, chordIndex, percussion, roots } from './resolve'
import { qualities, type ChordChange, type Quality } from './state'
import './harmony.css'

const qualityNames: Record<Quality, string> = {
  major: 'Major',
  minor: 'Minor',
  dim: 'Diminished',
  aug: 'Augmented',
  sus2: 'Suspended 2',
  sus4: 'Suspended 4',
  '7': 'Dominant 7',
  maj7: 'Major 7',
  min7: 'Minor 7',
  power: 'Power',
  none: 'No chord',
}
const choices: Quality[] = [
  'major',
  'minor',
  '7',
  'maj7',
  'min7',
  'dim',
  'aug',
  'sus2',
  'sus4',
  'power',
  'none',
]

function firstEvent({ u }: Props) {
  const request = requestedChord(u)
  const tick = request?.tick ?? musicalTick(u.map, u.cursor())
  const lane = u.song.chords ?? []
  const selected = lane.find((c) => c.id === request?.id || c.tick === tick)
  return selected ?? chordAt(tick, lane[chordIndex(lane, tick)])
}

export function HarmonyPanel({ u }: Props) {
  const lane = u.song.chords ?? []
  const [draft, setDraft] = useState<ChordChange>(() => firstEvent({ u }))
  const [error, setError] = useState('')
  const [offset, setOffset] = useState(0)
  const [filter, setFilter] = useState('')
  const parts = useMemo(() => editableParts(u.song), [u.song])
  const [active, setActive] = useState(
    () => u.selected.find((id) => parts.some((p) => p.clip.id === id)) ?? parts[0]?.clip.id,
  )
  const target = parts.find((p) => p.clip.id === active) ?? parts[0]
  const config = target?.clip.harmony
  const pitched = target && !percussion(target.track)
  const follows = pitched && config && config.mode !== 'fixed'
  const selected = lane.find((c) => c.id === draft.id)
  const index = chordIndex(lane, draft.tick)
  const pos = u.meter.position(draft.tick)
  const beats = Math.ceil(
    (u.meter.tickAt(pos.bar + 1) - u.meter.tickAt(pos.bar)) / u.meter.beatTicks(draft.tick),
  )
  const tones = qualities[draft.quality]
  const previous = useMemo(() => writtenHarmony(u.song), [u.song])
  const preview = useMemo(() => {
    if (!target) return { notes: [] }
    try {
      return { notes: proposed(u.song, target) }
    } catch (e) {
      return { notes: [], error: (e as Error).message }
    }
  }, [target, u.song])
  const audition = u.pairOwner === 'harmony'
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
  const readOnly = blocked || u.files.readOnly
  const locked = readOnly || !pitched || !!target?.track.locked
  const rows = preview.notes
  const perPage = 16
  const begin = Math.min(offset, Math.max(0, Math.floor((rows.length - 1) / perPage) * perPage))
  const page = rows.slice(begin, begin + perPage)
  const stop = () => u.endAudition('harmony')
  useEffect(
    () => () => {
      clearRequestedChord(u)
      u.endAudition('harmony')
    },
    [u],
  )
  function change(title: string, fn: (song: Song) => void) {
    if (readOnly) return false
    stop()
    setError('')
    const previous = u.project
    u.edit(title, fn)
    if (u.project !== previous) return true
    if (u.toast?.alert) setError(u.toast.text)
    return false
  }
  function choose(c: ChordChange) {
    stop()
    setDraft(c)
    setError('')
  }
  function at(tick: number) {
    const same = lane.find((c) => c.tick === tick)
    choose(same ?? chordAt(tick, draft))
  }
  function apply() {
    change(selected ? 'Update chord' : 'Add chord', (s) => editChord(s, draft, !!selected))
  }
  function remove() {
    if (selected && change('Delete chord', (s) => removeChord(s, selected.id)))
      setDraft(chordAt(selected.tick, selected))
  }
  function override(key: string, pitch?: number | 'fixed') {
    if (target) change('Set local harmony override', (s) => overrideNotes(s, target.clip.id, [key], pitch))
  }
  function print() {
    if (!target || locked || !follows) return
    try {
      const output = harmonyPrint(u.song, target)
      if (!change('Print harmony', (s) => insertPrint(s, target.clip.id, output))) return
      u.dock = 'piano'
      u.open()
      u.select(target.track.id, output.id)
      u.seekVisible(output.start)
      u.alert('Harmony printed to an editable part. The original is muted.')
    } catch (e) {
      setError((e as Error).message)
    }
  }
  const anchor = u.map.tickToFrame(draft.tick)
  const start =
    u.range?.start ??
    (target
      ? Math.max(
          target.clip.start,
          Math.min(anchor - RATE, target.clip.start + target.clip.length - RATE * 4),
        )
      : 0)
  const end = Math.min(
    start + RATE * 30,
    u.range?.end ?? (target ? target.clip.start + target.clip.length + RATE / 4 : 0),
  )
  async function listen(mode: 'a' | 'b') {
    if (audition && u.auditionMode === mode) return stop()
    setError('')
    try {
      await u.auditionPair(previous, u.song, mode, 0, { start, end }, 'harmony')
    } catch (e) {
      setError((e as Error).message)
    }
  }
  const play = (mode: 'a' | 'b') => {
    const playing = audition && mode === u.auditionMode
    const name = mode === 'a' ? 'Written' : 'Harmony'
    return (
      <Btn
        title={playing ? 'Stop harmony preview' : 'Audition ' + name.toLowerCase()}
        active={playing}
        disabled={blocked || !target || end <= start}
        onClick={() => void listen(mode)}
      >
        {playing ? <Square /> : <Play />}
        {playing ? 'Stop' : name}
      </Btn>
    )
  }
  const footer = (
    <div className="harmony-footer">
      {play('a')}
      {play('b')}
      {target && (
        <small>
          {clock(start)} – {clock(end)}
        </small>
      )}
      <Btn
        title="Print harmony"
        className="primary"
        disabled={locked || !follows || config?.bypass || !lane.length || !rows.length}
        onClick={print}
      >
        <Copy />
        Print harmony
      </Btn>
    </div>
  )
  return (
    <Dialog u={u} title="Chords and harmony" wide footer={footer}>
      <div className="harmony-editor">
        <div className="harmony-summary">
          <strong>Chord lane</strong>
          <span>
            {lane.length} {lane.length === 1 ? 'change' : 'changes'}
          </span>
          <label>
            <input
              type="checkbox"
              checked={u.chordLane}
              onChange={(e) => {
                u.chordLane = e.target.checked
                remember('chord-lane', u.chordLane)
                u.notify()
              }}
            />
            Show on timeline and piano roll
          </label>
        </div>
        <div className="harmony-lane" role="group" aria-label="Chord changes">
          {index > 5 && (
            <Btn title="Earlier chords" onClick={() => choose(lane[index - 6])}>
              <ChevronLeft />
            </Btn>
          )}
          {lane.slice(Math.max(0, index - 5), Math.max(0, index - 5) + 12).map((c) => {
            const position = u.meter.position(c.tick)
            const time = position.bar + '.' + position.beat
            const name = chordLabel(c)
            return (
              <button
                type="button"
                key={c.id}
                aria-label={'Edit ' + name + ' ' + time}
                aria-pressed={c.id === selected?.id}
                title={'Edit ' + name + ' · tick ' + c.tick}
                onClick={() => choose(c)}
              >
                <span>{name}</span> <small>{time}</small>
              </button>
            )
          })}
          {index + 7 < lane.length && (
            <Btn title="Later chords" onClick={() => choose(lane[index + 7])}>
              <ChevronRight />
            </Btn>
          )}
          {!lane.length && (
            <small>
              Add the first chord where following should begin. Earlier notes keep their written pitch.
            </small>
          )}
        </div>
        <div className="harmony-fields">
          <Field label="Bar">
            <Num
              label="Chord bar"
              min={1}
              max={10000000}
              value={pos.bar}
              disabled={readOnly}
              onSet={(bar) => setDraft({ ...draft, tick: u.meter.tickAt(bar) })}
            />
          </Field>
          <Field label="Beat">
            <Num
              label="Chord beat"
              min={1}
              max={beats}
              value={pos.beat}
              disabled={readOnly}
              onSet={(beat) => setDraft({ ...draft, tick: u.meter.tickAt(pos.bar, beat) })}
            />
          </Field>
          <Field label="Tick">
            <Num
              label="Chord tick"
              min={0}
              step={0.001}
              digits={6}
              value={draft.tick}
              disabled={readOnly}
              onSet={(tick) => setDraft({ ...draft, tick })}
            />
          </Field>
          <Field label="Root">
            <select
              aria-label="Chord root"
              value={draft.root}
              disabled={readOnly || !tones.length}
              onChange={(e) => setDraft({ ...draft, root: +e.target.value })}
            >
              {roots.map((root, i) => (
                <option key={root} value={i}>
                  {root}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Quality">
            <select
              aria-label="Chord quality"
              value={draft.quality}
              disabled={readOnly}
              onChange={(e) => setDraft({ ...draft, quality: e.target.value as Quality, inversion: 0 })}
            >
              {choices.map((q) => (
                <option key={q} value={q}>
                  {qualityNames[q]}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Inversion">
            <select
              aria-label="Chord inversion"
              value={draft.inversion}
              disabled={readOnly || !tones.length}
              onChange={(e) => setDraft({ ...draft, inversion: +e.target.value })}
            >
              {['Root', 'First', 'Second', 'Third'].slice(0, Math.max(1, tones.length)).map((label, i) => (
                <option key={i} value={i}>
                  {label}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <div className="harmony-actions">
          <strong>{chordLabel(draft)}</strong>
          <Btn
            title={selected ? 'Update chord' : 'Add chord'}
            className="primary"
            disabled={readOnly}
            onClick={apply}
          >
            {selected ? 'Update chord' : 'Add chord'}
          </Btn>
          <Btn title="Chord at playhead" onClick={() => at(musicalTick(u.map, u.cursor()))}>
            At playhead
          </Btn>
          <Btn title="Next bar" onClick={() => at(u.meter.tickAt(pos.bar + 1))}>
            <Plus />
            Next bar
          </Btn>
          <Btn title="Delete chord" disabled={readOnly || !selected} onClick={remove}>
            <Trash2 />
          </Btn>
        </div>
        {(error || preview.error) && <p role="alert">{error || preview.error}</p>}
        {target ? (
          <div className="harmony-grid">
            <section className="harmony-card" aria-label="Follow settings">
              <h3>Follow by part</h3>
              {parts.length > 8 && (
                <input
                  type="search"
                  aria-label="Filter harmony parts"
                  placeholder="Find a part"
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                />
              )}
              <div className="harmony-parts">
                {parts
                  .filter(
                    (p) =>
                      !filter ||
                      (p.track.name + ' ' + p.clip.name).toLowerCase().includes(filter.trim().toLowerCase()),
                  )
                  .slice(0, 100)
                  .map((p) => {
                    const drums = percussion(p.track)
                    const style = p.clip.harmony
                    const mode = drums
                      ? 'fixed'
                      : style?.mode === 'bass' && style.bass === 'inversion'
                        ? 'inversion'
                        : (style?.mode ?? 'fixed')
                    const label = p.track.name + ' · ' + p.clip.name + ' · ' + clock(p.clip.start)
                    const focus = () => {
                      stop()
                      setActive(p.clip.id)
                      setOffset(0)
                    }
                    return (
                      <div key={p.clip.id}>
                        <button
                          type="button"
                          className="harmony-part"
                          aria-pressed={target.clip.id === p.clip.id}
                          aria-label={
                            'Inspect ' + p.track.name + ' ' + p.clip.name + ' · ' + clock(p.clip.start)
                          }
                          onClick={focus}
                          title={label}
                        >
                          <span>{p.track.name}</span>{' '}
                          <small>
                            {p.clip.name} · {clock(p.clip.start)}
                          </small>
                        </button>
                        <select
                          aria-label={'Follow ' + label}
                          value={mode}
                          disabled={readOnly || !!p.track.locked || drums}
                          onChange={(e) => {
                            const mode = e.target.value
                            focus()
                            change('Set harmony follow', (s) =>
                              setFollow(
                                s,
                                p.clip.id,
                                mode === 'fixed'
                                  ? { mode: 'fixed' }
                                  : mode === 'voicing'
                                    ? { mode: 'voicing', spread: style?.spread ?? 24 }
                                    : { mode: 'bass', bass: mode === 'inversion' ? 'inversion' : 'root' },
                              ),
                            )
                          }}
                        >
                          <option value="fixed">{drums ? 'Drums · fixed' : 'Fixed'}</option>
                          <option value="bass">Bass root</option>
                          <option value="inversion">Slash bass</option>
                          <option value="voicing">Voicing</option>
                        </select>
                      </div>
                    )
                  })}
              </div>
              {parts.length > 100 && (
                <small>Showing up to 100 matches. Filter by instrument or clip name.</small>
              )}
              {follows && (
                <div className="harmony-actions">
                  <Btn
                    title="Bypass part harmony"
                    active={!!config.bypass}
                    disabled={locked}
                    onClick={() =>
                      change('Toggle part harmony', (s) =>
                        setFollow(s, target.clip.id, { ...config, bypass: !config.bypass }),
                      )
                    }
                  >
                    Bypass
                  </Btn>
                  {config.mode === 'voicing' && (
                    <Field label="Group within ticks">
                      <Num
                        label="Group within ticks"
                        min={0}
                        max={120}
                        value={config.spread ?? 24}
                        disabled={locked}
                        onSet={(spread) =>
                          change('Set harmony grouping', (s) =>
                            setFollow(s, target.clip.id, { ...config, spread }),
                          )
                        }
                      />
                    </Field>
                  )}
                </div>
              )}
              <small>
                Held notes keep their attack pitch. Printing makes an editable copy and mutes the original.
              </small>
            </section>
            <section className="harmony-card" aria-label="Harmony proposal">
              <div className="harmony-summary">
                <h3>{target.track.name}</h3>
                <Btn title="Earlier notes" disabled={!begin} onClick={() => setOffset(begin - perPage)}>
                  <ChevronLeft />
                </Btn>
                <Btn
                  title="Later notes"
                  disabled={begin + perPage >= rows.length}
                  onClick={() => setOffset(begin + perPage)}
                >
                  <ChevronRight />
                </Btn>
              </div>
              <small>
                {rows.length
                  ? begin + 1 + '–' + (begin + page.length) + ' of ' + rows.length + ' notes'
                  : 'No source notes'}
              </small>
              <div className="harmony-notes">
                <table>
                  <thead>
                    <tr>
                      <th>Tick</th>
                      <th>Input</th>
                      <th>Heard</th>
                      <th>Override</th>
                    </tr>
                  </thead>
                  <tbody>
                    {page.map(({ input, written, result }, i) => {
                      const value = written?.harmonyPitch
                      const label = 'note ' + (begin + i + 1)
                      return (
                        <tr key={input.id}>
                          <td title={'Tick ' + input.tick}>{Number(input.tick.toFixed(2))}</td>
                          <td>{noteName(input.pitch)}</td>
                          <td className={input.pitch !== result.pitch ? 'changed' : ''}>
                            {noteName(result.pitch)}
                          </td>
                          <td>
                            {written ? (
                              <div>
                                <select
                                  aria-label={'Override ' + label}
                                  disabled={locked || !follows}
                                  value={typeof value === 'number' ? 'pitch' : (value ?? 'auto')}
                                  onChange={(e) =>
                                    override(
                                      input.id,
                                      e.target.value === 'pitch'
                                        ? result.pitch
                                        : e.target.value === 'fixed'
                                          ? 'fixed'
                                          : undefined,
                                    )
                                  }
                                >
                                  <option value="auto">Auto</option>
                                  <option value="fixed">Fixed</option>
                                  <option value="pitch">Pitch</option>
                                </select>
                                {typeof value === 'number' && (
                                  <Num
                                    label={'Pitch for ' + label}
                                    min={0}
                                    max={127}
                                    value={value}
                                    disabled={locked || !follows}
                                    onSet={(n) => override(input.id, n)}
                                  />
                                )}
                              </div>
                            ) : (
                              <small>Generated</small>
                            )}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
              <small>
                {!pitched
                  ? 'Drum parts keep their original pitches.'
                  : target.clip.noteChain
                    ? 'Input includes note effects. Print the note chain to edit generated voices.'
                    : 'Fixed keeps the input pitch. Pitch sets a local MIDI value.'}
              </small>
            </section>
          </div>
        ) : (
          <p>Add an instrument part to follow these chords. The chord lane stays with this project.</p>
        )}
      </div>
    </Dialog>
  )
}
