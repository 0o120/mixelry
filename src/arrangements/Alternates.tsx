import { useEffect, useMemo, useState } from 'react'
import { ArrowDown, ArrowUp, Copy, Play, Plus, Save, Square, Trash2 } from 'lucide-react'
import { bbt, clock, extent, musicalTick } from '../domain'
import { RATE, type Range, type Revision, type Song } from '../model'
import { MeterMap, TempoMap } from '../engine/time'
import { Btn, Dialog, Field, Num, type Props } from '../ui/common'
import { assemble, maxParts, type Edit } from './assembly'
import { Diagram } from './Diagram'
import './arrangements.css'

function initial(song: Song, selection?: Range): Edit {
  const target = selection ?? (song.loopEnabled ? song.loop : { start: 0, end: extent(song) })
  return {
    target,
    parts: [target],
    tempo: true,
    automation: true,
    markers: true,
    linked: false,
    picture: true,
  }
}
const message = (e: unknown) => (e instanceof Error ? e.message : String(e))
const title = (r: Revision) => r.snapshot ?? r.label
function coordinates(song: Song, step: Range) {
  const map = new TempoMap(song.tempo),
    meter = new MeterMap(song.meters)
  const origin = meter.position(musicalTick(map, step.start))
  const end = meter.position(musicalTick(map, step.end))
  const last = Math.max(0, end.bar - origin.bar)
  const whole =
    Math.abs(end.beat - origin.beat) < 1e-8 &&
    Math.abs(map.tickToFrame(meter.tickAt(origin.bar + last, origin.beat, origin.tick)) - step.end) <= 1
  return {
    label: bbt(step.start, map, meter) + ' – ' + bbt(step.end, map, meter),
    bars: whole ? last : 0,
    endAt: (bars: number) => map.tickToFrame(meter.tickAt(origin.bar + bars, origin.beat, origin.tick)),
  }
}
function Interval({
  song,
  value,
  edit,
  label,
}: {
  song: Song
  value: Range
  edit: (r: Range) => void
  label: string
}) {
  const pos = coordinates(song, value)
  return (
    <div className="arrange-interval">
      <Field label="Start frame">
        <Num
          label={label + ' start frame'}
          value={value.start}
          min={0}
          max={value.end - 1}
          onSet={(start) => edit({ ...value, start })}
        />
      </Field>
      <Field label="End frame">
        <Num
          label={label + ' end frame'}
          value={value.end}
          min={value.start + 1}
          onSet={(end) => edit({ ...value, end })}
        />
      </Field>
      <Field label="Bars">
        <input
          aria-label={label + ' bars'}
          type="number"
          min={1}
          max={10000}
          step={1}
          key={value.start + '-' + value.end}
          defaultValue={pos.bars || ''}
          placeholder="—"
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur()
          }}
          onBlur={(e) => {
            const n = e.target.valueAsNumber
            if (Number.isInteger(n) && n >= 1 && n <= 10000) edit({ ...value, end: pos.endAt(n) })
            else e.target.value = String(pos.bars || '')
          }}
        />
      </Field>
      <small>
        {pos.label} · {clock(value.end - value.start)}
      </small>
    </div>
  )
}
function fromSaved(rev: Revision, target: Range): Edit {
  const saved = rev.arrangement
  if (!saved)
    return { ...initial(rev.song, target), parts: [{ start: 0, end: Math.max(1, extent(rev.song)) }] }
  return {
    target: saved.target,
    parts: [saved.inserted],
    tempo: saved.tempo,
    automation: saved.automation,
    markers: saved.markers,
    linked: saved.linked,
    picture: saved.picture,
    tracks: saved.tracks,
  }
}
export function Alternates({ u }: Props) {
  const song = u.song
  const [name, rename] = useState('Alternate ending')
  const [key, sourceKey] = useState('')
  const [edit, setEdit] = useState(() => initial(song, u.range))
  const [notice, note] = useState('')
  const [expanded, expand] = useState(false)
  const selected = u.project.revisions.find((r) => r.id === key)
  const source = selected?.song ?? song
  const candidates = u.project.revisions.filter((r) => r.snapshot && r.id !== u.project.head)
  const preview = u.pairOwner === 'arrangements'
  const canListen = !!globalThis.AudioWorkletNode
  const locked =
    u.timingLocked ||
    u.stretches.busy ||
    u.files.readOnly ||
    u.writer.active ||
    u.editing ||
    (!!u.audition && !preview)
  const end = extent(source)
  const stop = () => u.endAudition('arrangements')
  useEffect(() => () => u.endAudition('arrangements'), [u])
  const evaluate = useMemo(() => {
    if (!end) return { issue: 'Add some material to the source arrangement first.' }
    try {
      if (edit.parts.some((p) => p.start >= end)) throw Error('A part starts beyond the source material.')
      const result = assemble(song, source, edit, u.project.assets)
      const { inserted } = result.arrangement
      const tail = Math.max(edit.target.end, inserted.end)
      const margin = Math.max(1, Math.min(RATE * 2, Math.round((tail - edit.target.start) * 0.12)))
      const bounds = { start: Math.max(0, edit.target.start - margin), end: Math.min(1e12, tail + margin) }
      let seam = inserted.start
      const seams = edit.parts.slice(0, -1).map((p) => (seam += p.end - p.start))
      return { result, bounds, seams }
    } catch (e) {
      return { issue: message(e) }
    }
  }, [edit, source, song, u.project.assets, end])
  const { result, bounds, seams, issue } = evaluate
  const change = (patch: Partial<Edit>) => {
    stop()
    note('')
    setEdit((v) => ({ ...v, ...patch }))
  }
  const choose = (id: string) => {
    const rev = u.project.revisions.find((r) => r.id === id)
    stop()
    sourceKey(id)
    note('')
    setEdit(rev ? fromSaved(rev, edit.target) : initial(song, u.range))
    rename(rev ? title(rev).slice(0, 65) + ' copy' : 'Alternate ending')
  }
  const regions = source.markers.filter((m) => m.end !== undefined)
  const order = (i: number, to: number) => {
    const parts = edit.parts.slice()
    parts.splice(to, 0, ...parts.splice(i, 1))
    change({ parts })
  }
  const duplicate = (i: number) =>
    change({ parts: [...edit.parts.slice(0, i + 1), { ...edit.parts[i] }, ...edit.parts.slice(i + 1)] })
  const listen = (mode: 'a' | 'b') =>
    void u.run(async () => {
      if (!result || !bounds || locked) return
      await u.auditionPair(song, result.song, mode, 0, bounds, 'arrangements')
    })
  const save = () => {
    if (locked || !result || !name.trim()) return
    stop()
    const title = name.trim()
    const key = u.keepArrangement(result.song, title, result.arrangement)
    if (key) {
      choose(key)
      note('Saved “' + title + '” as an independent version. The working timeline is unchanged.')
    }
  }
  const promote = () => {
    if (!result || locked) return
    stop()
    const before = u.project.head
    u.edit('Promote arrangement', (draft) => Object.assign(draft, result.song))
    if (before !== u.project.head) {
      u.open()
      u.range = { ...result.arrangement.inserted }
      u.seekVisible(u.range.start)
      u.alert('Arrangement applied · Undo restores the previous timeline')
    }
  }
  const limit = edit.parts.length >= maxParts
  const range = edit.target
  const changeScope = (all: boolean) =>
    change(
      all
        ? { tracks: undefined }
        : {
            tracks: song.tracks
              .filter((t) => !t.locked && source.tracks.some((v) => v.id === t.id))
              .map((t) => t.id),
            markers: false,
            tempo: false,
            picture: false,
          },
    )
  return (
    <Dialog
      u={u}
      wide
      title="Alternate arrangements"
      footer={
        <div className="arrange-actions">
          {canListen && (
            <>
              <Btn
                title="Original"
                active={preview && u.auditionMode === 'a'}
                disabled={!result || locked}
                onClick={() => listen('a')}
              >
                <Play />
                Original
              </Btn>
              <Btn
                title="Alternate"
                active={preview && u.auditionMode === 'b'}
                disabled={!result || locked}
                onClick={() => listen('b')}
              >
                <Play />
                Alternate
              </Btn>
              {preview && (
                <Btn title="Stop preview" onClick={stop}>
                  <Square />
                </Btn>
              )}
            </>
          )}
          <span className="spacer" />
          <Btn title="Save alternate" disabled={!name.trim() || !result || locked} onClick={save}>
            <Save />
            Save alternate
          </Btn>
          <Btn title="Promote" disabled={!result || locked} className="primary" onClick={promote}>
            Promote
          </Btn>
        </div>
      }
    >
      <div className="arrange-app">
        <div className="arrange-top">
          <Field label="Alternate source">
            <select aria-label="Alternate source" value={key} onChange={(e) => choose(e.target.value)}>
              <option value="">Working timeline</option>
              {candidates
                .slice()
                .reverse()
                .map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.arrangement ? 'Alternate · ' : ''}
                    {title(v)} · {v.id.slice(0, 6)}
                  </option>
                ))}
            </select>
          </Field>
          <Field label="Save as">
            <input
              aria-label="Alternate name"
              value={name}
              onChange={(e) => rename(e.target.value)}
              maxLength={80}
            />
          </Field>
        </div>
        <small>
          Compare two arrangements without changing the project mix. Save an independent version for later, or
          promote the result with one undo. Full-history saves retain alternate versions.
        </small>
        {notice && (
          <p className="arrange-notice" role="status">
            {notice}
          </p>
        )}
        <div className="arrange-drawings">
          {result && bounds && (
            <>
              <Diagram
                song={song}
                sources={u.sources}
                bounds={bounds}
                region={range}
                focus={edit.tracks}
                label="A · Original"
              />
              <Diagram
                song={result.song}
                sources={u.sources}
                bounds={bounds}
                region={result.arrangement.inserted}
                focus={edit.tracks}
                label="B · Alternate"
                seams={seams}
              />
            </>
          )}
        </div>
        {issue && (
          <p className="arrange-error" role="alert">
            {issue}
          </p>
        )}
        {result && (
          <small>
            {result.count} {result.count === 1 ? 'clip' : 'clips'} ·{' '}
            {result.shift
              ? 'Following material moves ' +
                clock(Math.abs(result.shift)) +
                (result.shift < 0 ? ' earlier' : ' later')
              : 'Following material stays in place'}{' '}
            · {edit.tracks ? edit.tracks.length + ' tracks only' : 'All tracks'}
          </small>
        )}
        <div className="arrange-columns">
          <div className="arrange-group">
            <h3>Replace on the timeline</h3>
            <Interval song={song} value={range} edit={(target) => change({ target })} label="Destination" />
            <div className="arrange-actions">
              {u.range && (
                <Btn title="Use time selection" onClick={() => change({ target: { ...u.range! } })}>
                  Use time selection
                </Btn>
              )}
              <Btn title="Use loop" onClick={() => change({ target: { ...song.loop } })}>
                Use loop
              </Btn>
              <Btn title="Use full song" onClick={() => change({ target: { start: 0, end: extent(song) } })}>
                Use full song
              </Btn>
            </div>
            <label>
              <input type="checkbox" checked={!edit.tracks} onChange={(e) => changeScope(e.target.checked)} />{' '}
              All tracks
            </label>
            {edit.tracks && (
              <div className="arrange-checks">
                {song.tracks.map((t) => (
                  <label key={t.id}>
                    <input
                      type="checkbox"
                      checked={edit.tracks?.includes(t.id)}
                      onChange={(e) =>
                        change({
                          tracks: e.target.checked
                            ? [...edit.tracks!, t.id]
                            : edit.tracks!.filter((v) => v !== t.id),
                        })
                      }
                    />
                    {t.name}
                  </label>
                ))}
              </div>
            )}
            <label>
              <input
                type="checkbox"
                checked={edit.automation}
                onChange={(e) => change({ automation: e.target.checked })}
              />{' '}
              Track automation
            </label>
            {!edit.tracks && (
              <>
                <label>
                  <input
                    type="checkbox"
                    checked={edit.tempo}
                    onChange={(e) => change({ tempo: e.target.checked })}
                  />{' '}
                  Tempo, meter, key and chords
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={edit.markers}
                    onChange={(e) => change({ markers: e.target.checked })}
                  />{' '}
                  Markers and regions
                </label>
                {(!!source.picture?.length || !!song.picture?.length) && (
                  <label>
                    <input
                      type="checkbox"
                      checked={edit.picture}
                      onChange={(e) => change({ picture: e.target.checked })}
                    />{' '}
                    Picture edits
                  </label>
                )}
              </>
            )}
            <label>
              <input
                type="checkbox"
                checked={edit.linked}
                onChange={(e) => change({ linked: e.target.checked })}
              />{' '}
              Link repeated complete clips
            </label>
            <small>
              Each part keeps its source timing. Hard cuts preserve the original samples. Audition the joins
              before promoting.
            </small>
          </div>
          <div className="arrange-group">
            <h3>Alternate running order</h3>
            <div className="arrange-order">
              {edit.parts.map((part, i) => (
                <div className="arrange-part" key={i}>
                  <div className="arrange-actions">
                    <b>Part {i + 1}</b>
                    <span className="spacer" />
                    <Btn title={'Move part ' + (i + 1) + ' up'} disabled={!i} onClick={() => order(i, i - 1)}>
                      <ArrowUp />
                    </Btn>
                    <Btn
                      title={'Move part ' + (i + 1) + ' down'}
                      disabled={i + 1 === edit.parts.length}
                      onClick={() => order(i, i + 1)}
                    >
                      <ArrowDown />
                    </Btn>
                    <Btn title={'Repeat part ' + (i + 1)} disabled={limit} onClick={() => duplicate(i)}>
                      <Copy />
                    </Btn>
                    <Btn
                      title={'Remove part ' + (i + 1)}
                      disabled={edit.parts.length === 1}
                      onClick={() => change({ parts: edit.parts.filter((_, j) => i !== j) })}
                    >
                      <Trash2 />
                    </Btn>
                  </div>
                  <Interval
                    song={source}
                    label={'Part ' + (i + 1)}
                    value={part}
                    edit={(p) => change({ parts: edit.parts.map((v, j) => (j === i ? p : v)) })}
                  />
                </div>
              ))}
            </div>
            <div className="arrange-actions">
              <Btn
                title="Add part"
                disabled={limit}
                onClick={() => {
                  change({ parts: [...edit.parts, { start: 0, end }] })
                  expand(true)
                }}
              >
                <Plus />
                Add part
              </Btn>
              {!!regions.length && (
                <select
                  aria-label="Append region"
                  value=""
                  disabled={limit}
                  onChange={(e) => {
                    const m = regions.find((v) => v.id === e.target.value)
                    if (m) change({ parts: [...edit.parts, { start: m.frame, end: m.end! }] })
                  }}
                >
                  <option value="">Append region…</option>
                  {regions.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                </select>
              )}
            </div>
            <small>
              {expanded ? 'Adjust start and end frames or enter whole bars. ' : ''}To try a shorter ending,
              reduce the bars in the final part. Reorder or repeat parts to build a longer arrangement.
            </small>
          </div>
        </div>
      </div>
    </Dialog>
  )
}
