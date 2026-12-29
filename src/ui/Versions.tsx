import { useEffect, useMemo, useState } from 'react'
import { GitBranch, GitCommitHorizontal, History, Pause, Play, RotateCcw, Star, X } from 'lucide-react'
import { difference, clamp } from '../domain'
import { lineage, revisionTips } from '../history'
import { Restore } from './Restore'
import { VersionMap } from './VersionMap'
import { VersionAnalysis } from './VersionAnalysis'
import { measureMix } from '../media'
import type { Revision } from '../model'
import { Btn, Dialog, Field, Num, type Props } from './common'

const title = (r: Revision) => r.snapshot || r.label
const meterCache = new WeakMap<Revision, number>()
export function Versions({ u }: Props) {
  const [label, setLabel] = useState(''),
    [branch, setBranch] = useState(u.revision.branch),
    [tags, setTags] = useState(''),
    [note, setNote] = useState('')
  const [selected, setSelected] = useState(
    u.audition?.id ??
      u.project.revisions.filter((r) => r.snapshot && r.id !== u.project.head).at(-1)?.id ??
      u.project.head,
  )
  const [query, setQuery] = useState(''),
    [all, setAll] = useState(false),
    [blind, setBlind] = useState<boolean>()
  const [fork, setFork] = useState('')
  const [overlay, setOverlay] = useState(false)
  const [leveling, setLeveling] = useState<AbortController>()
  const [error, setError] = useState('')
  const A = u.revision,
    B = u.project.revisions.find((r) => r.id === selected) ?? A
  useEffect(() => () => leveling?.abort(), [leveling])
  const details = useMemo(() => difference(A.song, B.song), [A.song, B.song])
  const related = useMemo(() => lineage(u.project.revisions, A, B), [u.project.revisions, A, B])
  const tips = useMemo(() => revisionTips(u.project.revisions), [u.project.revisions])
  const noChange =
    u.files.readOnly ||
    u.capture.busy ||
    u.live.recording ||
    u.live.capturing ||
    u.midi.recording ||
    !!leveling
  const names = new Set(u.project.revisions.map((r) => r.branch))
  const revisions = u.project.revisions
    .filter(
      (r) =>
        (all || r.snapshot || tips.has(r.id) || r.id === u.project.head || !r.parent) &&
        [r.branch, r.snapshot, r.label, r.note, r.tags?.join(' ')]
          .join(' ')
          .toLowerCase()
          .includes(query.toLowerCase()),
    )
    .reverse()
  const save = () => {
    const name = label.trim()
    if (!name || !branch.trim() || noChange || u.audition || u.comparisonStarting) return
    u.version(
      name,
      branch.trim(),
      note,
      tags
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    )
    setSelected(u.project.head)
    setLabel('')
    setTags('')
    setNote('')
  }
  const match = async () => {
    if (leveling) {
      leveling.abort()
      return
    }
    const controller = new AbortController()
    setLeveling(controller)
    setError('')
    try {
      const measure = async (r: Revision) => {
        const cached = meterCache.get(r)
        if (cached !== undefined) return cached
        const report = await measureMix(
          r.song,
          u.sources,
          { format: 'wav', bits: 32 },
          { signal: controller.signal },
        )
        if (!Number.isFinite(report.lufs)) throw Error('Match needs audible material in both versions.')
        meterCache.set(r, report.lufs)
        return report.lufs
      }
      const gain = clamp((await measure(A)) - (await measure(B)), -48, 24)
      if (u.panel === 'versions' && !controller.signal.aborted) u.compare(B, 'b', gain)
    } catch (e) {
      if (!controller.signal.aborted) setError((e as Error).message)
    } finally {
      setLeveling(undefined)
    }
  }
  return (
    <Dialog u={u} title="Versions" wide>
      <div className="version-form">
        <Field label="Version name">
          <input
            value={label}
            maxLength={128}
            placeholder="e.g. Vocal balance"
            onChange={(e) => setLabel(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') save()
            }}
          />
        </Field>
        <Field label="Branch">
          <input list="branches" value={branch} maxLength={96} onChange={(e) => setBranch(e.target.value)} />
          <datalist id="branches">
            {[...names].map((b) => (
              <option value={b} key={b} />
            ))}
          </datalist>
        </Field>
        <Btn
          title="Save version"
          className="primary"
          disabled={!label.trim() || !branch.trim() || !!u.audition || u.comparisonStarting || noChange}
          onClick={save}
        >
          <GitBranch />
          Save version
        </Btn>
      </div>
      <details>
        <summary>Notes and tags</summary>
        <Field label="Version notes">
          <textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
        <Field label="Tags">
          <input placeholder="Separate with commas" value={tags} onChange={(e) => setTags(e.target.value)} />
        </Field>
      </details>
      <Btn
        title="Alternate arrangements"
        disabled={!!u.audition || u.comparisonStarting}
        onClick={() => u.open('arrangements')}
      >
        Alternate arrangements
      </Btn>
      <div className="versions-body">
        <section className="history-list">
          <div className="flex">
            <input
              type="search"
              placeholder="Search versions"
              aria-label="Search versions"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <Btn title="Show all edits" active={all} onClick={() => setAll(!all)}>
              <History />
            </Btn>
          </div>
          <div className="revision-scroll">
            {revisions.map((r) => (
              <button
                className={'revision' + (B.id === r.id ? ' chosen' : '')}
                aria-pressed={B.id === r.id}
                key={r.id}
                onClick={() => {
                  leveling?.abort()
                  u.compare()
                  setBlind(undefined)
                  setSelected(r.id)
                  setFork('')
                  setError('')
                }}
              >
                {r.snapshot ? <Star /> : <GitCommitHorizontal />}
                <span>
                  <strong>
                    {title(r)}
                    {r.id === A.id ? ' · current' : ''}
                  </strong>
                  <small>
                    {r.branch} · {new Date(r.time).toLocaleString()}
                    {tips.has(r.id) && r.id !== A.id ? ' · latest' : ''}
                  </small>
                </span>
              </button>
            ))}
          </div>
        </section>
        <section className="version-detail">
          <h2>{title(B)}</h2>
          {B.note && <p>{B.note}</p>}
          {B.tags?.length ? <small>{B.tags.join(' · ')}</small> : null}
          <div className="flex wrap">
            <Btn title="Play comparison" disabled={u.comparisonStarting} onClick={u.play}>
              {u.playing ? <Pause /> : <Play />}
            </Btn>
            <Btn
              title={blind === undefined ? 'Listen A · Current' : 'Listen X'}
              active={u.auditionMode === (blind ? 'b' : 'a')}
              onClick={() => u.compare(B, blind ? 'b' : 'a', u.matchDb)}
            >
              {blind === undefined ? 'A · Current' : 'X'}
            </Btn>
            <Btn
              title={blind === undefined ? 'Listen B · Saved' : 'Listen Y'}
              active={u.auditionMode === (blind ? 'a' : 'b')}
              onClick={() => u.compare(B, blind ? 'a' : 'b', u.matchDb)}
            >
              {blind === undefined ? 'B · Saved' : 'Y'}
            </Btn>
            <Btn
              title="Listen to difference · A − B"
              disabled={blind !== undefined}
              active={u.auditionMode === 'difference'}
              onClick={() => u.compare(B, 'difference', u.matchDb)}
            >
              A − B
            </Btn>
          </div>
          <div className="flex wrap">
            <Btn
              title={blind === undefined ? 'Blind comparison' : 'Reveal blind comparison'}
              disabled={!!leveling}
              active={blind !== undefined}
              onClick={() => {
                if (blind === undefined) {
                  const flip = crypto.getRandomValues(new Uint8Array(1))[0] < 128
                  setError('')
                  setBlind(flip)
                  u.compare(B, flip ? 'b' : 'a', u.matchDb)
                } else {
                  setError(blind ? 'X was the saved version.' : 'X was the current mix.')
                  setBlind(undefined)
                }
              }}
            >
              {blind === undefined ? 'Blind comparison' : 'Reveal'}
            </Btn>
            <Btn
              title={leveling ? 'Cancel analysis' : 'Match loudness'}
              disabled={blind !== undefined}
              onClick={() => void match()}
            >
              {leveling ? 'Cancel analysis' : 'Match loudness'}
            </Btn>
            <label style={{ visibility: blind === undefined ? 'visible' : 'hidden' }}>
              B{' '}
              <Num
                label="B trim dB"
                min={-48}
                max={24}
                step={0.1}
                digits={2}
                value={u.matchDb}
                onSet={(v) => u.compare(B, 'b', v)}
              />{' '}
              dB
            </label>
          </div>
          <Btn
            title="End preview"
            disabled={!u.audition && !u.comparisonStarting}
            onClick={() => {
              u.compare()
              setBlind(undefined)
            }}
          >
            <X />
            {u.comparisonStarting ? 'Cancel preview' : 'End preview'}
          </Btn>
          {error && <p role="status">{error}</p>}
          {A.id !== B.id && related && (
            <small className="tip-label">
              {related.fromSaved === 0
                ? related.fromCurrent + ' edits back'
                : related.fromCurrent === 0
                  ? related.fromSaved + ' edits forward'
                  : 'Common edit · ' +
                    title(related.ancestor) +
                    ' · ' +
                    related.fromCurrent +
                    ' / ' +
                    related.fromSaved +
                    ' edits'}
            </small>
          )}
          {blind === undefined && (
            <VersionAnalysis key={A.id + '-' + B.id} u={u} a={A.song} b={B.song} busy={!!leveling} />
          )}
          <details onToggle={(e) => setOverlay(e.currentTarget.open)}>
            <summary>Compare timelines</summary>
            {overlay && <VersionMap u={u} a={A.song} b={B.song} key={B.id} />}
          </details>
          <h3>Changes from current</h3>
          <div className="diff">
            {details.length ? details.map((d, i) => <p key={i}>{d}</p>) : <p>No mix changes</p>}
          </div>
          {A.id !== B.id && (
            <>
              <Btn
                title="Restore version"
                disabled={noChange}
                onClick={() => {
                  u.restore(B)
                  u.open()
                }}
              >
                <RotateCcw />
                Restore as a new revision
              </Btn>
              <Restore key={B.id} u={u} saved={B} />
            </>
          )}
          <details className="restore-targets">
            <summary>Branch from this version</summary>
            <div className="stack map-expand">
              <p>Switch to a new branch starting at {title(B)}. The other versions stay in history.</p>
              <input
                placeholder="New branch name"
                maxLength={96}
                aria-label="New branch name"
                value={fork}
                onChange={(e) => setFork(e.currentTarget.value)}
              />
              {!!fork.trim() && [...names].some((b) => b.toLowerCase() === fork.trim().toLowerCase()) && (
                <p>Choose a unique branch name.</p>
              )}
              <Btn
                title="Create branch from selected version"
                disabled={
                  noChange ||
                  !fork.trim() ||
                  [...names].some((b) => b.toLowerCase() === fork.trim().toLowerCase())
                }
                onClick={() => {
                  const head = u.project.head
                  u.forkVersion(B, fork)
                  if (head !== u.project.head) u.open()
                  else setError(u.toast?.text ?? 'Could not switch branches.')
                }}
              >
                Create branch
              </Btn>
            </div>
          </details>
        </section>
      </div>
    </Dialog>
  )
}
