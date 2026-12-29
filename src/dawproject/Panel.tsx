import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowDownToLine, ArrowUpFromLine, Download, FolderOpen, ShieldCheck } from 'lucide-react'
import { cleanName, head, id } from '../domain'
import { download } from '../session'
import type { Job } from '../model'
import { TransferPanel } from '../transfer/TransferPanel'
import { Btn, Dialog, type Props } from '../ui/common'
import {
  exportDawproject,
  fallbackSize,
  planExport,
  readDawproject,
  type ExchangeIncoming,
  type ExchangeReport,
} from './index'
import { takeDawproject } from './request'
import { LIMIT, MiB } from './types'
import './exchange.css'

const message = (e: unknown) => (e instanceof Error ? e.message : String(e))
const size = (n: number) => (n < MiB ? Math.ceil(n / 1024) + ' KiB' : (n / MiB).toFixed(1) + ' MiB')

function Report({ report }: { report: ExchangeReport }) {
  return (
    <div className="dp-report">
      <div className="dp-title">
        <strong>{report.name}</strong>
        <small>{size(report.bytes)} of referenced audio</small>
      </div>
      <div>{report.summary}</div>
      <small>{report.timing}</small>
      <div className="dp-title">
        <h3>
          Transfer report ·{' '}
          {report.losses.length
            ? report.losses.length + (report.losses.length === 1 ? ' notice' : ' notices')
            : 'No known losses'}
        </h3>
        <Btn
          title="Download transfer report"
          onClick={() =>
            download(
              new Blob([report.text()], { type: 'text/plain' }),
              cleanName(report.name) + ' transfer.txt',
            )
          }
        >
          <Download />
          Save report
        </Btn>
      </div>
      {report.losses.length > 0 && (
        <ul tabIndex={0} aria-label="Transfer notices">
          {report.losses.map((issue, i) => (
            <li key={i}>
              <b>{issue.scope}</b> · {issue.reason}
              {issue.count > 1 ? ' × ' + issue.count : ''}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

export function DawprojectPanel({ u }: Props) {
  const [mode, setMode] = useState<'import' | 'export'>('import')
  const [incoming, setIncoming] = useState<ExchangeIncoming>()
  const [merge, setMerge] = useState(false)
  const [task, setTask] = useState('')
  const [progress, setProgress] = useState(0)
  const [error, fail] = useState('')
  const [complete, done] = useState('')
  const [fallbacks, setFallbacks] = useState(false)
  const selection = useRef<HTMLInputElement>(null)
  const request = useRef<AbortController>(undefined)
  const source = useMemo(
    () => ({ song: u.song, assets: u.project.assets, blobs: u.blobs, sources: u.sources }),
    [u.song, u.project.assets, u.blobs, u.sources],
  )
  const blocked = !!(
    u.timingLocked ||
    u.stretches.busy ||
    u.audition ||
    u.job ||
    u.writer.active ||
    u.editing
  )
  const plan = useMemo(() => {
    if (mode !== 'export') return
    try {
      const preview = planExport(source)
      const estimate = fallbacks ? fallbackSize(source, preview) : undefined
      const issue =
        estimate && (estimate.total >= LIMIT.archive || estimate.wavBytes > LIMIT.entry)
          ? 'The aligned bundle exceeds the archive limit. Save the editable project and export stems separately.'
          : ''
      return { report: preview.report, estimate, issue }
    } catch (error) {
      return { issue: message(error) }
    }
  }, [mode, source, fallbacks])
  const run = useCallback(async (title: string, work: (job: Job) => Promise<void>) => {
    if (request.current) return
    const controller = new AbortController()
    request.current = controller
    setTask(title)
    setProgress(0)
    fail('')
    done('')
    let last = 0
    try {
      await work({
        signal: controller.signal,
        progress: (n) => {
          if (!controller.signal.aborted && performance.now() - last > 60) {
            setProgress(Math.max(0, Math.min(n, 1)))
            last = performance.now()
          }
        },
      })
    } catch (error) {
      if (!controller.signal.aborted) fail(message(error))
      else if (request.current === controller) done('Cancelled. The current project is unchanged.')
    } finally {
      if (request.current === controller) {
        request.current = undefined
        setTask('')
      }
    }
  }, [])
  const inspect = useCallback(
    (file: File) => {
      setIncoming(undefined)
      setMode('import')
      return run('Checking DAWproject and embedded audio', async (job) => {
        const checked = await readDawproject(file, job)
        job.signal?.throwIfAborted()
        setIncoming(checked)
      })
    },
    [run],
  )
  useEffect(() => {
    const file = takeDawproject(u)
    if (file) void inspect(file)
    return () => {
      request.current?.abort()
      request.current = undefined
    }
  }, [u, inspect])

  const open = () =>
    incoming &&
    run('Saving the current session', async (job) => {
      const before = u.project
      await u.files.safeToLeave()
      job.signal?.throwIfAborted()
      if (
        u.project !== before ||
        u.panel !== 'dawproject' ||
        u.timingLocked ||
        u.audition ||
        u.stretches.busy ||
        u.job
      )
        throw Error('The active session changed. Review this transfer again.')
      u.replace({ ...incoming.project, id: id() }, [...incoming.prepared.values()])
      u.files.changed()
      u.alert('Opened ' + incoming.report.name + ' as a new project.')
    })
  const exportFile = () =>
    run(fallbacks ? 'Rendering aligned tracks and packaging' : 'Packaging DAWproject', async (job) => {
      const before = u.project
      const result = await exportDawproject(source, { fallbacks }, job)
      job.signal?.throwIfAborted()
      if (u.project !== before || u.song !== source.song || u.panel !== 'dawproject')
        throw Error('The session changed. Export the current version again.')
      download(result.blob, result.name)
      done('Download requested · ' + result.name + ' · ' + size(result.blob.size))
    })
  if (merge && incoming) return <TransferPanel u={u} initial={incoming} onBack={() => setMerge(false)} />
  function change(tab: 'import' | 'export') {
    setMode(tab)
    fail('')
    done('')
  }
  const choose = (
    <Btn
      title="Choose DAWproject"
      className={incoming ? '' : 'primary'}
      onClick={() => selection.current?.click()}
    >
      <FolderOpen />
      {incoming ? 'Change file' : 'Choose DAWproject'}
    </Btn>
  )
  return (
    <Dialog
      u={u}
      title="DAWproject exchange"
      wide
      footer={
        task ? (
          <div className="dp-actions">
            <Btn title="Cancel transfer" onClick={() => request.current?.abort()}>
              Cancel transfer
            </Btn>
          </div>
        ) : mode === 'import' ? (
          incoming ? (
            <div className="dp-actions">
              {choose}
              <Btn
                title="Import selected tracks"
                disabled={blocked || u.files.readOnly}
                onClick={() => setMerge(true)}
              >
                Import selected tracks
              </Btn>
              <Btn
                title="Open as new project"
                className="primary"
                disabled={blocked}
                onClick={() => void open()}
              >
                Open as new project
              </Btn>
            </div>
          ) : undefined
        ) : (
          <div className="dp-actions">
            <small>
              {plan?.estimate
                ? 'About ' + size(plan.estimate.total) + ' with ' + plan.estimate.count + ' WAVs'
                : ''}
            </small>
            <Btn
              title={fallbacks ? 'Download exchange ZIP' : 'Download DAWproject'}
              className="primary"
              disabled={blocked || !!plan?.issue || !plan?.report}
              onClick={() => void exportFile()}
            >
              <Download />
              {fallbacks ? 'Download exchange ZIP' : 'Download DAWproject'}
            </Btn>
          </div>
        )
      }
    >
      <section className="dp-exchange">
        <input
          hidden
          type="file"
          accept=".dawproject"
          aria-label="Choose DAWproject file"
          ref={selection}
          onChange={(event) => {
            const file = event.currentTarget.files?.[0]
            event.currentTarget.value = ''
            if (file) void inspect(file)
          }}
        />
        <div className="dp-title">
          <div role="group" aria-label="Exchange direction" className="dp-actions">
            <Btn
              title="Import DAWproject"
              disabled={!!task}
              active={mode === 'import'}
              onClick={() => change('import')}
            >
              <ArrowDownToLine />
              Import
            </Btn>
            <Btn
              title="Export DAWproject"
              disabled={!!task}
              active={mode === 'export'}
              onClick={() => change('export')}
            >
              <ArrowUpFromLine />
              Export
            </Btn>
          </div>
          <small>
            <ShieldCheck />
            Local only · DAWproject 1.0
          </small>
        </div>
        {task ? (
          <div className="dp-card" role="status">
            <strong>{task}</strong>
            <progress max={1} value={progress || undefined} />
            <small>Cancel before completion to discard this transfer.</small>
          </div>
        ) : mode === 'import' ? (
          incoming ? (
            <>
              <Report report={incoming.report} />
              <details>
                <summary>Included tracks</summary>
                {head(incoming.project).song.tracks.map((t) => (
                  <p key={t.id}>
                    {t.name} · {t.kind} · {t.clips.length} clips
                  </p>
                ))}
              </details>
              <small>
                Open in a new project with its tempo and meter, or choose tracks to merge into {u.song.name}.
                External plug-ins stay inactive.
              </small>
            </>
          ) : (
            <div className="dp-card">
              <h3>Open an exchange file</h3>
              <p>
                Choose a self-contained .dawproject with embedded audio. Review tracks, timing and unsupported
                features before making any changes.
              </p>
              {choose}
              <small>
                Maximum 2 GiB total and 1 GiB per file. External files and plug-in states are never opened.
              </small>
            </div>
          )
        ) : (
          <>
            <p>
              Transfer the current arrangement, including original audio outside visible trims. Check media
              and embedded metadata before sharing.
            </p>
            {plan?.report && <Report report={plan.report} />}
            <label className="dp-option">
              <input
                type="checkbox"
                checked={fallbacks}
                onChange={(e) => {
                  setFallbacks(e.target.checked)
                  done('')
                  fail('')
                }}
              />{' '}
              Include aligned WAVs and MIDI in an exchange ZIP
            </label>
            <small>
              {fallbacks
                ? 'Includes the editable file, a stereo mix, post-fader tracks and returns, a report and MIDI when present. WAVs start at zero and follow current mutes and solos.'
                : 'Instruments and effects can sound different in another workstation. Include an audio backup to preserve their sound.'}
            </small>
            <div className="dp-title">
              <small>
                For a mixelry recipient, include original device settings and a ready-to-play mix.
              </small>
              <Btn title="Open portable prints" disabled={blocked} onClick={() => u.open('portable-print')}>
                Portable prints
              </Btn>
            </div>
            {plan?.issue && (
              <p role="alert" className="hot">
                {plan.issue}
              </p>
            )}
          </>
        )}
        {blocked && !task && (
          <p role="alert" className="hot">
            Finish the active recording, render, audition or edit first.
          </p>
        )}
        {error && (
          <p role="alert" className="hot">
            {error}
          </p>
        )}
        {complete && <p role="status">{complete}</p>}
      </section>
    </Dialog>
  )
}
