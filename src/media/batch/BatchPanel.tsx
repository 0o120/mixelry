import { useEffect, useMemo, useRef, useState } from 'react'
import { id } from '../../domain'
import {
  Copy,
  ArrowDown,
  ArrowUp,
  Check,
  Download,
  Edit3,
  FileArchive,
  FolderOpen,
  Plus,
  Trash2,
} from 'lucide-react'
import { Btn, Dialog, type Props } from '../../ui/common'
import { download, pickers } from '../../session'
import type { Studio } from '../../studio'
import { deliver, formats, requiresPicker, reportBlob, type Receipt } from '../delivery'
import { mediaTask, verifyCodec } from '../index'
import { Editor, Pager } from './Editor'
import { makeMatrix, planBatch, type BatchPlan } from './matrix'
import { compareBatch, type Change, type Reference } from './compare'
import { MAX_FILES, MAX_JOBS, validMatrices, type Matrix } from './state'
import './batch.css'

const results = new WeakMap<Studio, { project: string; receipt?: Receipt; error?: string }>()
const message = (e: unknown) => (e instanceof Error ? e.message : String(e))
function size(n: number) {
  return n < 1024 * 1024
    ? Math.ceil(n / 1024) + ' KiB'
    : n < 1024 ** 3
      ? (n / 1024 ** 2).toFixed(1) + ' MiB'
      : (n / 1024 ** 3).toFixed(2) + ' GiB'
}
const db = (n: number) => (Number.isFinite(n) ? n.toFixed(1) : '—')

function FileList({ plan, changes }: { plan: BatchPlan; changes?: Change[] }) {
  const [page, go] = useState(0)
  const count = plan.files.length
  const at = Math.min(page, Math.max(0, Math.ceil(count / 40) - 1))
  return (
    <details className="batch-preview" open={changes ? true : undefined}>
      <summary>Review filenames and timing · {count}</summary>
      <Pager label="preview files" page={at} size={40} count={count} setPage={go} />
      <div className="batch-table" role="region" aria-label="Files to render" tabIndex={0}>
        <table>
          <thead>
            <tr>
              <th scope="col">File</th>
              <th scope="col">Start · 48 kHz</th>
              <th scope="col">Output frames</th>
              <th scope="col">Estimate</th>
              {changes && <th scope="col">Previous batch</th>}
            </tr>
          </thead>
          <tbody>
            {plan.files.slice(at * 40, at * 40 + 40).map((file, i) => (
              <tr key={file.matrix!.key}>
                <td>{file.name}</td>
                <td>{file.start}</td>
                <td>
                  {file.frames} · {file.options.rate! / 1000} kHz
                </td>
                <td>{size(file.estimate)}</td>
                {changes && (
                  <td className={changes[at * 40 + i] === 'Unchanged' ? 'batch-ok' : 'delivery-warning'}>
                    {changes[at * 40 + i]}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  )
}

function BatchReport({ u, receipt, back }: Props & { receipt: Receipt; back: () => void }) {
  const [page, go] = useState(0)
  const files = receipt.files
  const clipped = files.filter((f) => f.report.clipped || f.report.truePeakDb > 0)
  return (
    <Dialog
      u={u}
      title="Batch report"
      wide
      footer={
        <div className="batch-actions">
          <Btn title="Back to queue" onClick={back}>
            Back to queue
          </Btn>
          <Btn
            title="Download batch report"
            onClick={() => download(reportBlob(receipt), receipt.name + '.json')}
          >
            <Download /> Download batch report
          </Btn>
        </div>
      }
    >
      <div className="batch-app delivery">
        <div className="batch-status">
          <Check />
          <strong>
            {receipt.saved ? 'Saved' : 'Download requested'} · {receipt.name}
          </strong>
        </div>
        <small>
          {files.length} audio files · {(receipt.elapsedMs / 1000).toFixed(2)} s · revision{' '}
          {receipt.revision.slice(0, 8)}. The ZIP includes a report with exact frame ranges and file
          checksums.
        </small>
        {receipt.gameManifest && (
          <small>
            Game assets.json lists the file, stable ID, target, variant, loop and source revision of each game
            asset.
          </small>
        )}
        {receipt.deltaFrom && (
          <p>Updates only. Keep the unchanged files from revision {receipt.deltaFrom.slice(0, 8)}.</p>
        )}
        {!!clipped.length && (
          <p className="delivery-warning">
            {clipped.length} outputs reached a clipping threshold or exceeded 0 dBTP. Check the levels before
            delivery.
          </p>
        )}
        <Pager label="results" page={page} size={40} count={files.length} setPage={go} />
        <div className="batch-table" tabIndex={0} role="region" aria-label="Measured files">
          <table>
            <thead>
              <tr>
                <th scope="col">Filename</th>
                <th scope="col">Frames</th>
                <th scope="col">LUFS</th>
                <th scope="col">dBTP</th>
                <th scope="col">Size</th>
              </tr>
            </thead>
            <tbody>
              {files.slice(page * 40, page * 40 + 40).map((f) => (
                <tr key={f.name}>
                  <td>{f.name}</td>
                  <td>{f.report.frames}</td>
                  <td>{db(f.report.lufs)}</td>
                  <td className={f.report.truePeakDb > 0 ? 'delivery-warning' : ''}>
                    {db(f.report.truePeakDb)}
                  </td>
                  <td>{size(f.bytes)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <small>
          Levels measured before final encoding. To verify the downloaded bytes, open the queue and choose
          Check previous batch.
        </small>
      </div>
    </Dialog>
  )
}

function Queue({
  items,
  edit,
  save,
}: {
  items: Matrix[]
  edit: (m: Matrix) => void
  save: (next: Matrix[], label: string) => void
}) {
  const duplicate = (item: Matrix) => {
    const name = item.name.slice(0, 68)
    const existing = new Set(items.map((m) => m.name.toLowerCase()))
    let n = 2
    while (existing.has((name + ' ' + n).toLowerCase())) n++
    const game = item.game
    let variant = game?.variant ?? 0
    if (game) {
      const reserved = new Set(
        items
          .filter((m) => m.game?.family === game.family && m.game.platform === game.platform)
          .map((m) => m.game?.variant),
      )
      do {
        variant = variant === 9999 ? 1 : variant + 1
      } while (reserved.has(variant))
    }
    edit({
      ...item,
      id: id(),
      name: name + ' ' + n,
      enabled: true,
      game: game ? { ...game, variant } : undefined,
    })
  }
  const move = (i: number, j: number) => {
    const next = items.slice()
    next.splice(j, 0, ...next.splice(i, 1))
    save(next, 'Reorder export queue')
  }
  return (
    <div className="batch-jobs">
      {items.map((m, i) => (
        <div className="batch-job" key={m.id}>
          <label>
            <input
              type="checkbox"
              aria-label={'Include ' + m.name}
              checked={m.enabled}
              onChange={() =>
                save(
                  items.map((t) => (t === m ? { ...t, enabled: !m.enabled } : t)),
                  'Update export queue',
                )
              }
            />
            <span>
              <strong>{m.name}</strong>
              <small>
                {m.cells.length} {m.cells.length === 1 ? 'file' : 'files'} · {formats[m.format]} ·{' '}
                {m.rate / 1000} kHz · {m.channels === 2 ? 'Stereo' : 'Mono'}
                {m.game &&
                  ' · ' + m.game.platform + ' · variant ' + m.game.variant + (m.game.loop ? ' · loop' : '')}
              </small>
            </span>
          </label>
          <div className="batch-actions">
            {items.length > 1 && (
              <>
                <Btn title={'Move ' + m.name + ' up'} disabled={i === 0} onClick={() => move(i, i - 1)}>
                  <ArrowUp />
                </Btn>
                <Btn
                  title={'Move ' + m.name + ' down'}
                  disabled={i + 1 === items.length}
                  onClick={() => move(i, i + 1)}
                >
                  <ArrowDown />
                </Btn>
              </>
            )}
            <Btn
              title={'Duplicate ' + m.name}
              disabled={items.length >= MAX_JOBS}
              onClick={() => duplicate(m)}
            >
              <Copy />
            </Btn>
            <Btn title={'Edit ' + m.name} onClick={() => edit(m)}>
              <Edit3 />
              Edit
            </Btn>
            <Btn
              title={'Remove ' + m.name + ' from project'}
              onClick={() =>
                save(
                  items.filter((t) => t !== m),
                  'Remove export matrix',
                )
              }
            >
              <Trash2 />
            </Btn>
          </div>
        </div>
      ))}
    </div>
  )
}

export function BatchPanel({ u }: Props) {
  const song = u.song,
    revision = u.revision.id
  const items = song.renderSets
  const [view] = useState(() => {
    const v = results.get(u)
    return v?.project === u.project.id ? v : undefined
  })
  const [receipt, setReceipt] = useState(view?.receipt)
  const [draft, setDraft] = useState<Matrix | undefined>(() =>
    items?.length ? undefined : makeMatrix(song, u.range),
  )
  const [error, setError] = useState(view?.error ?? '')
  const [ref, setRef] = useState<Reference>()
  const [reading, setReading] = useState(false)
  const [diffOnly, setDiffOnly] = useState(false)
  const [review, setReview] = useState<{ plan: BatchPlan; reference: Reference; signed: BatchPlan }>()
  const input = useRef<HTMLInputElement>(null),
    reader = useRef<AbortController>(undefined)
  const proposed = useMemo(() => {
    try {
      const plan = planBatch(song, draft ? [{ ...draft, enabled: true }] : (items ?? []), u.sources)
      return { plan }
    } catch (e) {
      return { problem: message(e) }
    }
  }, [song, draft, items, u.sources])
  const { plan, problem } = proposed
  useEffect(() => {
    results.delete(u)
    return () => reader.current?.abort()
  }, [u])
  useEffect(() => {
    setDiffOnly(false)
    if (!ref || draft || !plan) return
    const controller = new AbortController()
    void mediaTask<string[]>({ op: 'batchInputs', song, files: plan.files }, { signal: controller.signal })
      .then((inputs) => {
        if (controller.signal.aborted) return
        const signed = {
          ...plan,
          files: plan.files.map((f, i) => ({ ...f, matrix: { ...f.matrix!, inputs: inputs[i] } })),
        }
        setReview({ plan, reference: ref, signed })
      })
      .catch((e) => {
        if (!controller.signal.aborted) {
          setRef(undefined)
          setError(message(e))
        }
      })
    return () => controller.abort()
  }, [ref, plan, draft, song])

  const comparison = useMemo(
    () =>
      review && review.plan === plan && review.reference === ref
        ? compareBatch(review.signed, ref)
        : undefined,
    [review, ref, plan],
  )
  const request = diffOnly && comparison ? comparison.delta : plan
  const checking = reading || !!(!draft && plan && ref && !comparison)
  const needsFile = request && requiresPicker(request)
  const picker = !!pickers.showSaveFilePicker
  const save = (sets: Matrix[], label: string) => {
    if (!validMatrices(sets)) {
      setError('Use at most ' + MAX_JOBS + ' matrices and ' + MAX_FILES + ' selected outputs per project.')
      return
    }
    const before = u.project.head
    u.edit(label, (s) => {
      s.renderSets = sets
    })
    if (before === u.project.head) {
      setError('Could not change the queue. Check that the project is editable.')
      return
    }
    setDraft(sets.length ? undefined : makeMatrix(u.song, u.range))
    setError('')
  }
  const add = () => {
    if (!draft || !plan) return
    const m = { ...draft, name: draft.name.trim(), enabled: true }
    const others = (items ?? []).filter((t) => t.id !== m.id)
    if (others.some((t) => t.name.toLowerCase() === m.name.toLowerCase())) {
      setError('Choose a unique matrix name.')
      return
    }
    const next = items?.some((t) => t.id === m.id)
      ? items.map((t) => (t.id === m.id ? m : t))
      : [...others, m]
    save(next, 'Save export matrix')
  }
  const edit = (m?: Matrix) => {
    setDraft(m)
    setError('')
    setDiffOnly(false)
  }
  const verify = async (files: File[]) => {
    if (!files.length) return
    reader.current?.abort()
    const controller = (reader.current = new AbortController())
    setReading(true)
    setError('')
    setRef(undefined)
    setDiffOnly(false)
    setReview(undefined)
    try {
      const reference = await mediaTask<Reference>(
        { op: 'batchVerify', files },
        { signal: controller.signal },
      )
      if (!controller.signal.aborted) setRef(reference)
    } catch (e) {
      if (!controller.signal.aborted) setError(message(e))
    } finally {
      if (reader.current === controller) setReading(false)
    }
  }
  const render = (native: boolean) => {
    if (
      !request?.files.length ||
      draft ||
      checking ||
      u.audition ||
      u.revision.id !== revision ||
      u.stretches.busy
    )
      return
    const project = u.project.id
    const sources = u.sources
    u.open()
    void u.work('Render batch', async (job) => {
      try {
        const handle = native
          ? await pickers.showSaveFilePicker?.({ suggestedName: request.name })
          : undefined
        const profiles = new Set<string>()
        for (const { options } of request.files) {
          if (options.format !== 'flac' && options.format !== 'mp3') continue
          const { format, rate, channels, bits, bitrate } = options
          const key = [format, rate, channels, bits].join('/')
          if (profiles.has(key)) continue
          const ready = await verifyCodec({ format, rate, channels, bits, bitrate }, { signal: job.signal })
          if (!ready.ok) throw Error(ready.error ?? 'Choose WAV for this batch.')
          profiles.add(key)
        }
        const result = await deliver(request, song, sources, revision, request.settings, job, handle)
        if (result.blob) download(result.blob, request.name)
        if (u.project.id === project) results.set(u, { project, receipt: result.receipt })
      } catch (e) {
        const cancelled = (e as Error)?.name === 'AbortError' || job.signal?.aborted
        if (u.project.id === project)
          results.set(u, {
            project,
            error: cancelled ? 'Batch cancelled. Your saved queue is ready to retry.' : message(e),
          })
        else throw e
      } finally {
        if (u.project.id === project) u.open('batch')
      }
    })
  }
  if (receipt) return <BatchReport u={u} receipt={receipt} back={() => setReceipt(undefined)} />
  const issues = ref?.files.filter((f) => f.issue) ?? []
  const disabled = !request?.files.length || checking

  return (
    <Dialog
      u={u}
      wide
      title="Batch export"
      footer={
        <div className="batch-foot">
          <div className="batch-total">
            <FileArchive />
            <span>
              {request ? (
                <>
                  <strong>
                    {request.files.length} {request.files.length === 1 ? 'file' : 'files'} · ~
                    {size(request.bytes)}
                  </strong>
                  <small>{request.name}</small>
                </>
              ) : (
                <small>Review the queue</small>
              )}
            </span>
          </div>
          <div className="batch-actions">
            {draft ? (
              <>
                <Btn
                  title={items?.length ? 'Back to queue' : 'Export audio'}
                  onClick={() => (items?.length ? edit() : u.open('export'))}
                >
                  {items?.length ? 'Back to queue' : 'Export audio'}
                </Btn>
                <Btn
                  title="Save to queue"
                  className="primary"
                  onClick={add}
                  disabled={!plan || u.files.readOnly}
                >
                  Save to queue
                </Btn>
              </>
            ) : (
              <>
                {picker && (
                  <Btn title="Save batch as" onClick={() => render(true)} disabled={disabled}>
                    <FolderOpen /> Save batch as…
                  </Btn>
                )}
                <Btn
                  title={diffOnly ? 'Render updates' : 'Render batch'}
                  className="primary"
                  onClick={() => render(false)}
                  disabled={disabled || !!needsFile}
                >
                  <Download />
                  {diffOnly ? 'Render updates' : 'Render batch'}
                </Btn>
              </>
            )}
          </div>
        </div>
      }
    >
      <div className="delivery batch-app">
        {draft ? (
          <Editor
            key={draft.id}
            u={u}
            m={draft}
            update={(patch) => {
              setDraft((v) => v && { ...v, ...patch })
              setError('')
            }}
          />
        ) : (
          <>
            <div className="batch-heading">
              <div>
                <h3>Saved queue</h3>
                <small>All enabled jobs render in order from revision {revision.slice(0, 8)}.</small>
              </div>
              <Btn
                title="New matrix"
                disabled={reading || u.files.readOnly}
                onClick={() => edit(makeMatrix(song, u.range))}
              >
                <Plus />
                New matrix
              </Btn>
            </div>
            <Queue items={items ?? []} edit={edit} save={save} />
            <div className="batch-review">
              <div>
                <b>Compare a delivery</b>
                <small>
                  Choose a previous batch ZIP, or select all its JSON and audio files together. Verification
                  runs locally.
                </small>
              </div>
              <input
                type="file"
                hidden
                multiple
                aria-label="Previous batch files"
                ref={input}
                onChange={(e) => {
                  const list = Array.from(e.target.files ?? [])
                  e.target.value = ''
                  void verify(list)
                }}
              />
              {reading ? (
                <Btn title="Cancel verification" onClick={() => reader.current?.abort()}>
                  Cancel verification
                </Btn>
              ) : (
                <Btn title="Check previous batch" onClick={() => input.current?.click()}>
                  Check previous batch
                </Btn>
              )}
            </div>
            {checking && (
              <small role="status">
                {reading ? 'Reading files and verifying checksums…' : 'Comparing render inputs…'}
              </small>
            )}
            {ref && (
              <div className="batch-verification">
                <div className="batch-heading">
                  <p role="status">
                    <b className={issues.length ? 'delivery-warning' : 'batch-ok'}>
                      {ref.files.length - issues.length} of {ref.files.length} files verified
                    </b>{' '}
                    · revision {ref.revision.slice(0, 8)}
                    {ref.partial ? ' · updates only' : ''}
                  </p>
                  <Btn
                    title="Clear comparison"
                    onClick={() => {
                      setRef(undefined)
                      setReview(undefined)
                      setDiffOnly(false)
                    }}
                  >
                    Clear
                  </Btn>
                </div>
                {!!issues.length && (
                  <ul className="delivery-warning">
                    {issues.map((f) => (
                      <li key={f.key}>
                        {f.name} · {f.issue}
                      </li>
                    ))}
                  </ul>
                )}
                {comparison && (
                  <>
                    <p>
                      {comparison.changes.length - comparison.delta.files.length} unchanged ·{' '}
                      {comparison.delta.files.length} to render · {comparison.removed.length} no longer
                      requested
                    </p>
                    {!!comparison.removed.length && (
                      <details>
                        <summary>Removed from queue</summary>
                        <ul>
                          {comparison.removed.map((f) => (
                            <li key={f.key}>{f.name}</li>
                          ))}
                        </ul>
                      </details>
                    )}
                    {!!comparison.delta.files.length && (
                      <label className="delivery-toggle">
                        <input
                          type="checkbox"
                          checked={diffOnly}
                          onChange={(e) => setDiffOnly(e.target.checked)}
                        />
                        Render updates only · keep unchanged files from the earlier ZIP
                      </label>
                    )}
                  </>
                )}
              </div>
            )}
          </>
        )}
        {error && (
          <p role="alert" className="delivery-warning">
            {error}
          </p>
        )}
        {problem && (
          <p role="alert" className="delivery-warning">
            {problem}
          </p>
        )}
        {plan?.warnings.map((w) => (
          <small key={w} className="delivery-warning">
            {w}
          </small>
        ))}
        {needsFile && (
          <p className="delivery-warning">
            {picker
              ? 'Use Save as for this large batch.'
              : 'Split this batch into smaller exports for this browser.'}
          </p>
        )}
        {plan && <FileList plan={plan} changes={comparison?.changes} />}
      </div>
    </Dialog>
  )
}
