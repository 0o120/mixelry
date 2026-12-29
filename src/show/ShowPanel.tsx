import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowDown,
  ArrowUp,
  FolderOpen,
  Pause,
  Play,
  Plus,
  SkipBack,
  SkipForward,
  Square,
  Trash2,
} from 'lucide-react'
import { clock, bbt } from '../domain'
import { type MediaFile } from '../model'
import type { Studio } from '../studio'
import { Btn, Dialog, Field, Num, TextBox, type Props } from '../ui/common'
import { prepareMaster, readMaster } from '../release/prepare'
import { maxMasters, type Master } from '../release/state'
import { asCue, checkPages, checkShow, playPlan, type ShowPlan } from './plan'
import { validShow, type Show, type ShowCue } from './state'
import './show.css'

function message(e: unknown) {
  return e instanceof Error ? e.message : String(e)
}
function which(plan: ShowPlan, frame: number) {
  return plan.active.findLast((v) => frame >= v.start) ?? plan.active[0]
}
function Counter({ u, plan, changed }: { u: Studio; plan: ShowPlan; changed: (n: number) => void }) {
  const el = useRef<HTMLOutputElement>(null)
  useEffect(() => {
    let raf = 0,
      then = 0,
      last = -1
    const render = (now: number) => {
      if (!el.current) return
      if (now - then >= 40) {
        then = now
        const frame = Math.min(plan.end, Math.max(0, u.transport.frame()))
        const playing = which(plan, frame)
        if (last !== playing.index) {
          changed(playing.index)
          last = playing.index
        }
        const local = clock(Math.max(0, frame - playing.start))
        el.current.textContent =
          local +
          ' · ' +
          bbt(frame, plan.clock, plan.meter) +
          ' · ' +
          Number(plan.clock.bpmAt(plan.clock.frameToTick(frame)).toFixed(2)) +
          ' BPM'
      }
      raf = requestAnimationFrame(render)
    }
    raf = requestAnimationFrame(render)
    return () => cancelAnimationFrame(raf)
  }, [plan, u, changed])
  return <output aria-live="off" ref={el} aria-label="Cue clock" />
}
const input = (p: ShowCue) => (p.patchId ? 'Live instrument' : 'Backing only')
export function ShowPanel({ u }: Props) {
  const song = u.song,
    assets = u.project.assets
  const set = useMemo(() => song.show ?? { name: 'Live set', items: [] }, [song.show])
  const [index, select] = useState(0),
    [current, playingIndex] = useState(0)
  const [choice, pick] = useState('')
  const [midi, enable] = useState(false)
  const [problem, warn] = useState('')
  const [info, note] = useState('')
  const [running, setRun] = useState<ShowPlan>()
  const [paused, pauseAt] = useState<{ index: number; offset: number }>()
  const [pending, busy] = useState('')
  const file = useRef<HTMLInputElement>(null)
  const controller = useRef<AbortController>(undefined)
  const here = useRef<HTMLDivElement>(null)
  const data = useMemo(() => checkShow(set, song, assets, u.sources), [song, set, assets, u.sources])
  const playing = u.pairOwner === 'show' && !!running
  const at = playing ? current : index
  const selected = data[at]
  const cue = selected?.cue
  const loaded = data.filter((row) => !row.problem).length
  const instruments = song.tracks.filter((t) => t.kind === 'instrument' && !t.frozen)
  const readOnly = u.files.readOnly || u.timingLocked || u.stretches.busy || (!!u.audition && !playing)
  const editable = !readOnly && !pending && !playing
  const canListen = !!globalThis.AudioWorkletNode
  const atLimit = data.length >= maxMasters
  const plan = useMemo(() => {
    if (!selected || selected.problem) return
    try {
      return { value: playPlan(set, data, at) }
    } catch (e) {
      return { issue: message(e) }
    }
  }, [set, data, at, selected])
  const status = playing ? running : plan?.value
  const finish = useCallback(() => {
    controller.current?.abort()
    controller.current = undefined
    u.showInput = undefined
    if (u.pairOwner === 'show') u.endAudition('show')
  }, [u])
  useEffect(() => finish, [finish])
  useEffect(() => {
    if (running && !playing && !pending) {
      const last = running.active.at(-1)!
      select(Math.min(data.length - 1, last.index + 1))
      note('Held after ' + last.cue.title + '.')
      setRun(undefined)
    }
  }, [playing, pending, running, data.length])
  useEffect(() => {
    here.current?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [at])

  const stop = (resume = false) => {
    const position = running ? Math.min(u.transport.frame(), running.end - 1) : 0
    const active = running && which(running, position)
    finish()
    busy('')
    setRun(undefined)
    if (active) select(active.index)
    pauseAt(
      resume && active ? { index: active.index, offset: Math.max(0, position - active.start) } : undefined,
    )
    note(resume ? 'Paused. Held notes released.' : 'Stopped. Held notes released.')
  }
  const change = (next: Show, label: string, files: MediaFile[] = []) => {
    warn('')
    note('')
    if (
      u.project.head !== u.revision.id ||
      u.files.readOnly ||
      u.timingLocked ||
      u.stretches.busy ||
      u.audition ||
      u.editing
    ) {
      warn('Stop playback and finish editing first.')
      return false
    }
    if (!validShow(next, { ...assets, ...Object.fromEntries(files.map((f) => [f.asset.id, f.asset])) })) {
      warn('Check cue names, level, tempo and media.')
      return false
    }
    const head = u.project.head
    u.edit(
      label,
      (s) => {
        s.show = next
      },
      files,
    )
    pauseAt(undefined)
    return u.project.head !== head
  }
  const update = (patch: Partial<ShowCue>) =>
    change(
      { ...set, items: set.items.map((t, i) => (i === index ? { ...t, ...patch } : t)) },
      'Configure cue',
    )
  const move = (n: number) => {
    const items = set.items.slice()
    items.splice(n, 0, ...items.splice(index, 1))
    if (change({ ...set, items }, 'Reorder show')) select(n)
  }
  const add = (masters: Master[], files: MediaFile[] = []) => {
    if (change({ ...set, items: [...set.items, ...masters.map(asCue)] }, 'Add show cue', files))
      select(set.items.length)
  }
  const prepare = async (source?: File) => {
    if (!editable || atLimit) return
    const m = song.release?.items.find((x) => x.id === choice)
    if (!source && m) {
      add([m])
      return
    }
    const c = (controller.current = new AbortController())
    const before = u.project
    busy('Preparing backing…')
    warn('')
    note('')
    try {
      const job = { signal: c.signal }
      const p =
        source && !/\.mixelry$/i.test(source.name)
          ? await readMaster(source, '', job)
          : await prepareMaster(
              u,
              source ? { kind: 'file', file: source } : { kind: 'session', revision: choice || before.head },
              '',
              job,
            )
      c.signal.throwIfAborted()
      if (u.project !== before) throw Error('The session changed. Select the cue again.')
      if (choice && !source && choice !== before.head) {
        const saved = before.revisions.find((r) => r.id === choice)
        if (saved?.snapshot) p.item.title = saved.snapshot.slice(0, 160)
      }
      add([p.item], u.sources[p.item.assetId] ? [] : [p.file])
    } catch (e) {
      if (!c.signal.aborted) warn(message(e))
    } finally {
      if (controller.current === c) {
        controller.current = undefined
        busy('')
      }
    }
  }
  const play = async (n: number, offset = 0) => {
    if (!canListen || readOnly || pending || controller.current) return
    const c = (controller.current = new AbortController())
    const old = u.project
    busy('Checking the cue…')
    warn('')
    note('')
    try {
      const target = playPlan(set, data, n)
      // Verify the new graph and its pages before stopping a sounding one.
      await u.transport.resume()
      await checkPages(target, u.sources, { signal: c.signal })
      c.signal.throwIfAborted()
      if (u.project !== old) throw Error('The set changed before playback. Check the selected cue.')
      if (u.pairOwner === 'show') u.endAudition('show')
      setRun(target)
      select(n)
      playingIndex(n)
      pauseAt(undefined)
      u.showInput = midi ? target.entry : undefined
      await u.auditionPair(
        target.song,
        target.song,
        'a',
        0,
        { start: Math.max(0, Math.min(offset, target.end - 1)), end: target.end },
        'show',
      )
      c.signal.throwIfAborted()
      if (u.pairOwner === 'show') u.showInput = midi ? target.entry : undefined
    } catch (e) {
      if (!c.signal.aborted) warn(message(e))
      if (u.pairOwner !== 'show') {
        setRun(undefined)
        u.showInput = undefined
      }
    } finally {
      if (controller.current === c) {
        controller.current = undefined
        busy('')
      }
    }
  }
  const go = (n: number) => {
    if (n < 0 || n >= set.items.length || pending) return
    if (playing) void play(n)
    else {
      select(n)
      pauseAt(undefined)
      note('')
      warn('')
    }
  }
  const toggle = () => (playing ? stop(true) : void play(index, paused?.index === index ? paused.offset : 0))
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (u.panel !== 'show' || e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return
      if (e.key === 'Escape' && (playing || pending)) {
        e.preventDefault()
        e.stopPropagation()
        stop()
        return
      }
      if (e.target instanceof Element && e.target.closest('input,textarea,select,[contenteditable=true]'))
        return
      if (e.key === ' ' || e.key === 'PageDown' || e.key === 'PageUp') {
        e.preventDefault()
        e.stopPropagation()
        if (!e.repeat) {
          if (e.key === ' ') toggle()
          else go(at + (e.key === 'PageDown' ? 1 : -1))
        }
      }
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  })
  const ready = playing || !!plan?.value
  const progress = playing ? running?.active.find((x) => x.index === current) : undefined
  const rackId = playing && running.entry ? running.entry : undefined
  const display = (playing ? current : index) + 1
  const entry = positionName(display, data.length)
  return (
    <Dialog
      u={u}
      title="Show setlist"
      wide
      footer={
        <div className="show-actions">
          <Btn title="Previous cue" onClick={() => go(at - 1)} disabled={at <= 0 || !!pending}>
            <SkipBack />
            Previous cue
          </Btn>
          <Btn title="Next cue" onClick={() => go(at + 1)} disabled={at + 1 >= data.length || !!pending}>
            Next cue
            <SkipForward />
          </Btn>
          <span className="spacer" />
          {canListen && (
            <Btn
              title={playing ? 'Pause show' : paused ? 'Resume show' : 'Start cue'}
              className="primary"
              disabled={!!pending || !ready || readOnly}
              onClick={toggle}
            >
              {playing ? <Pause /> : <Play />}
              {playing ? 'Pause show' : paused ? 'Resume show' : 'Start cue'}
            </Btn>
          )}
          <Btn
            className="show-stop"
            title="Stop all"
            onClick={() => stop()}
            disabled={!playing && !pending && !paused}
          >
            <Square />
            Stop all
          </Btn>
        </div>
      }
    >
      <div className="show-app">
        <input
          type="file"
          hidden
          ref={file}
          aria-label="Show backing file"
          onChange={(e) => {
            const f = e.target.files?.[0]
            e.target.value = ''
            if (f) void prepare(f)
          }}
        />
        <div className="show-monitor">
          <div>
            <span>
              {pending || (playing ? 'Playing' : paused ? 'Paused' : 'Ready')} · {entry}
            </span>
            <small>
              {loaded} of {data.length} checked for media
            </small>
          </div>
          <strong>{cue?.title || 'Build a setlist'}</strong>
          {playing ? (
            <Counter plan={running} u={u} changed={playingIndex} />
          ) : (
            cue && (
              <small>
                {Number((cue.bpm ?? cue.link?.tempo[0]?.bpm ?? 120).toFixed(2))} BPM ·{' '}
                {clock(selected.length)} · {input(cue)}
              </small>
            )
          )}
          {cue?.notes && <p>{cue.notes}</p>}
          {progress && running && (
            <small>
              Next ·{' '}
              {running.active.find((c) => c.index === current + 1)?.cue.title ?? running.hold ?? 'End of set'}
            </small>
          )}
        </div>
        {!canListen && (
          <small>Playback requires AudioWorklet support. You can still prepare the running order here.</small>
        )}
        {(problem || plan?.issue || selected?.problem) && (
          <p className="show-warning" role="alert">
            {problem || plan?.issue || selected?.problem}
          </p>
        )}
        {info && <p role="status">{info}</p>}
        {status && (
          <small>
            {status.active.length} {status.active.length === 1 ? 'cue' : 'cues'} in this run ·{' '}
            {(status.memory / 1048576).toFixed(1)} MiB resident preload · {status.hold ?? 'End of set'}
          </small>
        )}
        {rackId && (
          <div className="show-keys">
            <small>Live instrument</small>
            {[48, 50, 52, 53, 55, 57, 59, 60].map((pitch, i) => (
              <button
                key={pitch}
                type="button"
                aria-label={'Play key ' + (i + 1)}
                onPointerDown={(e) => {
                  e.currentTarget.setPointerCapture(e.pointerId)
                  u.transport.note(rackId, pitch, 87)
                }}
                onLostPointerCapture={() => u.transport.note(rackId, pitch, 0)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.repeat) u.transport.note(rackId, pitch, 87)
                }}
                onKeyUp={(e) => {
                  if (e.key === 'Enter') u.transport.note(rackId, pitch, 0)
                }}
                onBlur={() => u.transport.note(rackId, pitch, 0)}
              >
                {i + 1}
              </button>
            ))}
          </div>
        )}
        {!playing && (
          <div className="show-add">
            <Field label="Show name">
              <TextBox
                label="Show name"
                value={set.name}
                onSet={(name) => change({ ...set, name }, 'Name show')}
              />
            </Field>
            <Field label="Backing source">
              <select aria-label="Backing source" value={choice} onChange={(e) => pick(e.target.value)}>
                <option value="">Current mix</option>
                {song.release?.items.map((m) => (
                  <option key={m.id} value={m.id}>
                    Release · {m.title}
                  </option>
                ))}
                {u.project.revisions
                  .filter((r) => r.snapshot)
                  .reverse()
                  .map((r) => (
                    <option key={r.id} value={r.id}>
                      Version · {r.snapshot}
                    </option>
                  ))}
              </select>
            </Field>
            <Btn
              title="Add cue"
              className="primary"
              onClick={() => void prepare()}
              disabled={atLimit || !editable}
            >
              <Plus />
              Add cue
            </Btn>
            <Btn title="Choose backing" disabled={atLimit || !editable} onClick={() => file.current?.click()}>
              <FolderOpen />
              Choose backing
            </Btn>
            {!!song.release?.items.length && (
              <Btn
                title="Add release"
                disabled={!editable || set.items.length + song.release.items.length > maxMasters}
                onClick={() => add(song.release!.items)}
              >
                Add release
              </Btn>
            )}
          </div>
        )}
        {!data.length && (
          <p>
            Add a printed backing, a saved mix or an approved release. An independent print travels with the
            project. A show uses whole songs without album gaps, crossfades or a click.
          </p>
        )}
        {!!data.length && (
          <div ref={here} className="show-list" role="group" aria-label="Running order">
            {data.map((row, i) => (
              <button
                type="button"
                key={row.cue.id}
                aria-current={i === at}
                disabled={!!pending}
                onClick={() => go(i)}
              >
                <b>{String(i + 1).padStart(2, '0')}</b>
                <span>
                  {row.cue.title}
                  <small>{row.problem || input(row.cue)}</small>
                </span>
                <small>{row.cue.bpm ?? row.cue.link?.tempo[0]?.bpm ?? 120} BPM</small>
                <small>{row.cue.after === 'advance' ? 'Advance' : 'Hold'}</small>
              </button>
            ))}
          </div>
        )}
        {!playing && cue && (
          <section className="show-edit">
            <div className="show-add">
              <Field label="Cue title">
                <TextBox label="Cue title" value={cue.title} onSet={(title) => update({ title })} />
              </Field>
              <Field label="Level (dB)">
                <Num
                  label="Cue level"
                  value={cue.gainDb}
                  min={-60}
                  max={12}
                  step={0.1}
                  onSet={(gainDb) => update({ gainDb })}
                />
              </Field>
              <Field label="After cue">
                <select
                  aria-label="After cue"
                  value={cue.after}
                  onChange={(e) => update({ after: e.target.value as ShowCue['after'] })}
                >
                  <option value="hold">Hold</option>
                  <option value="advance">Advance</option>
                </select>
              </Field>
              <Field label={cue.link ? 'Tempo map' : 'Tempo (BPM)'}>
                {cue.link ? (
                  <span className="show-tempo">
                    {cue.link.tempo.length} tempo {cue.link.tempo.length === 1 ? 'point' : 'points'}
                  </span>
                ) : (
                  <Num
                    label="Cue tempo"
                    value={cue.bpm ?? 120}
                    min={20}
                    max={400}
                    step={0.01}
                    onSet={(bpm) => update({ bpm })}
                  />
                )}
              </Field>
            </div>
            <div className="show-add">
              <Field label="Live instrument">
                <select
                  aria-label="Live instrument"
                  value={cue.patchId ?? ''}
                  onChange={(e) => update({ patchId: e.target.value || undefined, carry: false })}
                >
                  <option value="">Backing only</option>
                  {cue.patchId && !instruments.some((t) => t.id === cue.patchId) && (
                    <option value={cue.patchId}>Unavailable instrument</option>
                  )}
                  {instruments.map((t) => (
                    <option value={t.id} key={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Stage notes">
                <TextBox
                  label="Stage notes"
                  maxLength={512}
                  value={cue.notes}
                  onSet={(notes) => update({ notes })}
                />
              </Field>
            </div>
            {cue.patchId && (
              <>
                <label>
                  <input
                    type="checkbox"
                    checked={!!cue.carry}
                    onChange={(e) => update({ carry: e.target.checked })}
                  />{' '}
                  Carry held notes and tails into the same live instrument
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={midi}
                    disabled={!u.midi.inputConnected}
                    onChange={(e) => enable(e.target.checked)}
                  />{' '}
                  Use connected MIDI input for live instruments in this show
                </label>
                <small>
                  {u.midi.inputConnected
                    ? 'Local input only.'
                    : 'Connect a device in MIDI settings first or use the keys during playback.'}{' '}
                  A different patch always inserts a manual hold.
                </small>
              </>
            )}
            <div className="show-actions">
              <Btn title="Move cue up" disabled={index === 0 || !editable} onClick={() => move(index - 1)}>
                <ArrowUp />
              </Btn>
              <Btn
                title="Move cue down"
                disabled={index === data.length - 1 || !editable}
                onClick={() => move(index + 1)}
              >
                <ArrowDown />
              </Btn>
              <Btn
                title="Remove cue"
                disabled={!editable}
                onClick={() => {
                  const items = set.items.filter((t) => t.id !== cue.id)
                  if (change({ ...set, items }, 'Remove show cue'))
                    select(Math.min(Math.max(items.length - 1, 0), index))
                }}
              >
                <Trash2 />
                Remove cue
              </Btn>
            </div>
          </section>
        )}
        <small>
          Space starts or pauses. Page Up and Page Down change cues. Escape stops playback. During a show, cue
          selection starts that cue immediately after its media passes the check.
        </small>
      </div>
    </Dialog>
  )
}
function positionName(index: number, length: number) {
  return length ? 'Cue ' + index + ' / ' + length : 'Empty set'
}
