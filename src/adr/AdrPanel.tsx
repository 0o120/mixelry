import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, ChevronLeft, ChevronRight } from 'lucide-react'
import { cleanName } from '../domain'
import { preference, remember } from '../preferences'
import { download } from '../session'
import { Btn, Dialog, Field, type Props } from '../ui/common'
import { LinePanel } from './LinePanel'
import { dialogueStatus } from './edit'
import { SheetPanel } from './SheetPanel'
import { SpotPanel } from './SpotPanel'
import type { AdrLine } from './state'
import { labelAt, sheetReport } from './table'
import './adr.css'

const pageSize = 100
export function AdrPanel({ u }: Props) {
  const sheet = u.song.adr
  const view = 'adrView:' + u.project.id
  const [saved] = useState(() =>
    preference(
      view,
      { line: '', actor: false },
      (v) => typeof v.line === 'string' && typeof v.actor === 'boolean',
    ),
  )
  const [selected, select] = useState(saved.line)
  const [actor, filter] = useState(() =>
    saved.actor ? (sheet?.lines.find((l) => l.id === saved.line)?.actor ?? '') : '',
  )
  const [mode, open] = useState<'setup' | 'lines' | 'effects' | 'edit'>(
    !sheet ? 'setup' : sheet.lines.length ? 'lines' : 'effects',
  )
  const [status, setStatus] = useState('')
  const [query, setQuery] = useState('')
  const [preparing, setPreparing] = useState(false)
  const chosen = useRef<HTMLButtonElement>(null)
  const lock = u.files.readOnly || !!u.audition
  const busy = preparing || u.timingLocked || !!u.job || u.pairOwner === 'adr'
  const lines = sheet?.lines
  const actors = useMemo(
    () => [...new Set(lines?.map((l) => l.actor))].filter(Boolean).sort((a, b) => a.localeCompare(b)),
    [lines],
  )
  const state = useMemo(() => dialogueStatus(u.song), [u.song])
  const visible = useMemo(() => {
    const q = query.trim().toLowerCase()
    return (lines ?? []).filter(
      (l) =>
        (!actor || l.actor === actor) &&
        (!status || state.labels.get(l.id) === status) &&
        (!q || [l.code, l.actor, l.character, l.text].some((s) => s.toLowerCase().includes(q))),
    )
  }, [lines, actor, status, query, state])
  const index = Math.max(
    0,
    visible.findIndex((l) => l.id === selected),
  )
  const line = visible[index]
  const page = Math.floor(index / pageSize) * pageSize
  useEffect(() => {
    if (line) remember(view, { line: line.id, actor: !!actor })
  }, [view, line, actor])
  useEffect(() => {
    if (mode !== 'lines') return
    const el = chosen.current
    const list = el?.parentElement
    if (!el || !list) return
    if (el.offsetTop < list.scrollTop) list.scrollTop = el.offsetTop
    else if (el.offsetTop + el.offsetHeight > list.scrollTop + list.clientHeight)
      list.scrollTop = el.offsetTop + el.offsetHeight - list.clientHeight
  }, [mode, line])
  useEffect(() => () => u.endAudition('adr'), [u])
  function loaded(line?: AdrLine) {
    if (line) {
      setQuery('')
      setStatus('')
      if (actor && actor !== line.actor) filter('')
      select(line.id)
    }
    open(line ? 'lines' : 'effects')
  }
  function choose(index: number) {
    if (visible[index]) select(visible[index].id)
  }
  function report() {
    if (!sheet) return
    download(
      new Blob(['\ufeff', sheetReport(sheet, state.labels)], {
        type: 'text/csv;charset=utf-8',
      }),
      cleanName(u.song.name + ' · Dialogue') + '.csv',
    )
  }
  const setup = !sheet || mode === 'setup' || mode === 'edit'
  return (
    <Dialog u={u} title="Dialogue and effects" wide>
      <div className="adr-app">
        {!setup && (
          <div className="adr-between adr-toolbar">
            <div className="adr-row">
              <Btn
                title="Lines"
                active={mode === 'lines'}
                disabled={busy || !sheet.lines.length}
                onClick={() => open('lines')}
              >
                Lines
              </Btn>
              <Btn
                title="Spot effects"
                active={mode === 'effects'}
                disabled={busy}
                onClick={() => open('effects')}
              >
                Spot effects
              </Btn>
              <span className="adr-clock">
                {sheet.rate} fps {sheet.drop ? 'DF' : 'NDF'} · {labelAt(0, sheet)}
              </span>
            </div>
            <div className="adr-row">
              <Btn title="Add lines" disabled={busy || lock} onClick={() => open('setup')}>
                Add lines
              </Btn>
              <Btn title="Export report" disabled={busy || !sheet.lines.length} onClick={report}>
                Export report
              </Btn>
            </div>
          </div>
        )}
        {u.files.readOnly && <p role="alert">{u.files.readOnlyReason}</p>}
        {u.toast?.alert && <p role="alert">{u.toast.text}</p>}
        {setup ? (
          <SheetPanel
            u={u}
            loaded={loaded}
            cancel={sheet ? () => open(sheet.lines.length ? 'lines' : 'effects') : undefined}
            existing={mode === 'edit' ? line : undefined}
          />
        ) : mode === 'effects' ? (
          <SpotPanel u={u} sheet={sheet} line={line} locked={lock} />
        ) : (
          <div className="adr-session">
            <section className="adr-stack adr-nav" aria-label="Cue sheet">
              <div className="adr-between">
                <h3>Cue sheet</h3>
                <span className="adr-ok">
                  {state.heard.size} / {sheet.lines.length} approved
                </span>
              </div>
              <div className="adr-fields">
                <Field label="Actor">
                  <select
                    aria-label="Actor"
                    value={actor}
                    disabled={busy}
                    onChange={(e) => {
                      filter(e.target.value)
                      select('')
                    }}
                  >
                    <option value="">All actors</option>
                    {actors.map((name) => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Status">
                  <select
                    aria-label="Status"
                    value={status}
                    disabled={busy}
                    onChange={(e) => {
                      setStatus(e.target.value)
                      select('')
                    }}
                  >
                    <option value="">All lines</option>
                    {['Open', 'Recorded', 'Approved', 'Review'].map((s) => (
                      <option key={s}>{s}</option>
                    ))}
                  </select>
                </Field>
              </div>
              <input
                aria-label="Find a line"
                placeholder="Find ID, character or dialogue"
                disabled={busy}
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value)
                  select('')
                }}
              />
              <div className="adr-between">
                <small>
                  {visible.length ? index + 1 : 0} of {visible.length} lines
                </small>
                <div className="adr-row">
                  <Btn title="Previous line" disabled={busy || !index} onClick={() => choose(index - 1)}>
                    <ChevronLeft />
                  </Btn>
                  <Btn
                    title="Next line"
                    disabled={busy || index + 1 >= visible.length}
                    onClick={() => choose(index + 1)}
                  >
                    <ChevronRight />
                  </Btn>
                </div>
              </div>
              <div className="adr-list">
                {visible.slice(page, page + pageSize).map((l) => (
                  <button
                    type="button"
                    key={l.id}
                    disabled={busy}
                    aria-pressed={line?.id === l.id}
                    ref={line === l ? chosen : undefined}
                    className="adr-line"
                    onClick={() => select(l.id)}
                  >
                    <span>
                      <b>
                        {l.code} · {l.character}
                      </b>
                      <time>{labelAt(l.start, sheet)}</time>
                    </span>
                    <span>
                      <small>{l.text || l.actor}</small>
                      <small className={state.labels.get(l.id) === 'Approved' ? 'adr-ok' : ''}>
                        {state.labels.get(l.id) === 'Approved' && <Check aria-hidden="true" />}
                        {state.labels.get(l.id)}
                      </small>
                    </span>
                  </button>
                ))}
              </div>
              {visible.length > pageSize && (
                <div className="adr-between">
                  <Btn title="Previous page" disabled={busy || !page} onClick={() => choose(page - pageSize)}>
                    Previous page
                  </Btn>
                  <Btn
                    title="Next page"
                    disabled={busy || page + pageSize >= visible.length}
                    onClick={() => choose(page + pageSize)}
                  >
                    Next page
                  </Btn>
                </div>
              )}
            </section>
            {line ? (
              <LinePanel
                u={u}
                edit={() => open('edit')}
                line={line}
                setPreparing={setPreparing}
                lock={lock}
              />
            ) : (
              <div className="adr-stack">
                <p>No matching lines.</p>
                <Btn
                  title="Clear filters"
                  onClick={() => {
                    setQuery('')
                    filter('')
                    setStatus('')
                  }}
                >
                  Clear filters
                </Btn>
              </div>
            )}
          </div>
        )}
      </div>
    </Dialog>
  )
}
