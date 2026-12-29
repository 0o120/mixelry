import { useEffect, useMemo, useState } from 'react'
import { Camera, Check, Play, Plus, Square, Trash2 } from 'lucide-react'
import { clock, extent } from '../domain'
import { RATE } from '../model'
import { Btn, Dialog, Field, Num, type Props } from '../ui/common'
import { address, maxControls, maxSnapshots, type Snapshot } from './state'
import {
  captureValues,
  controls,
  controlAt,
  plot,
  preparePunch,
  reviewValues,
  type Control,
  type Review,
} from './snapshot'
import './snapshots.css'

const pages = 48
const err = (e: unknown) => (e instanceof Error ? e.message : String(e))
const label = (value: number, unit: string) => Number(value.toFixed(3)) + (unit ? ' ' + unit : '')
function bucket(code: string) {
  return code.startsWith('fx:')
    ? 'Effects'
    : code.startsWith('send:')
      ? 'Sends'
      : code.startsWith('instrument:')
        ? 'Instrument'
        : code.startsWith('macro:')
          ? 'Macros'
          : 'Level and pan'
}
function suggested(list: Snapshot[]) {
  let n = 1
  while (list.some((s) => s.name === 'Balance ' + n)) n++
  return 'Balance ' + n
}
const selectedValues = (saved?: Snapshot) => new Set(saved?.values.map(address))
const focused = (list: Control[], track: string) =>
  new Set(
    list.filter((c) => c.target.param === 'gainDb' && !c.problem && c.track.id === track).map((c) => c.key),
  )

export function Snapshots({ u }: Props) {
  const s = u.song
  const snapshots = s.mixerSnapshots ?? []
  const list = useMemo(() => controls(s), [s])
  const [snapshot, open] = useState(snapshots.at(-1)?.id)
  const current = snapshots.find((v) => v.id === snapshot)
  const [name, rename] = useState(() => suggested(snapshots))
  const [frame, seek] = useState(() => Math.round(u.cursor()))
  const [kind, group] = useState(current ? 'All' : 'Level and pan')
  const [page, go] = useState(0)
  const [search, find] = useState('')
  const [keys, setKeys] = useState(() => (current ? selectedValues(current) : focused(list, u.trackId)))
  const [range, where] = useState(() => ({
    ...(u.range ?? (u.song.loopEnabled ? u.song.loop : { start: 0, end: extent(u.song) })),
  }))
  const [enter, rampIn] = useState(10),
    [leave, rampOut] = useState(10)
  const [problem, warn] = useState('')
  const [pending, remove] = useState(false)
  const playing = u.pairOwner === 'snapshots'
  const blocked =
    u.timingLocked || u.files.readOnly || u.stretches.busy || u.writer.active || !!(u.audition && !playing)
  const stop = () => u.endAudition('snapshots')
  useEffect(() => () => u.endAudition('snapshots'), [u])
  const controlsAt = useMemo(
    () =>
      current
        ? reviewValues(s, current)
        : list.map((c): Review => ({
            current: c,
            key: c.key,
            problem: c.problem,
            stored: {
              track: c.track.id,
              name: c.track.name,
              param: c.target.param,
              control: c.target.name,
              value: controlAt(c, frame),
            },
          })),
    [s, current, list, frame],
  )
  const active = controlsAt.filter((r) => keys.has(r.key) && !r.problem)
  const filtered = controlsAt.filter(
    (row) =>
      (kind === 'All' || bucket(row.stored.param) === kind) &&
      (row.stored.control + ' ' + (row.current?.track.name ?? row.stored.name))
        .toLowerCase()
        .includes(search.toLowerCase().trim()),
  )
  const start = page * pages
  const visible = filtered.slice(start, start + pages)
  const punch = useMemo(
    () => ({ ...range, enter: Math.round((enter * RATE) / 1000), leave: Math.round((leave * RATE) / 1000) }),
    [range, enter, leave],
  )
  const preview = useMemo(() => {
    if (!current || !keys.size) return
    try {
      return { result: preparePunch(s, current, keys, punch) }
    } catch (e) {
      return { error: err(e) }
    }
  }, [current, keys, punch, s])
  const duplicate = snapshots.some((v) => v.name.toLowerCase() === name.trim().toLowerCase())
  const issue = problem || preview?.error || (!current && duplicate ? 'Choose another snapshot name.' : '')
  const pick = (value?: Snapshot) => {
    stop()
    warn('')
    remove(false)
    open(value?.id)
    setKeys(value ? selectedValues(value) : focused(list, u.trackId))
    rename(suggested(snapshots))
    group(value ? 'All' : 'Level and pan')
    find('')
    go(0)
    if (!value) seek(Math.round(u.cursor()))
  }
  const include = (items: Review[], selected: boolean) => {
    const next = new Set(keys)
    for (const row of items)
      if (!row.problem) {
        if (selected) next.add(row.key)
        else next.delete(row.key)
      }
    if (next.size > maxControls) {
      warn('Choose at most ' + maxControls + ' controls.')
      return
    }
    stop()
    warn('')
    setKeys(next)
  }
  const capture = () => {
    try {
      const before = u.project.head
      if (snapshots.length >= maxSnapshots) throw Error('Remove a snapshot before adding another.')
      const saved = captureValues(list, keys, name, frame)
      u.edit('Capture ' + saved.name, (song) => {
        ;(song.mixerSnapshots ??= []).push(saved)
      })
      if (before !== u.project.head) pick(saved)
    } catch (e) {
      warn(err(e))
    }
  }
  const result = preview?.result
  const listen = (mode: 'a' | 'b') =>
    void u.run(async () => {
      if (!result || blocked) return
      const from = Math.max(0, punch.start - Math.round(RATE / 4))
      await u.auditionPair(
        s,
        result.next,
        mode,
        0,
        { start: from, end: Math.min(1e12, punch.end + Math.round(RATE / 4)) },
        'snapshots',
      )
    })
  const commit = () => {
    if (!current || !result || blocked) return
    stop()
    const head = u.project.head
    u.edit('Punch ' + current.name, (draft) => {
      draft.tracks = result.next.tracks
      draft.master = result.next.master
    })
    if (head !== u.project.head) {
      u.open()
      u.alert(
        'Wrote ' +
          result.written +
          (result.written === 1 ? ' control' : ' controls') +
          ' · Undo restores the previous curves',
      )
    }
  }
  const skipped = controlsAt.filter((c) => c.problem).length
  return (
    <Dialog
      title="Mixer snapshots"
      u={u}
      wide
      footer={
        <div className="mix-snapshot-footer">
          <small>
            {active.length} selected{skipped ? ' · ' + skipped + ' protected or unavailable' : ''}
          </small>
          {current ? (
            <div className="mix-snapshot-buttons">
              {globalThis.AudioWorkletNode && (
                <>
                  <Btn
                    title="Play original"
                    disabled={blocked || !result}
                    active={playing && u.auditionMode === 'a'}
                    onClick={() => listen('a')}
                  >
                    <Play />
                    Play original
                  </Btn>
                  <Btn
                    title="Play punch"
                    disabled={blocked || !result}
                    active={playing && u.auditionMode === 'b'}
                    onClick={() => listen('b')}
                  >
                    <Play />
                    Play punch
                  </Btn>
                  {playing && (
                    <Btn title="Stop preview" onClick={stop}>
                      <Square />
                    </Btn>
                  )}
                </>
              )}
              <Btn
                title="Write automation"
                className="primary"
                disabled={blocked || !result}
                onClick={commit}
              >
                <Check />
                Write automation
              </Btn>
            </div>
          ) : (
            <Btn
              title="Capture snapshot"
              className="primary"
              disabled={blocked || !active.length || !name.trim() || duplicate}
              onClick={capture}
            >
              <Camera />
              Capture snapshot
            </Btn>
          )}
        </div>
      }
    >
      <div className="mix-snapshot">
        <div className="mix-snapshot-tools">
          <Field label="Mixer state">
            <select
              aria-label="Mixer state"
              value={current?.id ?? ''}
              onChange={(e) => pick(snapshots.find((v) => v.id === e.target.value))}
            >
              <option value="">New snapshot</option>
              {snapshots.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name} · {clock(v.frame)}
                </option>
              ))}
            </select>
          </Field>
          {current ? (
            <>
              <Btn title="New snapshot" onClick={() => pick()}>
                <Plus />
                New snapshot
              </Btn>
              <Btn
                title="Delete snapshot"
                disabled={blocked}
                onClick={() => {
                  if (!pending) {
                    remove(true)
                    return
                  }
                  stop()
                  u.edit('Delete mixer snapshot', (d) => {
                    d.mixerSnapshots = d.mixerSnapshots?.filter((v) => v.id !== current.id)
                  })
                  pick(snapshots.find((v) => v.id !== current.id))
                }}
              >
                {pending ? 'Delete snapshot' : <Trash2 />}
              </Btn>
              {pending && (
                <Btn title="Keep snapshot" onClick={() => remove(false)}>
                  Keep snapshot
                </Btn>
              )}
            </>
          ) : (
            <>
              <Field label="Snapshot name">
                <input
                  value={name}
                  maxLength={80}
                  onChange={(e) => {
                    rename(e.target.value)
                    warn('')
                  }}
                />
              </Field>
              <Field label="Capture frame">
                <Num label="Capture frame" value={frame} min={0} onSet={seek} />
              </Field>
              <Btn title="Use playhead" onClick={() => seek(Math.round(u.cursor()))}>
                Use playhead
              </Btn>
            </>
          )}
        </div>
        {current ? (
          <div className="mix-snapshot-range">
            <Field label="First frame">
              <Num
                label="First frame"
                value={range.start}
                min={0}
                onSet={(start) => {
                  stop()
                  where({ ...range, start })
                }}
              />
            </Field>
            <Field label="End frame · exclusive">
              <Num
                label="End frame · exclusive"
                value={range.end}
                min={1}
                onSet={(end) => {
                  stop()
                  where({ ...range, end })
                }}
              />
            </Field>
            <Field label="Ramp in (ms)">
              <Num
                label="Ramp in (ms)"
                value={enter}
                min={0}
                max={60000}
                step={0.1}
                onSet={(v) => {
                  stop()
                  rampIn(v)
                }}
              />
            </Field>
            <Field label="Ramp out (ms)">
              <Num
                label="Ramp out (ms)"
                value={leave}
                min={0}
                max={60000}
                step={0.1}
                onSet={(v) => {
                  stop()
                  rampOut(v)
                }}
              />
            </Field>
          </div>
        ) : null}
        <small>
          {current
            ? 'Review the current curve in gray and the proposed base in green. Writing changes only checked controls in this range.'
            : 'Capture channel settings and the value of each active automation curve at this frame.'}{' '}
          Modulation, macros and VCA offsets remain live.
        </small>
        {result?.limits.shortened && <small>Ramps shortened to fit the selected range.</small>}
        <div className="mix-snapshot-tools">
          <input
            aria-label="Find snapshot controls"
            type="search"
            placeholder="Filter channels and parameters"
            value={search}
            onChange={(e) => {
              find(e.target.value)
              go(0)
            }}
          />
          <select
            aria-label="Control type"
            value={kind}
            onChange={(e) => {
              group(e.target.value)
              go(0)
            }}
          >
            {['All', 'Level and pan', 'Sends', 'Effects', 'Instrument', 'Macros'].map((k) => (
              <option key={k}>{k}</option>
            ))}
          </select>
          <Btn title="Select matches" disabled={!filtered.length} onClick={() => include(filtered, true)}>
            Select matches
          </Btn>
          <Btn
            title="Clear selection"
            disabled={!keys.size}
            onClick={() => {
              stop()
              setKeys(new Set())
              warn('')
            }}
          >
            Clear selection
          </Btn>
        </div>
        {filtered.length > pages && (
          <div className="mix-snapshot-buttons">
            <Btn title="Previous controls" disabled={!page} onClick={() => go(page - 1)}>
              Previous
            </Btn>
            <small>
              {start + 1}–{start + visible.length} of {filtered.length}
            </small>
            <Btn
              title="Next controls"
              disabled={start + pages >= filtered.length}
              onClick={() => go(page + 1)}
            >
              Next
            </Btn>
          </div>
        )}
        <div className="mix-snapshot-list" role="group" aria-label="Mixer controls">
          {!visible.length && <p>No controls match the current filter.</p>}
          {visible.map((row) => {
            const control = row.current
            const source = row.stored
            const channel = control?.track.name ?? source.name
            const checked = !row.problem && keys.has(row.key)
            const graph = current && result && checked ? plot(row, punch) : undefined
            return (
              <label key={row.key} className={checked ? 'snapshot-on' : ''}>
                <input
                  type="checkbox"
                  disabled={!!row.problem}
                  checked={checked}
                  aria-label={channel + ' · ' + source.control}
                  onChange={(e) => include([row], e.target.checked)}
                />
                <span>
                  <b>{channel}</b>
                  <small>{source.control}</small>
                </span>
                {row.problem ? (
                  <small>{row.problem}</small>
                ) : (
                  <span className="mix-snapshot-value">
                    {current && control && (
                      <small>{label(controlAt(control, punch.start), control.target.unit)} → </small>
                    )}
                    {label(source.value, control?.target.unit ?? '')}
                  </span>
                )}
                {graph && (
                  <svg aria-label="Original and proposed automation" role="img" viewBox="0 0 144 34">
                    <polyline stroke="#96a1b3" points={graph.before} />
                    <polyline stroke="currentColor" points={graph.after} />
                  </svg>
                )}
              </label>
            )
          })}
        </div>
        {current && (
          <small>
            {clock(punch.start)} – {clock(punch.end)} · Printed automation respects locks, frozen tracks and
            disabled lanes.
          </small>
        )}
        {issue && (
          <p role="alert" className="hot">
            {issue}
          </p>
        )}
        {blocked && (
          <p>Stop recording or end the current preview and use an editable project to write values.</p>
        )}
      </div>
    </Dialog>
  )
}
