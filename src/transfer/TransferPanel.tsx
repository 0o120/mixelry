import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowRight, FolderOpen, Import } from 'lucide-react'
import { Btn, Dialog, Field, type Props } from '../ui/common'
import { head } from '../domain'
import type { Job } from '../model'
import { processorIssues } from '../processors'
import { loadProject, unpackProject } from '../storage'
import { clipsOnly, complete, planTransfer, type Parts, type Request } from './plan'
import { applyTransfer, type Incoming } from './stage'
import './transfer.css'

const partNames: Record<keyof Parts, string> = {
  clips: 'Clips and takes',
  automation: 'Track automation',
  balance: 'Levels and pan',
  processing: 'Instruments and effects',
  routing: 'Outputs and sends',
}
const message = (e: unknown) => (e instanceof Error ? e.message : String(e))
const count = (n: number, text: string) => n + ' ' + text + (n === 1 ? '' : 's')

export function TransferPanel({ u, initial, onBack }: Props & { initial?: Incoming; onBack?: () => void }) {
  const [pending, setPending] = useState('')
  const [progress, update] = useState(0)
  const [error, fail] = useState('')
  const [origin, setOrigin] = useState<Incoming | undefined>(initial)
  const [rev, chooseRev] = useState(initial?.project.head ?? '')
  const [picks, select] = useState(new Map<string, string>())
  const [parts, include] = useState(complete)
  const [basis, place] = useState<Request['placement']['basis']>('seconds')
  const [atHead, insert] = useState(false)
  const [feeders, feed] = useState(true)
  const [withChords, copyChords] = useState(false)
  const [filter, search] = useState('')
  const [index, jump] = useState(0)
  const [playhead] = useState(() => Math.max(0, Math.round(u.cursor())))
  const controller = useRef<AbortController>(undefined)
  const opener = useRef<HTMLInputElement>(null)
  const base = u.song
  const revision = useMemo(() => origin?.project.revisions.find((r) => r.id === rev), [origin, rev])
  const source = revision?.song
  useEffect(
    () => () => {
      controller.current?.abort()
    },
    [],
  )
  const { plan, problem } = useMemo(() => {
    if (!picks.size || !source || !origin) return {}
    try {
      return {
        plan: planTransfer(base, u.project.assets, source, origin.project.assets, {
          picks,
          parts,
          placement: { basis, offset: atHead ? playhead : 0 },
          contributors: feeders,
          chords: withChords,
        }),
      }
    } catch (e) {
      return { problem: message(e) }
    }
  }, [picks, source, origin, base, u.project.assets, parts, basis, atHead, playhead, feeders, withChords])
  const blocked = u.files.readOnly
    ? u.files.readOnlyReason
    : u.timingLocked || u.audition || u.writer.active || u.editing
      ? 'Finish recording, preview or the active edit first.'
      : ''
  const start = async (label: string, fn: (job: Job) => Promise<void>) => {
    if (controller.current || blocked) return
    const stop = (controller.current = new AbortController())
    const { signal } = stop
    setPending(label)
    update(0)
    fail('')
    try {
      await fn({
        signal,
        progress: (p) => {
          if (!signal.aborted) update(p)
        },
      })
    } catch (e) {
      if (!signal.aborted) fail(message(e))
    } finally {
      if (controller.current === stop) {
        controller.current = undefined
        setPending('')
      }
    }
  }
  const reset = (next?: Incoming) => {
    setOrigin(next)
    copyChords(false)
    chooseRev(next ? head(next.project).id : '')
    select(new Map())
    include(complete)
    search('')
    jump(0)
    fail('')
    insert(false)
    place('seconds')
    feed(true)
  }
  const inspect = (input: File | string) =>
    void start('Checking project and original media', async (job) => {
      const incoming = typeof input === 'string' ? await loadProject(input) : await unpackProject(input, job)
      job.signal?.throwIfAborted()
      reset(incoming)
    })
  const target = (key: string, value?: string) => {
    const next = new Map(picks)
    if (value === undefined) next.delete(key)
    else next.set(key, value)
    select(next)
    fail('')
  }
  const tracks = (source?.tracks ?? []).filter((t) =>
    (t.name + ' ' + t.kind).toLowerCase().includes(filter.trim().toLowerCase()),
  )
  const pageSize = 40
  const other = u.files.recent.filter((p) => p.id !== u.project.id)
  const mixed = plan?.media.filter((a) => a.rate !== base.rate) ?? []
  const warnings = useMemo(
    () =>
      plan
        ? processorIssues(plan.song).filter((i) => plan.channels.some((c) => c.track.id === i.trackId))
        : [],
    [plan],
  )
  const existing = plan?.channels.filter((c) => c.target).length ?? 0
  return (
    <Dialog
      u={u}
      wide
      title="Import tracks"
      footer={
        origin && !pending ? (
          <div className="transfer-actions">
            <Btn
              title={onBack ? 'Back to exchange' : 'Change source'}
              onClick={() => (onBack ? onBack() : reset())}
            >
              {onBack ? 'Back' : 'Change source'}
            </Btn>
            <small>
              {plan
                ? count(plan.channels.length, 'track') +
                  ' · ' +
                  (plan.media.reduce((a, b) => a + b.size, 0) / 1048576).toFixed(1) +
                  ' MiB new media'
                : 'Select tracks and review the changes'}
            </small>
            <Btn
              title="Import selected tracks"
              className="primary"
              disabled={!plan || !!blocked}
              onClick={() => {
                if (plan) void start('Preparing selected media', (job) => applyTransfer(u, origin, plan, job))
              }}
            >
              <Import /> Import selected tracks
            </Btn>
          </div>
        ) : undefined
      }
    >
      <div className="transfer-app">
        {pending ? (
          <div className="transfer-progress">
            <strong role="status">{pending}</strong>
            <progress aria-label="Reading source tracks" max={1} value={progress || undefined} />
            <Btn title="Cancel import" onClick={() => controller.current?.abort()}>
              Cancel
            </Btn>
          </div>
        ) : !origin ? (
          <div className="transfer-open">
            <p>
              Bring tracks into <strong>{base.name}</strong>. You can review the full selection before making
              one undoable edit.
            </p>
            <input
              hidden
              type="file"
              ref={opener}
              aria-label="Source project for track import"
              accept=".mixelry"
              onChange={(e) => {
                const file = e.target.files?.[0]
                e.target.value = ''
                if (file) inspect(file)
              }}
            />
            <Btn
              title="Choose portable project"
              disabled={!!blocked}
              className="primary"
              onClick={() => opener.current?.click()}
            >
              <FolderOpen /> Choose portable project
            </Btn>
            {other.length > 0 && (
              <>
                <h3>Other projects in this browser</h3>
                <div className="transfer-local">
                  {other.map((p) => (
                    <Btn
                      key={p.id}
                      title={'Read tracks from ' + p.name}
                      disabled={!!blocked}
                      onClick={() => inspect(p.id)}
                    >
                      <FolderOpen />
                      {p.name}
                    </Btn>
                  ))}
                </div>
              </>
            )}
          </div>
        ) : (
          source && (
            <>
              <div className="transfer-path">
                <strong>{source.name}</strong>
                <ArrowRight />
                <strong>{base.name}</strong>
                <span className="spacer" />
                <small>
                  {count(source.tracks.length, 'source track')} · {source.tempo[0].bpm} BPM
                </small>
              </div>
              <div className="transfer-options">
                <Field label="Source version">
                  <select
                    aria-label="Source version"
                    value={rev}
                    onChange={(e) => {
                      chooseRev(e.target.value)
                      copyChords(false)
                      select(new Map())
                      jump(0)
                      search('')
                    }}
                  >
                    {[...origin.project.revisions].reverse().map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.id === origin.project.head ? 'Current · ' : ''}
                        {r.snapshot || r.label} · {r.branch} · {r.id.slice(0, 6)}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Placement">
                  <select
                    aria-label="Placement"
                    value={basis}
                    onChange={(e) => place(e.target.value as typeof basis)}
                  >
                    <option value="seconds">Elapsed time</option>
                    <option value="beats">Musical position</option>
                  </select>
                </Field>
                <Field label="Source zero at">
                  <select
                    aria-label="Source zero at"
                    value={atHead ? 'head' : 'start'}
                    onChange={(e) => insert(e.target.value === 'head')}
                  >
                    <option value="start">Project start</option>
                    <option value="head">Playhead · {playhead} frames</option>
                  </select>
                </Field>
              </div>
              <small>
                {basis === 'seconds'
                  ? 'Preserve elapsed timing, including note and controller positions.'
                  : 'Align clip starts and MIDI notes to the receiving beat grid. Audio keeps its original duration.'}{' '}
                The master, cue mix and markers stay in place.
              </small>
              <div className="transfer-row">
                <input
                  type="search"
                  aria-label="Find source tracks"
                  placeholder="Find source tracks"
                  value={filter}
                  onChange={(e) => {
                    search(e.target.value)
                    jump(0)
                  }}
                />
                <Btn
                  title="Select matching tracks"
                  disabled={!tracks.length}
                  onClick={() => {
                    const next = new Map(picks)
                    for (const t of tracks) if (!next.has(t.id)) next.set(t.id, '')
                    select(next)
                  }}
                >
                  Select matching tracks
                </Btn>
                <Btn title="Clear track selection" onClick={() => select(new Map())}>
                  Clear
                </Btn>
                <span className="spacer" />
                {tracks.length > pageSize && (
                  <>
                    <Btn
                      title="Previous source tracks"
                      disabled={index === 0}
                      onClick={() => jump(index - pageSize)}
                    >
                      Previous
                    </Btn>
                    <Btn
                      title="Next source tracks"
                      disabled={index + pageSize >= tracks.length}
                      onClick={() => jump(index + pageSize)}
                    >
                      Next
                    </Btn>
                  </>
                )}
                <small>{picks.size} selected</small>
              </div>
              <div
                className="transfer-list"
                tabIndex={0}
                role="region"
                aria-label="Source and destination tracks"
              >
                <div className="transfer-route transfer-labels">
                  <strong>Source</strong>
                  <strong>Destination</strong>
                </div>
                {tracks.slice(index, index + pageSize).map((t) => (
                  <div key={t.id} className="transfer-route">
                    <label>
                      <input
                        type="checkbox"
                        aria-label={'Import ' + t.name}
                        checked={picks.has(t.id)}
                        onChange={(e) => target(t.id, e.target.checked ? '' : undefined)}
                      />
                      <span>
                        <b>{t.name}</b>
                        <small>
                          {t.kind} · {count(t.clips.length, 'clip')}
                        </small>
                      </span>
                    </label>
                    {picks.has(t.id) ? (
                      <select
                        aria-label={'Destination for ' + t.name}
                        value={picks.get(t.id)}
                        onChange={(e) => target(t.id, e.target.value)}
                      >
                        <option value="">New track</option>
                        {base.tracks.map((d, i) =>
                          d.kind === t.kind ? (
                            <option key={d.id} value={d.id} disabled={!!d.frozen || !!d.locked}>
                              {i + 1} · {d.name}
                              {d.locked || d.frozen ? ' (locked)' : ''}
                            </option>
                          ) : null,
                        )}
                      </select>
                    ) : (
                      <small>{plan?.channels.find((c) => c.source.id === t.id)?.reason ?? 'Skip'}</small>
                    )}
                  </div>
                ))}
                {!tracks.length && <p>No matching tracks.</p>}
              </div>
              <div className="transfer-row">
                <strong>Bring across</strong>
                <Btn title="Clips only" onClick={() => include(clipsOnly)}>
                  Clips only
                </Btn>
                <Btn title="Complete tracks" onClick={() => include(complete)}>
                  Complete tracks
                </Btn>
              </div>
              <div className="transfer-row">
                {(Object.keys(parts) as (keyof Parts)[]).map((k) => (
                  <label key={k}>
                    <input
                      type="checkbox"
                      checked={parts[k]}
                      onChange={() => include({ ...parts, [k]: !parts[k] })}
                    />
                    {partNames[k]}
                  </label>
                ))}
                {!!source.chords?.length && !base.chords?.length && (
                  <label>
                    <input
                      type="checkbox"
                      checked={withChords}
                      onChange={(e) => copyChords(e.target.checked)}
                    />
                    Global chord changes
                  </label>
                )}
                {parts.routing && (
                  <label>
                    <input type="checkbox" checked={feeders} onChange={(e) => feed(e.target.checked)} />
                    Include sources feeding selected buses
                  </label>
                )}
              </div>
              {existing > 0 && (
                <p className="transfer-warn">
                  Selected properties will replace those on {count(existing, 'existing channel')}. Use Clips
                  only to keep destination processing, routing and automation.
                </p>
              )}
              {plan && (
                <div className="transfer-review">
                  <h3>Review</h3>
                  <p>
                    {count(plan.media.length, 'new file')} · {plan.reused.length} reused ·{' '}
                    {plan.channels.length - picks.size} required tracks
                  </p>
                  {!!mixed.length && (
                    <small>
                      Native rates retained ·{' '}
                      {[...new Set(mixed.map((a) => a.rate / 1000 + ' kHz'))].join(', ')}
                    </small>
                  )}
                  {plan.notices.map((n) => (
                    <small key={n}>{n}</small>
                  ))}
                  {!!warnings.length && (
                    <small className="transfer-warn">
                      Unavailable processors · {warnings.length}. Missing instruments may be silent. Review
                      Plug-ins after importing.
                    </small>
                  )}
                  <details open={plan.channels.length !== picks.size}>
                    <summary>Destinations and dependencies</summary>
                    <ul>
                      {plan.channels.map((c) => (
                        <li key={c.source.id}>
                          {c.source.name} → {c.track.name} · {c.reason}
                          {c.target ? ' · replace' : ' · new'}
                        </li>
                      ))}
                    </ul>
                  </details>
                </div>
              )}
              {origin.notices?.map((n) => (
                <p key={n} className="transfer-warn">
                  {n}
                </p>
              ))}
            </>
          )
        )}
        {(blocked || problem || error) && (
          <p role="alert" className="transfer-warn">
            {blocked || problem || error}
          </p>
        )}
      </div>
    </Dialog>
  )
}
