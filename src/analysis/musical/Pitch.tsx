import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  AudioLines,
  ChevronLeft,
  ChevronRight,
  Headphones,
  LockKeyhole,
  Maximize2,
  Minimize2,
  Redo2,
  Scissors,
  Square,
  Undo2,
  Unlock,
} from 'lucide-react'
import { analyze } from '../jobs'
import { region } from '../render'
import { clamp, clock, findClip } from '../../domain'
import { pitchToMidi, type Contour, type Pitch as Reading } from '../music'
import { median } from '../align'
import { Waveform } from '../../ui/waveform'
import { dry } from '../sync/verify'
import { names, scales } from '../../notes'
import { Btn, Field, Num } from '../../ui/common'
import { RATE, type AudioClip, type Range } from '../../model'
import { chordLabel } from '../../harmony/resolve'
import { analysisKey, AnalysisRange, selectedRange, type Selected } from './range'
import { previewEdits, renderCorrection } from './correction'
import type { TuningSettings } from './tuning'
import { pitchOf } from './pitchDetection'
import { VocalGraph, describe } from './VocalGraph'
import type { VocalPlan, VocalBlock } from './vocal-state'
import {
  adjustNote,
  beginPlan,
  canMerge,
  changesFor,
  chordFor,
  clearNotes,
  editedContour,
  editLimit,
  mergeNote,
  moveNote,
  noteKey,
  pitchTarget,
  planTune,
  reopen,
  resetNote,
  resumePlan,
  splitNote,
  timingLimits,
} from './note-edit'
import './musical.css'
import { useAuditionSpace } from '../../ui/audition-space'
import { sharedTone } from '../../vocal/settings'
import './vocal.css'

const ranges = [
  { name: 'Full · 40–1,400 Hz', minHz: 40, maxHz: 1400 },
  { name: 'Low · 25–320 Hz', minHz: 25, maxHz: 320 },
  { name: 'Voice · 65–900 Hz', minHz: 65, maxHz: 900 },
  { name: 'High · 140–2,200 Hz', minHz: 140, maxHz: 2200 },
]
const perPage = 24
const modes = ['a', 'b', 'difference'] as const
const labels = ['Original A', 'Corrected B', 'Difference A minus B']
const message = (error: unknown) => (error instanceof Error ? error.message : String(error))
const blockedText = 'The range or source changed. Track pitch again to edit the new selection.'
type Version = { plan: VocalPlan; index: number }
type Draft = Version & {
  data: Contour
  past: Version[]
  future: Version[]
  original: boolean
  selection: boolean
  channel?: number
}
type Preview = Awaited<ReturnType<typeof previewEdits>>
type Scope = 'phrase' | 'solo' | 'full'

/** Keep a small number of recent analysis drafts in this tab. Preview PCM
 * is owned by the mounted editor only and never enters this map. */
const recent = new WeakMap<Selected['u'], Map<string, Draft>>()
function keep(u: Selected['u'], key: string, draft: Draft) {
  let saved = recent.get(u)
  if (!saved) {
    saved = new Map()
    recent.set(u, saved)
  }
  saved.delete(key)
  saved.set(key, draft)
  if (saved.size > 4) saved.delete(saved.keys().next().value!)
}
function listenRange(clip: AudioClip, draft: Draft, scope: Scope): Range {
  const { data, index, plan } = draft
  const note = plan.notes[index]
  const anchor = clip.start + data.start,
    stop = clip.start + data.stop
  if (scope === 'solo')
    return {
      start: clip.start + Math.min(note.start, note.outStart),
      end: clip.start + Math.max(note.end, note.outEnd),
    }
  if (scope === 'full') return { start: anchor, end: stop }
  const size = Math.min(RATE * 4, stop - anchor)
  const start = clamp(clip.start + Math.min(note.start, note.outStart) - RATE / 4, anchor, stop - size)
  return { start, end: start + size }
}

function PitchEditor({ u, c, identity }: Selected & { identity: string }) {
  const [draft, update] = useState<Draft | undefined>(() => recent.get(u)?.get(identity))
  const [selection, setSelection] = useState(
    () => draft?.selection ?? !!(u.range && u.range.start < c.start + c.length && u.range.end > c.start),
  )
  const [channel, setChannel] = useState<number | undefined>(draft?.channel)
  const [range, setRange] = useState(draft?.plan.range ?? 0)
  const [bends, setBends] = useState(false)
  const [edited, setEdited] = useState(false)
  const [expanded, expand] = useState(false)
  const [scope, chooseScope] = useState<Scope>('phrase')
  const [preview, prepared] = useState<Preview>()
  const [checked, measured] = useState<Reading[]>()
  const ticket = useRef(0)
  const [notice, inform] = useState('')
  const [error, fail] = useState('')
  const { data, plan, index = 0 } = draft ?? {}
  const current = plan?.notes[index]
  const start = Math.floor(index / perPage) * perPage
  const active = u.pairOwner === 'tuning'
  const blocked = !!(
    (u.audition && !active) ||
    u.timingLocked ||
    u.stretches.busy ||
    u.job ||
    u.writer.active
  )
  const track = findClip(u.song, c.id)?.track
  const locked = !!(track?.locked || u.files.readOnly)
  const canPlay = typeof AudioContext === 'function' && typeof AudioWorkletNode === 'function'
  const original = useMemo(() => reopen(c, u.project.assets), [c, u.project.assets])
  const source = draft?.original ? original : c
  const estimate = useMemo(() => (data?.notes.length ? noteKey(data.notes) : undefined), [data])
  const changes = useMemo(() => (data && plan ? changesFor(data, plan) : undefined), [data, plan])
  const dirty = !!changes?.count
  const limitation = useMemo(
    () =>
      source && data ? editLimit(source, u.project.assets[source.assetId], data, !!changes?.timing) : '',
    [source, u.project.assets, data, changes?.timing],
  )
  const ch = !!u.song.chords?.some((chord) => chord.quality !== 'none')
  const attached = current && chordFor(u.song.chords ?? [], u.map, c.start, current)
  let stale = false
  const limits = () => {
    const target = selectedRange(u, c, selection)
    return { ...target, end: Math.min(target.end, target.start + 90 * RATE) }
  }
  const truncated =
    !!data &&
    data.stop === data.start + 90 * RATE &&
    data.stop < Math.min(c.length, selection && u.range ? u.range.end - c.start : c.length)
  if (draft)
    try {
      const bounds = limits()
      stale =
        !source ||
        draft.plan.range !== range ||
        draft.channel !== channel ||
        draft.selection !== selection ||
        bounds.start !== draft.data.start ||
        bounds.end !== draft.data.stop
    } catch {
      stale = true
    }
  const monitor = draft && current ? listenRange(c, draft, scope) : undefined
  const verification = useMemo(() => {
    if (!checked || !current || !plan) return
    const margin = Math.min(
      (current.outEnd - current.outStart) / 4,
      Math.max(480, plan.settings.transitionMs * 48),
    )
    const middle = checked.filter(
      (p) => p.frame >= current.outStart + margin && p.frame < current.outEnd - margin,
    )
    if (!middle.length) return 'No stable pitch measured inside this note.'
    const p = median(middle.map(pitchOf))
    const deviation = 100 * (p - pitchTarget(current, plan.settings))
    return (
      'Measured B · ' +
      (440 * 2 ** ((p - 69) / 12)).toFixed(2) +
      ' Hz · ' +
      (deviation >= 0 ? '+' : '') +
      deviation.toFixed(1) +
      ' ct from target'
    )
  }, [checked, current, plan])
  const originalWave = useMemo(() => source && dry(source), [source])
  useLayoutEffect(
    () => () => {
      ticket.current++
      u.endAudition('tuning')
    },
    [u],
  )
  useLayoutEffect(() => {
    if (stale || (blocked && active)) u.endAudition('tuning')
  }, [u, stale, blocked, active])
  useLayoutEffect(() => {
    if (!expanded) return
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented && !u.job && !u.panel) {
        e.preventDefault()
        expand(false)
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [expanded, u])

  function stop() {
    ticket.current++
    u.endAudition('tuning')
  }
  function reset() {
    stop()
    fail('')
    inform('')
    prepared(undefined)
    measured(undefined)
  }
  function save(next: Draft) {
    keep(u, identity, next)
    update(next)
  }
  function commit(next: VocalPlan, at = index) {
    if (!draft || !plan || blocked) return
    reset()
    if (next === plan) return
    save({
      ...draft,
      plan: next,
      index: clamp(at, 0, next.notes.length - 1),
      past: [...draft.past.slice(-63), { plan, index }],
      future: [],
    })
  }
  function undo(forward = false) {
    if (!draft || !plan || blocked) return
    const { past, future } = draft
    const from = forward ? future : past
    const target = from.at(-1)
    if (!target) return
    reset()
    save({
      ...draft,
      ...target,
      past: forward ? [...past, { plan, index }] : past.slice(0, -1),
      future: forward ? future.slice(0, -1) : [...future, { plan, index }],
    })
  }
  function adjust(values: Partial<TuningSettings>) {
    if (plan) commit({ ...plan, settings: { ...plan.settings, ...values } })
  }
  function focus(i: number, seek = true) {
    if (!draft || !plan?.notes[i]) return
    stop()
    fail('')
    inform('')
    save({ ...draft, index: i })
    if (seek) u.seekVisible(c.start + plan.notes[i].outStart)
  }
  function setNote(values: Partial<Pick<VocalBlock, 'target' | 'vibrato' | 'formant'>>, i = index) {
    if (plan) commit(adjustNote(plan, i, values), i)
  }
  function split(i: number, at: number) {
    if (!draft || !plan) return
    try {
      commit(splitNote(draft.data, plan, i, at), i + 1)
    } catch (e) {
      fail(message(e))
    }
  }
  function merge() {
    if (!draft || !plan) return
    try {
      commit(mergeNote(draft.data, plan, index))
    } catch (e) {
      fail(message(e))
    }
  }
  function tune(preset?: 'natural' | 'hard') {
    if (!data || !plan) return
    const result = planTune(
      data,
      plan,
      c.start,
      u.map,
      plan.useChords && ch ? u.song.chords : undefined,
      preset,
    )
    commit(result)
    if (!result.notes.some((n) => !n.protect && n.confidence >= result.confidence / 100))
      inform('No editable notes met the confidence threshold.')
    else if (!changesFor(data, result).count) inform('The selected targets already match the measured notes.')
  }
  function scan(reopenSaved = false) {
    reset()
    void u.work(reopenSaved ? 'Reopen original vocal edits' : 'Track monophonic pitch', async (job) => {
      const remembered = reopenSaved && original ? c.vocalEdit : undefined
      const input = remembered ? original! : c
      const detect = remembered?.range ?? range
      const { minHz, maxHz } = ranges[detect]
      const chosen = remembered?.reference ?? channel
      const selected = remembered ? false : selection
      const options = { ...selectedRange(u, c, selected), channel: chosen, minHz, maxHz }
      const result = await analyze('pitch', { region: region(u, input), options }, job)
      job.signal?.throwIfAborted()
      if (findClip(u.song, c.id)?.clip !== c) throw Error('The clip changed. Scan again.')
      const plan = remembered ? resumePlan(remembered) : beginPlan(result, detect)
      const key = sharedTone(u.song, track, u.map.frameToTick(c.start + result.start))
      if (!remembered && key) {
        plan.root = key.root
        plan.scale = key.scale
        plan.custom = key.custom
        plan.useChords = key.useChords
      }
      save({
        data: result,
        index: 0,
        plan,
        past: [],
        future: [],
        selection: selected,
        channel: chosen,
        original: !!remembered,
      })
      setSelection(selected)
      setChannel(chosen)
      setRange(detect)
      chooseScope('phrase')
      if (remembered) inform('Editing the dry original. Printing replaces this section in one undoable step.')
      else if (key?.insert)
        inform(
          'Targets from Vocal tune. The editor previews dry audio. The track insert remains active after printing.',
        )
      else if (key) inform('Using the project key at the start of the selection.')
    })
  }
  useAuditionSpace(
    u,
    'tuning',
    preview,
    preview && !blocked && !stale ? (mode, frame) => audition(preview, mode, scope, frame) : undefined,
  )
  function audition(p: Preview, mode: (typeof modes)[number], nextScope: Scope, frame?: number) {
    if (!draft || blocked || stale) return
    if (active && mode === u.auditionMode && nextScope === scope) {
      stop()
      return
    }
    chooseScope(nextScope)
    const window = listenRange(c, draft, nextScope)
    void u.run(() => u.auditionPair(p.a, p.b, mode, 0, window, 'tuning', p.additional, frame))
  }
  async function prepare(solo = false) {
    if (!draft || !changes || !source || !current || limitation || stale || blocked) return
    if (solo && preview) {
      audition(preview, dirty ? 'b' : 'a', 'solo')
      return
    }
    reset()
    const serial = ticket.current
    let ready: Preview | undefined
    await u.work('Prepare corrected preview', async (job) => {
      const fresh = await previewEdits(u, c, draft.data, changes.pitch, { source, plan: draft.plan }, job)
      job.signal?.throwIfAborted()
      if (serial !== ticket.current) return
      ready = fresh
      prepared(fresh)
    })
    if (solo && ready && serial === ticket.current && !u.job && !u.timingLocked && !u.audition)
      audition(ready, dirty ? 'b' : 'a', 'solo')
  }
  function verify() {
    const saved = preview?.prepared
    const clip = preview?.b.tracks[0]?.clips[0]
    if (!saved || clip?.kind !== 'audio' || blocked || stale) return
    stop()
    const serial = ticket.current
    void u.work('Measure corrected notes', async (job) => {
      const options = { ...ranges[saved.plan.range], channel: saved.contour.channel }
      const result = await analyze('pitch', { region: { clip, pcm: saved.samples.pcm }, options }, job)
      job.signal?.throwIfAborted()
      if (serial === ticket.current && findClip(u.song, c.id)?.clip === c)
        measured(result.points.map((p) => ({ ...p, frame: p.frame + saved.contour.start })))
    })
  }
  function print() {
    if (!draft || !changes || !dirty || !source || locked || limitation || stale || blocked) return
    stop()
    if (!u.writable()) return
    void u.work('Correct pitch', (job) =>
      renderCorrection(u, c, draft.data, changes.pitch, draft.plan.settings, job, {
        source,
        plan: draft.plan,
        prepared: preview?.prepared,
      }),
    )
  }
  function restore() {
    if (!original || blocked || locked || c.picture) return
    reset()
    u.edit('Restore dry vocal original', (song) => {
      const old = findClip(song, c.id)
      if (!old || old.track.locked || old.clip.kind !== 'audio' || old.clip.assetId !== c.assetId)
        throw Error('This source changed. Reopen the clip before restoring.')
      old.track.clips[old.track.clips.findIndex((t) => t.id === c.id)] = original
    })
  }
  function extract() {
    if (!draft || stale || blocked) return
    reset()
    const measured = edited ? editedContour(draft.data, draft.plan) : draft.data
    let key = ''
    u.edit('Extract pitch to notes', (s) => {
      key = pitchToMidi(s, c, measured.notes, bends ? measured.points : undefined).id
    })
    const part = u.song.tracks.find((t) => t.id === key)
    if (part) {
      u.dock = 'piano'
      u.select(part.id, part.clips[0].id)
      u.alert('MIDI notes created on a muted instrument. Unmute to listen.')
    }
  }
  const available = !!current && !!plan && !!data && !!draft
  const partial = !!(selection && u.range && (u.range.start > c.start || u.range.end < c.start + c.length))
  const selectedAt = u.position - c.start
  const splitHere =
    !!current && selectedAt >= current.outStart + 0.04 * RATE && selectedAt <= current.outEnd - 0.04 * RATE
  const splitFrame = current
    ? splitHere
      ? selectedAt
      : Math.round((current.outStart + current.outEnd) / 2)
    : 0
  const enabled = !blocked && !limitation && !stale
  return (
    <div
      className={'pitch-editor musical padded ve-editor' + (expanded ? ' ve-expanded' : '')}
      onKeyDown={(e) => {
        if (
          (e.ctrlKey || e.metaKey) &&
          e.key.toLowerCase() === 'z' &&
          draft &&
          !(e.target instanceof HTMLInputElement)
        ) {
          e.stopPropagation()
          e.preventDefault()
          undo(e.shiftKey)
        }
      }}
    >
      <div className="ve-bar">
        <Btn
          title="Track pitch"
          className={available ? '' : 'primary'}
          disabled={blocked}
          onClick={() => scan()}
        >
          <AudioLines />
          Track pitch
        </Btn>
        <AnalysisRange
          u={u}
          c={c}
          selection={selection}
          setSelection={setSelection}
          channel={channel}
          setChannel={setChannel}
        />
        <select aria-label="Detection range" value={range} onChange={(e) => setRange(+e.target.value)}>
          {ranges.map((r, i) => (
            <option key={i} value={i}>
              {r.name}
            </option>
          ))}
        </select>
        {original && (
          <>
            <Btn title="Reopen edits from original" disabled={blocked || partial} onClick={() => scan(true)}>
              Reopen edits
            </Btn>
            <Btn
              title="Restore original audio"
              disabled={blocked || locked || partial || !!c.picture}
              onClick={restore}
            >
              Restore original
            </Btn>
          </>
        )}
        {available && (
          <>
            <div className="spacer" />
            <Btn title="Undo note edit" disabled={blocked || !draft.past.length} onClick={() => undo()}>
              <Undo2 />
            </Btn>
            <Btn title="Redo note edit" disabled={blocked || !draft.future.length} onClick={() => undo(true)}>
              <Redo2 />
            </Btn>
            <Btn title="Prepare tuning preview" disabled={!enabled || !dirty} onClick={() => void prepare()}>
              <Headphones />
              Preview
            </Btn>
            <Btn
              title="Correct pitch"
              className="primary"
              disabled={!enabled || locked || !dirty || !!c.picture}
              onClick={print}
            >
              Correct pitch
            </Btn>
            <Btn
              title={expanded ? 'Collapse pitch editor' : 'Expand pitch editor'}
              onClick={() => expand(!expanded)}
            >
              {expanded ? <Minimize2 /> : <Maximize2 />}
            </Btn>
          </>
        )}
      </div>
      {!data && (
        <div className="ve-intro">
          <strong>{original ? 'This clip has saved vocal edits' : 'Edit pitch and timing'}</strong>
          <small>
            {original
              ? 'Reopen the saved targets or track the printed audio as a fresh performance.'
              : 'Choose a single voice or instrument. Track pitch to move, tune and protect individual notes. Each scan covers up to 90 seconds.'}
          </small>
          <div className="ve-bar">
            <Btn title="Vocal studio" onClick={() => u.open('vocal')}>
              Vocal studio
            </Btn>
            <Btn title="Backing vocals" onClick={() => u.open('backing')}>
              Backing vocals
            </Btn>
          </div>
        </div>
      )}
      {data && !current && (
        <small>No stable monophonic notes found. Try a different range or source channel.</small>
      )}
      {partial && original && (
        <small>Clear Time selection to reopen or restore the full saved section.</small>
      )}
      {c.vocalEdit && !original && (
        <small>Clip geometry changed after printing. Track pitch to start a new edit.</small>
      )}
      {(error || stale) && (
        <small role="alert" className="ve-error">
          {error || blockedText}
        </small>
      )}
      {notice && <small role="status">{notice}</small>}
      {limitation && <small className="ve-error">{limitation}</small>}
      {truncated && (
        <small>Only the first 90 seconds of this interval are shown. Select a later range to continue.</small>
      )}
      {available && (
        <>
          <div className="ve-bar ve-auto">
            <Btn title="Natural tuning" disabled={blocked} onClick={() => tune('natural')}>
              Natural
            </Btn>
            <Btn title="Hard tuning" disabled={blocked} onClick={() => tune('hard')}>
              Hard
            </Btn>
            <select
              aria-label="Tuning root"
              value={plan.root}
              onChange={(e) => commit({ ...plan, custom: undefined, root: +e.target.value })}
            >
              {names.map((name, i) => (
                <option key={name} value={i}>
                  {name}
                </option>
              ))}
            </select>
            <select
              aria-label="Tuning scale"
              value={plan.custom ? 'Custom' : plan.scale}
              onChange={(e) => commit({ ...plan, custom: undefined, scale: e.target.value })}
            >
              {plan.custom && (
                <option value="Custom">
                  Custom · {names.filter((_, i) => plan.custom! & (1 << i)).join(' ')}
                </option>
              )}
              {Object.keys(scales).map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
            {estimate && estimate.key !== 'Uncertain' ? (
              <Btn
                title={'Use ' + estimate.key + ' · detected key'}
                onClick={() => {
                  const top = estimate.keys[0]
                  commit({ ...plan, custom: undefined, root: top.root, scale: top.minor ? 'Minor' : 'Major' })
                }}
              >
                Use {estimate.key}
              </Btn>
            ) : (
              <small>Key uncertain</small>
            )}
            {ch && (
              <label>
                <input
                  type="checkbox"
                  checked={!!plan.useChords}
                  onChange={(e) => commit({ ...plan, useChords: e.target.checked })}
                />
                Project chords
              </label>
            )}
            <Btn title="Auto-tune notes" disabled={blocked} onClick={() => tune()}>
              Auto-tune notes
            </Btn>
            <Btn
              title="Clear corrections"
              disabled={
                blocked ||
                !plan.notes.some(
                  (n) => n.target !== undefined || n.outStart !== n.start || n.outEnd !== n.end,
                )
              }
              onClick={() => commit(clearNotes(plan))}
            >
              Clear
            </Btn>
            <small>
              {changes?.count} of {plan.notes.length} changed
            </small>
          </div>
          {preview && monitor && (
            <div className="ve-bar ve-listen">
              {canPlay && (
                <>
                  <select
                    aria-label="Tuning preview range"
                    value={scope}
                    onChange={(e) => {
                      stop()
                      chooseScope(e.target.value as Scope)
                    }}
                  >
                    <option value="phrase">Around note</option>
                    <option value="solo">Solo note</option>
                    <option value="full">Full scan</option>
                  </select>
                  {modes.map((mode, i) => (
                    <Btn
                      key={mode}
                      title={labels[i]}
                      active={active && mode === u.auditionMode}
                      disabled={blocked || (!dirty && mode !== 'a')}
                      onClick={() => audition(preview, mode, scope)}
                    >
                      {i === 2 ? 'Difference' : labels[i]}
                    </Btn>
                  ))}
                  <Btn title="Stop tuning preview" disabled={!active} onClick={stop}>
                    <Square />
                  </Btn>
                  <small>
                    Monitor {+preview.a.master.gainDb.toFixed(1)} dB · {clock(monitor.start)} –{' '}
                    {clock(monitor.end)}
                  </small>
                </>
              )}
              {preview.prepared && (
                <Btn title="Measure preview" onClick={verify} disabled={!enabled || !!checked}>
                  Measure preview
                </Btn>
              )}
              {verification && (
                <small className="ve-verified" role="status">
                  {verification}
                </small>
              )}
            </div>
          )}
          <div className="ve-workspace">
            <VocalGraph
              u={u}
              c={c}
              data={data}
              measured={checked}
              plan={plan}
              current={index}
              focus={focus}
              commit={commit}
              split={split}
              undo={undo}
              stop={stop}
              issue={inform}
            />
            <section className="ve-selection" aria-label="Selected pitch note">
              <div className="ve-bar">
                <Btn title="Previous note" disabled={index === 0} onClick={() => focus(index - 1)}>
                  <ArrowLeft />
                </Btn>
                <strong>
                  {index + 1} · {describe(pitchOf(current))}
                </strong>
                <Btn
                  title="Next note"
                  disabled={index >= plan.notes.length - 1}
                  onClick={() => focus(index + 1)}
                >
                  <ArrowRight />
                </Btn>
                {canPlay && (
                  <Btn title="Solo note" disabled={!enabled} onClick={() => prepare(true)}>
                    <Headphones />
                    Solo
                  </Btn>
                )}
              </div>
              {expanded && source && originalWave && (
                <div className="ve-detail">
                  <small>
                    Original · {(440 * 2 ** ((pitchOf(current) - 69) / 12)).toFixed(2)} Hz ·{' '}
                    {((current.end - current.start) / 48).toFixed(1)} ms
                  </small>
                  <Waveform
                    c={originalWave}
                    pcm={u.sources[source.assetId]}
                    map={u.map}
                    offset={current.start}
                    pps={(RATE * 360) / (current.end - current.start)}
                    w={360}
                    h={52}
                    tint="#97d4e5"
                  />
                  <small>
                    Target · {(440 * 2 ** ((pitchTarget(current, plan.settings) - 69) / 12)).toFixed(2)} Hz ·{' '}
                    {((current.outEnd - current.outStart) / 48).toFixed(1)} ms
                  </small>
                </div>
              )}
              <div className="ve-fields">
                <Field label="Target · MIDI">
                  <Num
                    label="Target pitch"
                    step={0.01}
                    min={Math.max(0, current.midi - 23)}
                    max={Math.min(127, current.midi + 23)}
                    value={current.target ?? pitchOf(current)}
                    digits={2}
                    disabled={current.protect}
                    onSet={(target) => setNote({ target })}
                  />
                </Field>
                <Field label="Vibrato %">
                  <Num
                    label="Note vibrato"
                    min={0}
                    max={200}
                    value={current.vibrato ?? 100 - plan.settings.flatten}
                    disabled={current.protect}
                    onSet={(vibrato) => setNote({ vibrato })}
                  />
                </Field>
                <Field label="Formant · st">
                  <Num
                    label="Note formant"
                    step={0.1}
                    min={-12}
                    max={12}
                    value={current.formant ?? 0}
                    disabled={current.protect}
                    onSet={(formant) => setNote({ formant })}
                  />
                </Field>
              </div>
              <div className="ve-fields ve-two">
                {(['start', 'end'] as const).map((edge) => {
                  const position = edge === 'start' ? current.outStart : current.outEnd
                  const { low, high } = timingLimits(data, plan, index, edge)
                  return (
                    <Field key={edge} label={edge === 'start' ? 'Start · ms' : 'End · ms'}>
                      <Num
                        label={edge === 'start' ? 'Note start' : 'Note end'}
                        value={position / 48}
                        min={(position + low) / 48}
                        max={(position + high) / 48}
                        step={0.1}
                        digits={3}
                        disabled={!low && !high}
                        onSet={(v) =>
                          commit(moveNote(data, plan, index, edge, Math.round(v * 48) - position))
                        }
                      />
                    </Field>
                  )
                })}
              </div>
              <div className="ve-bar ve-tools">
                <Btn
                  title="Protect original"
                  active={!!current.protect}
                  onClick={() => commit(resetNote(data, plan, index, !current.protect))}
                >
                  {current.protect ? <LockKeyhole /> : <Unlock />}Protect
                </Btn>
                <Btn title="Restore note" onClick={() => commit(resetNote(data, plan, index))}>
                  Restore
                </Btn>
                <Btn
                  title={splitHere ? 'Split at playhead' : 'Split at center'}
                  disabled={
                    current.protect ||
                    Math.min(current.outEnd - current.outStart, current.end - current.start) < 3840
                  }
                  onClick={() => split(index, splitFrame)}
                >
                  <Scissors />
                  Split
                </Btn>
                <Btn
                  title="Merge with next note"
                  disabled={!canMerge(current, plan.notes[index + 1])}
                  onClick={merge}
                >
                  Merge
                </Btn>
              </div>
              <small>
                {Math.round(current.confidence * 100)}% confidence {attached && ' · ' + chordLabel(attached)}{' '}
                · {current.protect ? 'Protected' : 'Result ' + describe(pitchTarget(current, plan.settings))}
              </small>
            </section>
          </div>
          <div className="ve-bar musical-controls">
            <Field label="Strength %">
              <Num
                label="Correction strength"
                value={plan.settings.strength}
                min={0}
                max={100}
                onSet={(strength) => adjust({ strength })}
              />
            </Field>
            <Field label="Flatten %">
              <Num
                label="Flatten vibrato"
                value={plan.settings.flatten}
                min={0}
                max={100}
                onSet={(flatten) => adjust({ flatten })}
              />
            </Field>
            <Field label="Transition · ms">
              <Num
                label="Transition length"
                value={plan.settings.transitionMs}
                min={2}
                max={150}
                onSet={(transitionMs) => adjust({ transitionMs })}
              />
            </Field>
            <Field label="Confidence %">
              <Num
                label="Minimum confidence"
                value={plan.confidence}
                min={0}
                max={100}
                onSet={(confidence) => commit({ ...plan, confidence })}
              />
            </Field>
            <label>
              <input
                type="checkbox"
                checked={plan.settings.formants}
                onChange={(e) => adjust({ formants: e.target.checked })}
              />{' '}
              Preserve formants
            </label>
            <div className="spacer" />
            <label>
              <input type="checkbox" checked={edited} onChange={(e) => setEdited(e.target.checked)} />
              Use edits
            </label>
            <label>
              <input type="checkbox" checked={bends} onChange={(e) => setBends(e.target.checked)} /> Include
              bends
            </label>
            <Btn title="Extract MIDI" disabled={blocked || stale || u.files.readOnly} onClick={extract}>
              Extract MIDI
            </Btn>
          </div>
          <div className="ve-bar">
            <small>
              Drag up or down for pitch, sideways to move. Drag edges for timing. Alt gives cents.
              Double-click to split. Yellow shows the proposal.
              {checked && ' Cyan shows the measured preview.'}
            </small>
            <small>
              Ch {data.channel + 1} · {clock(c.start + data.start)} – {clock(c.start + data.stop)}
            </small>
            {estimate && estimate.key !== 'Uncertain' && (
              <small>Key confidence {Math.round(100 * estimate.keyScore)}%</small>
            )}
          </div>
          {!canPlay && (
            <small>Live auditions require Web Audio and AudioWorklet. Offline edits remain available.</small>
          )}
          {(c.picture || locked) && (
            <small>
              {c.picture ? 'Detach picture' : 'Unlock the track or open a writable copy'} to print
              corrections.
            </small>
          )}
          <div className="ve-bar">
            {plan.notes.length > perPage && (
              <>
                <Btn title="Previous pitch notes" disabled={!start} onClick={() => focus(start - perPage)}>
                  <ChevronLeft />
                </Btn>
                <span>
                  {start + 1}–{Math.min(start + perPage, plan.notes.length)} of {plan.notes.length}
                </span>
                <Btn
                  title="Next pitch notes"
                  disabled={start + perPage >= plan.notes.length}
                  onClick={() => focus(start + perPage)}
                >
                  <ChevronRight />
                </Btn>
              </>
            )}
            <small>
              Offsets in semitones from the nearest note · Split keeps targets. Merge keeps the first target.
              Protect resets the original note and its linked timing.
            </small>
          </div>
          <div className="pitch-notes">
            {plan.notes.slice(start, start + perPage).map((n, j) => {
              const i = start + j,
                active = n.target !== undefined
              return (
                <div className={'flex' + (i === index ? ' chosen' : '')} key={i}>
                  <input
                    type="checkbox"
                    aria-label={'Correct note ' + (i + 1)}
                    disabled={n.protect}
                    checked={active}
                    onChange={(e) => setNote({ target: e.target.checked ? n.midi : undefined }, i)}
                  />
                  <button
                    onClick={() => focus(i)}
                    title={clock(c.start + n.outStart) + ' · confidence ' + n.confidence.toFixed(3)}
                  >
                    {describe(n.midi)} {n.cents > 0 ? '+' : ''}
                    {n.cents.toFixed(1)} ct
                  </button>
                  <small>{Math.round(n.confidence * 100)}%</small>
                  <Num
                    label={'Pitch offset ' + (i + 1)}
                    disabled={n.protect}
                    value={n.target === undefined ? 0 : n.target - n.midi}
                    step={0.01}
                    min={Math.max(-n.midi, -23)}
                    max={Math.min(127 - n.midi, 23)}
                    onSet={(v) => setNote({ target: n.midi + v }, i)}
                  />
                  {active && <b>→ {describe(pitchTarget(n, plan.settings))}</b>}
                </div>
              )
            })}
          </div>
        </>
      )}
    </div>
  )
}

export function Pitch(props: Selected) {
  const identity = props.u.project.id + '|' + analysisKey(props.c)
  return <PitchEditor key={identity} identity={identity} {...props} />
}
