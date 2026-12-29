import { useMemo, useState } from 'react'
import { ChevronLeft, ChevronRight, RotateCcw } from 'lucide-react'
import { clock } from '../../domain'
import { targetDefaults, type Platform } from './game'
import { Btn, Field, Num, type Props } from '../../ui/common'
import { formats, rates } from '../delivery'
import { outputColumns, points, rangeRows, resolveCells, pair, toggleCells, type Output } from './matrix'
import { cellKey, defaultPattern, MAX_FILES, MAX_HANDLE, type Matrix, type Cell } from './state'

export function Pager({
  label,
  page,
  size,
  count,
  setPage,
}: {
  label: string
  page: number
  size: number
  count: number
  setPage: (p: number) => void
}) {
  if (count <= size) return null
  return (
    <span className="batch-pager">
      <Btn title={'Previous ' + label} disabled={!page} onClick={() => setPage(page - 1)}>
        <ChevronLeft />
      </Btn>
      <small>
        {page * size + 1}–{Math.min(count, (page + 1) * size)} of {count}
      </small>
      <Btn title={'Next ' + label} disabled={(page + 1) * size >= count} onClick={() => setPage(page + 1)}>
        <ChevronRight />
      </Btn>
    </span>
  )
}

function MatrixGrid({ u, m, update }: Props & { m: Matrix; update: (v: Partial<Matrix>) => void }) {
  const [point, setPoint] = useState<Output['point']>('input')
  const [filter, find] = useState('')
  const [x, setX] = useState(0),
    [y, setY] = useState(0)
  const [warning, setWarning] = useState('')
  const song = u.song
  const rows = useMemo(() => rangeRows(song, m.selection), [song, m.selection])
  const cols = useMemo(() => outputColumns(song), [song])
  const selected = new Set(m.cells.map(cellKey))
  const stale = resolveCells(m, rows, cols).stale
  const all = cols.filter(
    (c) =>
      (c.point === 'mix' || c.point === point) && c.label.toLowerCase().includes(filter.toLowerCase().trim()),
  )
  const w = 8,
    h = 18
  const cx = Math.max(0, Math.min(x, Math.ceil(all.length / w) - 1)),
    cy = Math.max(0, Math.min(y, Math.ceil(rows.length / h) - 1))
  const columns = all.slice(cx * w, cx * w + w)
  const visible = rows.slice(cy * h, cy * h + h)
  const toggle = (items: Cell[], on?: boolean) => {
    const cells = toggleCells(m.cells, items, on ?? !items.every((c) => selected.has(cellKey(c))))
    if (cells.length > MAX_FILES) {
      setWarning('A queue can hold up to ' + MAX_FILES + ' outputs. Divide this delivery into smaller jobs.')
      return
    }
    setWarning('')
    update({ cells })
  }
  function pressed(group: Cell[]) {
    const n = group.filter((c) => selected.has(cellKey(c))).length
    return n === 0 ? false : n === group.length ? true : ('mixed' as const)
  }
  const counts = new Map<string, number>()
  for (const { output } of m.cells) {
    const key = output.split(':')[0]
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return (
    <>
      <div className="batch-tools">
        <Field label="Show outputs">
          <select
            value={point}
            onChange={(e) => {
              setPoint(e.target.value as Output['point'])
              setX(0)
            }}
          >
            <option value="input">Master inputs</option>
            <option value="track">Tracks and buses</option>
            <option value="dry">Dry tracks</option>
          </select>
        </Field>
        {cols.length > 9 && (
          <Field label="Find output">
            <input
              type="search"
              value={filter}
              onChange={(e) => {
                find(e.target.value)
                setX(0)
              }}
            />
          </Field>
        )}
        <Btn
          title="Select visible cells"
          disabled={!columns.length}
          onClick={() =>
            toggle(
              visible.flatMap((r) => columns.map((c) => pair(r, c))),
              true,
            )
          }
        >
          Select visible
        </Btn>
        <Btn title="Clear matrix" disabled={!selected.size} onClick={() => update({ cells: [] })}>
          Clear
        </Btn>
        <Pager label="outputs" page={cx} size={w} count={all.length} setPage={setX} />
        <Pager label="ranges" page={cy} size={h} count={rows.length} setPage={setY} />
      </div>
      <small>
        {point === 'input'
          ? 'Sum all master inputs, including returns, to reconstruct the signal before the master strip.'
          : point === 'track'
            ? 'Each tap includes track processing. Buses and returns can contain the same audio as other taps.'
            : 'Dry signals keep clip gain and fades. Effects, sends, channel automation and faders are bypassed.'}{' '}
        Full mix includes master processing.
      </small>
      <div className="batch-grid" role="region" aria-label="Range and output matrix" tabIndex={0}>
        {!columns.length ? (
          <p>No matching outputs.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th scope="col">Range · {rows.length}</th>
                {columns.map((c) => (
                  <th key={c.key} scope="col">
                    <button
                      type="button"
                      title={c.label}
                      aria-description="Toggle this output for the visible ranges"
                      aria-pressed={pressed(visible.map((r) => pair(r, c)))}
                      onClick={() => toggle(visible.map((r) => pair(r, c)))}
                    >
                      <span>{c.label}</span>
                      <small>{c.shared ? 'Return' : points[c.point]}</small>
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {visible.map((r) => (
                <tr key={r.key}>
                  <th scope="row">
                    <button
                      type="button"
                      aria-description="Toggle this range for the visible outputs"
                      aria-pressed={pressed(columns.map((c) => pair(r, c)))}
                      title={r.label + ' · ' + r.start + ' – ' + r.end + ' frames'}
                      onClick={() => toggle(columns.map((c) => pair(r, c)))}
                    >
                      <span>{r.label}</span>
                      <small>
                        {clock(r.start)} – {clock(r.end)}
                      </small>
                    </button>
                  </th>
                  {columns.map((c) => {
                    const cell = pair(r, c)
                    const checked = selected.has(cellKey(cell))
                    return (
                      <td key={c.key} className={checked ? 'included' : ''}>
                        <label title={r.label + ' · ' + points[c.point] + ' · ' + c.label}>
                          <input
                            aria-label={r.label + ' · ' + points[c.point] + ' · ' + c.label}
                            type="checkbox"
                            checked={checked}
                            onChange={(e) => toggle([cell], e.target.checked)}
                          />
                        </label>
                      </td>
                    )
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <div className="batch-counts">
        <b>{m.cells.length} selected</b>
        {[...counts].map(([key, n]) => (
          <small key={key}>
            {points[key as Output['point']]} · {n}
          </small>
        ))}
        {u.range &&
          (!m.selection || u.range.start !== m.selection.start || u.range.end !== m.selection.end) && (
            <Btn title="Use current selection" onClick={() => update({ selection: { ...u.range! } })}>
              Use current selection
            </Btn>
          )}
      </div>
      {rows.length < 3 && <small>Add markers or select time on the timeline to include other ranges.</small>}
      {warning && (
        <small className="delivery-warning" role="alert">
          {warning}
        </small>
      )}
      {stale.length > 0 && (
        <div className="batch-stale" role="alert">
          <p>Missing ranges or outputs · {stale.length}</p>
          <ul>
            {stale.slice(0, 8).map((c) => (
              <li key={cellKey(c)}>
                {c.rowName} · {c.outputName}
              </li>
            ))}
          </ul>
          <Btn title="Remove missing cells" onClick={() => toggle(stale, false)}>
            Remove missing cells
          </Btn>
        </div>
      )}
    </>
  )
}

export function Editor({ u, m, update }: Props & { m: Matrix; update: (patch: Partial<Matrix>) => void }) {
  const choose = (format: Matrix['format']) =>
    update({
      format,
      rate: rates(format).includes(m.rate) ? m.rate : 48000,
      bits: m.bits === 32 && format !== 'wav' ? 24 : m.bits,
    })
  return (
    <>
      <div className="batch-settings">
        <Field label="Matrix name">
          <input value={m.name} maxLength={80} onChange={(e) => update({ name: e.target.value })} />
        </Field>
        <Field label="Format">
          <select
            aria-label="Format"
            value={m.format}
            onChange={(e) => choose(e.target.value as Matrix['format'])}
          >
            {(['wav', 'flac', 'aiff', 'mp3'] as const).map((format) => (
              <option key={format} value={format}>
                {formats[format]}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Sample rate">
          <select aria-label="Sample rate" value={m.rate} onChange={(e) => update({ rate: +e.target.value })}>
            {rates(m.format).map((rate) => (
              <option key={rate} value={rate}>
                {rate / 1000} kHz
              </option>
            ))}
          </select>
        </Field>
        <Field label={m.format === 'mp3' ? 'Bitrate' : 'Depth'}>
          {m.format === 'mp3' ? (
            <span className="batch-fixed">320 kbps</span>
          ) : (
            <select
              aria-label="Depth"
              value={m.bits}
              onChange={(e) => update({ bits: +e.target.value as Matrix['bits'] })}
            >
              <option value={16}>16-bit</option>
              <option value={24}>24-bit</option>
              {m.format === 'wav' && <option value={32}>32-bit float</option>}
            </select>
          )}
        </Field>
        <Field label="Channels">
          <select
            aria-label="Channels"
            value={m.channels}
            onChange={(e) => update({ channels: +e.target.value as 1 | 2 })}
          >
            <option value={2}>Stereo</option>
            <option value={1}>Mono</option>
          </select>
        </Field>
      </div>
      <div className="batch-game">
        <label className="delivery-toggle">
          <input
            type="checkbox"
            checked={!!m.game}
            onChange={(e) =>
              update({
                game: e.target.checked
                  ? { family: m.id, variant: 1, platform: 'desktop', loop: false }
                  : undefined,
              })
            }
          />
          Game asset package
        </label>
        {m.game && (
          <>
            <div className="batch-tools">
              <Field label="Platform">
                <select
                  aria-label="Platform"
                  value={m.game.platform}
                  onChange={(e) => {
                    const platform = e.target.value as Platform
                    update({ ...targetDefaults[platform], game: { ...m.game!, platform } })
                  }}
                >
                  <option value="desktop">Desktop</option>
                  <option value="mobile">Mobile</option>
                  <option value="console">Console</option>
                </select>
              </Field>
              <Btn title="Apply platform defaults" onClick={() => update(targetDefaults[m.game!.platform])}>
                Apply platform defaults
              </Btn>
              <Field label="Variant">
                <Num
                  label="Variant"
                  min={1}
                  max={9999}
                  value={m.game.variant}
                  onSet={(variant) => update({ game: { ...m.game!, variant } })}
                />
              </Field>
              <label className="delivery-toggle">
                <input
                  type="checkbox"
                  checked={m.game.loop}
                  onChange={(e) => update({ game: { ...m.game!, loop: e.target.checked } })}
                />
                Loop the selected range
              </label>
            </div>
            <small>
              Platform changes load editable WAV defaults. Each asset has a stable ID, variant and source
              revision in Game assets.json. Loops exclude handles and tails. WAV embeds the loop in the file.
            </small>
          </>
        )}
      </div>
      <MatrixGrid u={u} m={m} update={update} />
      <details>
        <summary>Filenames, handles and tails</summary>
        <div className="batch-tools">
          <Field label="Name pattern">
            <input value={m.pattern} maxLength={180} onChange={(e) => update({ pattern: e.target.value })} />
          </Field>
          <Btn title="Reset naming pattern" onClick={() => update({ pattern: defaultPattern })}>
            <RotateCcw />
          </Btn>
        </div>
        <small>
          {'{job}  {index}  {song}  {range}  {source}  {point}'} · The extension is added automatically.
        </small>
        <div className="batch-tools">
          <Field label="Lead-in (ms)">
            <Num
              label="Lead-in (ms)"
              value={m.before}
              min={0}
              max={MAX_HANDLE}
              onSet={(before) => update({ before })}
            />
          </Field>
          <Field label="Post-roll (ms)">
            <Num
              label="Post-roll (ms)"
              value={m.after}
              min={0}
              max={MAX_HANDLE}
              onSet={(after) => update({ after })}
            />
          </Field>
          <label className="delivery-toggle">
            <input type="checkbox" checked={m.tails} onChange={(e) => update({ tails: e.target.checked })} />
            Add tails at project end
          </label>
          {m.bits < 32 && m.format !== 'mp3' && (
            <label className="delivery-toggle">
              <input
                type="checkbox"
                checked={m.dither}
                onChange={(e) => update({ dither: e.target.checked })}
              />
              TPDF dither
            </label>
          )}
        </div>
        <small>
          Handles include surrounding timeline audio. WAV files contain a BWF time reference. No normalization
          or extra limiting.
        </small>
      </details>
    </>
  )
}
