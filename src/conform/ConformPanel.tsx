import { useEffect, useMemo, useRef, useState } from 'react'
import { Download, FolderOpen, GitBranch, Play, Square } from 'lucide-react'
import { clock } from '../domain'
import { download } from '../session'
import { RATE } from '../model'
import { formatCode, parseCode, pictureRates, timebase, toSamples } from '../adr/timecode'
import { Btn, Dialog, Field, type Props } from '../ui/common'
import { compareLists, parseEdl, resolveMatches, reviewReport, MAX_EDL, type Comparison } from './edl'
import { propose } from './edit'
import './conform.css'

const message = (e: unknown) => (e instanceof Error ? e.message : String(e))
function LoadList({
  title,
  value,
  set,
  fail,
}: {
  title: string
  value: string
  set: (s: string) => void
  fail: (s: string) => void
}) {
  const input = useRef<HTMLInputElement>(null)
  const serial = useRef(0)
  return (
    <div className="conform-list">
      <div className="conform-actions">
        <strong>{title}</strong>
        <input
          ref={input}
          aria-label={title + ' file'}
          type="file"
          hidden
          accept=".edl,.txt"
          onChange={async (e) => {
            const f = e.target.files?.[0]
            e.target.value = ''
            if (!f) return
            const token = ++serial.current
            try {
              if (f.size > MAX_EDL) throw Error('Choose a CMX list of 2 MiB or less.')
              const data = new TextDecoder('utf8', { fatal: true }).decode(await f.arrayBuffer())
              if (serial.current === token) set(data)
            } catch (e) {
              if (serial.current === token) fail(message(e))
            }
          }}
        />
        <Btn title={'Load ' + title} onClick={() => input.current?.click()}>
          <FolderOpen /> Load
        </Btn>
      </div>
      <textarea
        aria-label={title + ' text'}
        value={value}
        rows={7}
        spellCheck={false}
        maxLength={MAX_EDL}
        placeholder="Load or paste a CMX 3600 picture EDL"
        onChange={(e) => {
          serial.current++
          set(e.target.value)
        }}
      />
    </div>
  )
}
const limit = 32
export function ConformPanel({ u }: Props) {
  const s = u.song
  const initial = s.adr?.rate ?? s.pictureRate ?? 24
  const [rate, choose] = useState<number>(() => {
    try {
      return timebase(initial).rate
    } catch {
      return 24
    }
  })
  const [drop, setDrop] = useState(s.adr?.drop ?? false)
  const [origin, setOrigin] = useState(() => (s.adr ? formatCode(s.adr.origin, s.adr.rate, s.adr.drop) : ''))
  const [a, old] = useState(''),
    [b, fresh] = useState('')
  const [comp, show] = useState<Comparison>()
  const [answers, resolve] = useState(new Map<string, number>())
  const [error, fail] = useState('')
  const [name, rename] = useState('New picture cut')
  const [page, go] = useState(0)
  const [include, change] = useState({ automation: true, markers: true, picture: true })
  const [selected, seek] = useState(0)
  const active = u.pairOwner === 'conform'
  const stop = () => u.endAudition('conform')
  useEffect(() => () => u.endAudition('conform'), [u])
  const compare = () => {
    try {
      const opts = { rate, drop }
      const previous = parseEdl(a, opts),
        next = parseEdl(b, opts)
      const result = compareLists(
        previous,
        next,
        opts,
        origin.trim() ? parseCode(origin.trim(), rate, drop) : undefined,
      )
      show(result)
      resolve(new Map())
      go(0)
      seek(0)
      fail('')
      rename((next.title || 'New picture cut').slice(0, 96))
    } catch (e) {
      fail(message(e))
    }
  }
  const matches = useMemo(() => (comp ? resolveMatches(comp, answers) : undefined), [comp, answers])
  const { proposal, warning } = useMemo(() => {
    if (!comp || !matches || matches.missing) return {}
    try {
      return { proposal: propose(s, u.project.assets, comp, matches, include) }
    } catch (e) {
      return { warning: message(e) }
    }
  }, [s, u.project.assets, comp, matches, include])
  const time = (frame: number) => formatCode(frame, rate, drop)
  const totals = matches?.rows.reduce((m, r) => {
    m.set(r.status, (m.get(r.status) ?? 0) + 1)
    return m
  }, new Map<string, number>())
  const blocked =
    u.timingLocked ||
    u.live.pendingPrint ||
    u.files.readOnly ||
    u.writer.active ||
    u.editing ||
    (!!u.audition && !active)
  const apply = () => {
    if (!comp || !matches || !proposal || blocked || !name.trim()) return
    stop()
    const summary =
      matches.changes +
      ' changed intervals and ' +
      matches.deleted.length +
      ' removed intervals at ' +
      rate +
      ' fps.'
    if (u.startRecut(proposal.song, name.trim(), summary)) {
      u.open()
      u.range = { ...proposal.inserted }
      u.seekVisible(proposal.inserted.start)
      u.alert('Opened a new picture branch · Undo returns to the previous cut')
    } else fail('Finish the current task before creating a branch.')
  }
  const listen = (mode: 'a' | 'b') =>
    void u.run(async () => {
      const item = matches?.rows[selected]
      if (!item || !proposal || !comp) return
      const start = toSamples(item.start, rate, comp.origin)
      const end = toSamples(item.end, rate, comp.origin)
      await u.auditionPair(
        s,
        proposal.song,
        mode,
        0,
        { start: Math.max(0, start - RATE), end: Math.min(1e12, end + RATE) },
        'conform',
      )
    })
  const pick = (index: number) => {
    stop()
    seek(index)
  }
  const visible = matches?.rows.slice(page * limit, (page + 1) * limit)
  return (
    <Dialog
      title="Picture changes"
      u={u}
      wide
      footer={
        <div className="conform-actions">
          {!comp ? (
            <Btn title="Compare cuts" className="primary" disabled={!a.trim() || !b.trim()} onClick={compare}>
              Compare cuts
            </Btn>
          ) : (
            <>
              <Btn
                title="Change lists"
                onClick={() => {
                  stop()
                  show(undefined)
                  fail('')
                }}
              >
                Change lists
              </Btn>
              {globalThis.AudioWorkletNode && (
                <>
                  <Btn
                    title="Old audio"
                    active={active && u.auditionMode === 'a'}
                    disabled={!proposal || blocked}
                    onClick={() => listen('a')}
                  >
                    <Play />
                    Old audio
                  </Btn>
                  <Btn
                    title="New audio"
                    active={active && u.auditionMode === 'b'}
                    disabled={!proposal || blocked}
                    onClick={() => listen('b')}
                  >
                    <Play />
                    New audio
                  </Btn>
                  {active && (
                    <Btn title="Stop preview" onClick={stop}>
                      <Square />
                    </Btn>
                  )}
                </>
              )}
              <span className="spacer" />
              <Btn
                title="Create recut branch"
                disabled={!proposal || blocked || !name.trim()}
                className="primary"
                onClick={apply}
              >
                <GitBranch />
                Create recut branch
              </Btn>
            </>
          )}
        </div>
      }
    >
      <div className="conform-app">
        {!comp ? (
          <>
            <p>
              Compare an earlier picture edit with the replacement cut. Use single-track CMX 3600 lists at one
              frame rate. Export straight cuts without dissolves or speed changes.
            </p>
            <div className="conform-inputs">
              <LoadList
                title="Old EDL"
                value={a}
                set={(v) => {
                  old(v)
                  fail('')
                }}
                fail={fail}
              />
              <LoadList
                title="New EDL"
                value={b}
                set={(v) => {
                  fresh(v)
                  fail('')
                }}
                fail={fail}
              />
            </div>
            <div className="conform-tools">
              <Field label="Picture rate">
                <select
                  aria-label="Picture rate"
                  value={rate}
                  onChange={(e) => {
                    const r = +e.target.value
                    choose(r)
                    if (!timebase(r).canDrop) setDrop(false)
                  }}
                >
                  {pictureRates.map((r) => (
                    <option key={r} value={r}>
                      {r} fps
                    </option>
                  ))}
                </select>
              </Field>
              {timebase(rate).canDrop && (
                <label>
                  <input type="checkbox" checked={drop} onChange={(e) => setDrop(e.target.checked)} />
                  Drop-frame
                </label>
              )}
              <Field label="Timecode at project zero">
                <input
                  aria-label="Timecode at project zero"
                  value={origin}
                  maxLength={15}
                  placeholder="Earliest record start"
                  onChange={(e) => setOrigin(e.target.value)}
                />
              </Field>
            </div>
            <small>
              Audio-only EDL rows are skipped. Reel and source timecode identify matching shots. Duplicate or
              uncertain matches require a choice. New shots receive empty timeline space.
            </small>
          </>
        ) : (
          matches && (
            <>
              <div className="conform-tools">
                <Field label="New branch">
                  <input
                    aria-label="New branch"
                    value={name}
                    onChange={(e) => rename(e.target.value)}
                    maxLength={96}
                  />
                </Field>
                <small>
                  {rate} fps{drop ? ' DF' : ''} · project starts at {time(comp.origin)}
                </small>
                <Btn
                  title="Download cut review"
                  onClick={() =>
                    download(
                      new Blob([JSON.stringify(reviewReport(comp, matches), null, 2)], {
                        type: 'application/json',
                      }),
                      'Picture changes.json',
                    )
                  }
                >
                  <Download />
                  Download cut review
                </Btn>
              </div>
              <div className="conform-counts">
                {[...totals!].map(([label, n]) => (
                  <span key={label}>
                    {label} · {n}
                  </span>
                ))}
                <span>Deleted · {matches.deleted.length}</span>
              </div>
              <small>
                Choose an event to audition that time in the two cuts. Handles show available picture frames
                on each side of a source match. New and blank shots have no incoming material. Existing effect
                tails can still ring.
              </small>
              {!!matches.missing && (
                <div className="conform-actions">
                  <p role="alert" className="conform-warn">
                    {matches.missing} unresolved. Select an old event or empty space for each.
                  </p>
                  <Btn
                    title="First unresolved"
                    onClick={() => {
                      const index = matches.rows.findIndex((r) => r.status === 'Ambiguous')
                      go(Math.floor(index / limit))
                      pick(index)
                    }}
                  >
                    First unresolved
                  </Btn>
                </div>
              )}
              {matches.rows.length > limit && (
                <div className="conform-actions">
                  <Btn
                    title="Previous events"
                    disabled={!page}
                    onClick={() => {
                      go(page - 1)
                      pick((page - 1) * limit)
                    }}
                  >
                    Previous events
                  </Btn>
                  <small>
                    {page * limit + 1}–{Math.min((page + 1) * limit, matches.rows.length)} of{' '}
                    {matches.rows.length}
                  </small>
                  <Btn
                    title="Next events"
                    disabled={(page + 1) * limit >= matches.rows.length}
                    onClick={() => {
                      go(page + 1)
                      pick((page + 1) * limit)
                    }}
                  >
                    Next events
                  </Btn>
                </div>
              )}
              <div className="conform-events" role="group" aria-label="Proposed cuts">
                {visible!.map((r, i) => (
                  <div className={r.status === 'Ambiguous' ? 'unresolved' : ''} key={r.key}>
                    <button
                      type="button"
                      aria-pressed={page * limit + i === selected}
                      onClick={() => pick(page * limit + i)}
                    >
                      <b>
                        {r.number} · {r.reel} {r.name}
                      </b>
                      <small>
                        {time(r.start)} – {time(r.end)}
                      </small>
                    </button>
                    <span>{r.status}</span>
                    <div>
                      {r.choices.length ? (
                        <select
                          aria-label={'Old event for ' + r.number + ' at ' + time(r.start)}
                          value={r.chosen?.index ?? (r.status === 'Ambiguous' ? '' : -1)}
                          onChange={(e) => {
                            const value = e.target.value
                            pick(page * limit + i)
                            const map = new Map(answers)
                            if (value === '') map.delete(r.key)
                            else map.set(r.key, +value)
                            resolve(map)
                          }}
                        >
                          {r.uncertain && <option value="">Select an old event…</option>}
                          {r.choices.map((c) => (
                            <option key={c.index} value={c.index}>
                              {comp.previous.shots[c.index].number} · {time(c.record)}{' '}
                              {comp.previous.shots[c.index].name}
                            </option>
                          ))}
                          <option value={-1}>Empty space</option>
                        </select>
                      ) : (
                        <small>Empty space</small>
                      )}
                      {r.chosen && (
                        <small>
                          Handles · {r.chosen.head} before / {r.chosen.tail} after
                        </small>
                      )}
                    </div>
                  </div>
                ))}
              </div>
              {!!matches.deleted.length && (
                <details>
                  <summary>Deleted intervals · {matches.deleted.length}</summary>
                  {matches.deleted.map((r) => (
                    <p key={r.start}>
                      {r.shot.number} · {r.shot.reel} · {time(r.start)} – {time(r.end)}
                    </p>
                  ))}
                </details>
              )}
              <div className="conform-options">
                {(['automation', 'markers', 'picture'] as const).map((key, i) => (
                  <label key={key}>
                    <input
                      type="checkbox"
                      checked={include[key]}
                      onChange={() => {
                        stop()
                        change({ ...include, [key]: !include[key] })
                      }}
                    />
                    {['Automation', 'Markers and dialogue', 'Reference picture'][i]}
                  </label>
                ))}
              </div>
              {proposal && (
                <p>
                  {proposal.count} clips · {proposal.curves} automation lanes · {proposal.additions.length}{' '}
                  empty ranges ·{' '}
                  {proposal.shift
                    ? 'Duration ' + (proposal.shift > 0 ? '+' : '−') + clock(Math.abs(proposal.shift))
                    : 'Same duration'}
                  {proposal.rounding ? ' · ' + proposal.rounding + ' boundary samples adjusted' : ''}
                </p>
              )}
              <small>
                The original version stays available. Cue approvals on split lines require review. Linked
                picture follows its audio. The project tempo map stays fixed.{' '}
                {comp.next.ignored + comp.previous.ignored} audio-only rows skipped.
              </small>
            </>
          )
        )}
        {(warning || error) && (
          <p className="conform-warn" role="alert">
            {warning || error}
          </p>
        )}
        {blocked && (
          <p className="conform-warn">
            Finish the recording or pending launch capture and use an editable project.
          </p>
        )}
      </div>
    </Dialog>
  )
}
