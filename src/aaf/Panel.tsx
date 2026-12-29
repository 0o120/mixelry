import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AudioLines, Download, FolderOpen, ShieldCheck } from 'lucide-react'
import { cleanName, clock, id } from '../domain'
import type { Job } from '../model'
import { download } from '../session'
import { TransferPanel } from '../transfer/TransferPanel'
import { Btn, Dialog, type Props } from '../ui/common'
import { phase } from './common'
import {
  alignedArchive,
  inspectAaf,
  matchAudio,
  mismatch,
  placementReport,
  scanLinks,
  stageAaf,
  type AafIncoming,
  type AafSequence,
  type LocalAudio,
} from './index'
import { takeAaf } from './request'
import type { AafMedia } from './types'
import './aaf.css'

type Status = { text: string; progress: number }
function layout(media: Pick<AafMedia, 'channels' | 'rate' | 'frames' | 'bits'>) {
  return [
    media.channels
      ? media.channels === 1
        ? 'Mono'
        : media.channels === 2
          ? 'Stereo'
          : media.channels + ' ch'
      : '',
    media.rate ? media.rate.toLocaleString() + ' Hz' : '',
    media.bits ? media.bits + ' bit' : '',
    media.frames && media.rate ? (media.frames / media.rate).toFixed(3) + ' s' : '',
  ]
    .filter(Boolean)
    .join(' · ')
}

export function AafPanel({ u }: Props) {
  const [pending, setPending] = useState<Status>()
  const [error, fail] = useState('')
  const [notice, noticeText] = useState('')
  const [sequence, setSequence] = useState<AafSequence>()
  const [ready, accept] = useState<AafIncoming>()
  const [candidates, offer] = useState<LocalAudio[]>([])
  const [manual, pick] = useState(new Map<string, string>())
  const [atClock, setClock] = useState(false)
  const [merge, setMerge] = useState(false)
  const controller = useRef<AbortController>(undefined)
  const input = useRef<HTMLInputElement>(null)
  const links = useRef<HTMLInputElement>(null)
  const sources = sequence?.media
  const requested = useMemo(() => sources?.filter((m) => !m.embedded) ?? [], [sources])
  const matched = useMemo(() => matchAudio(requested, candidates, manual), [requested, candidates, manual])
  const unresolved = requested.length - matched.size
  const blocked = !!(
    u.timingLocked ||
    u.stretches.busy ||
    u.audition ||
    u.job ||
    u.writer.active ||
    u.editing
  )
  const slotBySource = useMemo(() => {
    const map = new Map<string, string>()
    for (const track of sequence?.tracks ?? [])
      for (const item of track.regions) {
        if (!map.has(item.source)) map.set(item.source, track.name + ' · ' + clock(item.start))
      }
    return map
  }, [sequence])
  const run = useCallback(async (text: string, fn: (job: Job) => Promise<void>) => {
    if (controller.current) return
    const current = new AbortController()
    controller.current = current
    setPending({ text, progress: 0 })
    fail('')
    noticeText('')
    let last = -Infinity
    try {
      await fn({
        signal: current.signal,
        progress: (n) => {
          if (!current.signal.aborted && performance.now() - last > 70) {
            setPending({ text, progress: n })
            last = performance.now()
          }
        },
      })
    } catch (error) {
      if (!current.signal.aborted) fail(error instanceof Error ? error.message : String(error))
      else if (controller.current === current) noticeText('Cancelled. Your current project is unchanged.')
    } finally {
      if (controller.current === current) {
        controller.current = undefined
        setPending(undefined)
      }
    }
  }, [])
  const inspect = useCallback(
    (file: File, linked: File[] = []) => {
      accept(undefined)
      pick(new Map())
      offer([])
      setSequence(undefined)
      setClock(false)
      return run('Reading the AAF sequence', async (job) => {
        const found = await inspectAaf(file, phase(job, 0, linked.length ? 0.65 : 1))
        job.signal?.throwIfAborted()
        setSequence(found)
        if (linked.length && found.media.some((m) => !m.embedded)) {
          const audio = await scanLinks(linked, phase(job, 0.65, 1))
          job.signal?.throwIfAborted()
          offer(audio)
        }
      })
    },
    [run],
  )
  useEffect(() => {
    const pending = takeAaf(u)
    if (pending) void inspect(pending.file, pending.links)
    return () => {
      controller.current?.abort()
      controller.current = undefined
    }
  }, [u, inspect])
  const browse = (files: File[]) =>
    run('Checking selected local audio', async (job) => {
      const items = await scanLinks(files, job)
      job.signal?.throwIfAborted()
      const byHash = new Map([...candidates, ...items].map((file) => [file.id, file]))
      if (byHash.size > 512) throw Error('Choose up to 512 distinct linked audio files.')
      offer([...byHash.values()])
    })
  const verify = () =>
    sequence &&
    run('Verifying originals and edit handles', async (job) => {
      const next = await stageAaf(sequence, matched, job, atClock)
      job.signal?.throwIfAborted()
      accept(next)
    })
  const open = () =>
    ready &&
    run('Saving the current session', async (job) => {
      const before = u.project
      await u.files.safeToLeave()
      job.signal?.throwIfAborted()
      if (
        u.project !== before ||
        u.panel !== 'aaf' ||
        u.timingLocked ||
        u.stretches.busy ||
        u.audition ||
        u.job
      )
        throw Error('The current session changed. Review the placement again.')
      u.replace({ ...ready.project, id: id() }, [...ready.prepared.values()])
      if (ready.shift) u.seekVisible(ready.shift + ready.sequence.lead)
      u.files.changed()
      u.alert('Opened ' + ready.sequence.name + ' as a new project.')
    })
  const render = () =>
    ready &&
    run('Rendering aligned WAV files', async (job) => {
      const zip = await alignedArchive(ready, job)
      job.signal?.throwIfAborted()
      download(zip, cleanName(ready.sequence.name) + ' aligned.zip')
      noticeText('Aligned WAV download requested.')
    })
  if (merge && ready) return <TransferPanel u={u} initial={ready} onBack={() => setMerge(false)} />
  const choose = (
    <Btn title="Choose AAF file" className={sequence ? '' : 'primary'} onClick={() => input.current?.click()}>
      <FolderOpen />
      {sequence ? 'Change AAF' : 'Choose AAF file'}
    </Btn>
  )
  const stage = ready?.sequence ?? sequence
  const zero = stage?.clock
  const shift = stage && zero && atClock ? zero.origin - stage.lead : 0
  const issues = stage?.issues ?? []
  const count = stage?.tracks.reduce((n, t) => n + t.regions.length, 0) ?? 0
  const report = ready?.report ?? (stage ? placementReport(stage, shift) : '')
  return (
    <Dialog
      title="Import AAF audio"
      wide
      u={u}
      footer={
        pending ? (
          <div className="aaf-actions">
            <Btn title="Cancel AAF" onClick={() => controller.current?.abort()}>
              Cancel
            </Btn>
          </div>
        ) : ready ? (
          <div className="aaf-actions">
            <Btn
              title="Review AAF links"
              onClick={() => {
                accept(undefined)
                fail('')
                noticeText('')
              }}
            >
              Review links
            </Btn>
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
        ) : sequence ? (
          <div className="aaf-actions">
            {choose}
            <Btn
              title="Verify AAF audio"
              className="primary"
              disabled={unresolved > 0 || blocked}
              onClick={() => void verify()}
            >
              Verify AAF audio
            </Btn>
          </div>
        ) : undefined
      }
    >
      <div className="aaf-app">
        <input
          hidden
          ref={input}
          aria-label="Choose AAF document"
          type="file"
          accept=".aaf"
          onChange={(e) => {
            const file = e.currentTarget.files?.[0]
            e.currentTarget.value = ''
            if (file) void inspect(file)
          }}
        />
        <input
          hidden
          multiple
          ref={links}
          type="file"
          aria-label="Linked AAF audio files"
          accept=".wav,.wave,.bwf,.aiff,.aif,.aifc"
          onChange={(e) => {
            const local = Array.from(e.currentTarget.files ?? [])
            e.currentTarget.value = ''
            if (local.length) void browse(local)
          }}
        />
        {pending ? (
          <div className="aaf-card">
            <strong role="status">{pending.text}</strong>
            <progress max={1} value={pending.progress || undefined} />
          </div>
        ) : !stage ? (
          <div className="aaf-card">
            <h3>Open an audio sequence</h3>
            <p>
              Choose one AAF with embedded PCM or linked WAV and AIFF files. Check track placement, fades and
              source handles before opening or merging.
            </p>
            {choose}
            <small>
              <ShieldCheck />
              Local files only. External paths are never opened. Maximum 2 GiB.
            </small>
          </div>
        ) : (
          <>
            <div className="aaf-title">
              <AudioLines />
              <div>
                <strong>{stage.name}</strong>
                <small>
                  {stage.tracks.length} audio tracks · {count} regions ·{' '}
                  {stage.media.length - requested.length} embedded · {requested.length} linked
                </small>
              </div>
              <span className="mono">{zero ? zero.label : 'No timecode'}</span>
            </div>
            {zero && !ready && (
              <div className="aaf-card">
                <label>
                  <input
                    type="checkbox"
                    checked={atClock}
                    disabled={zero.origin < stage.lead}
                    onChange={(e) => setClock(e.currentTarget.checked)}
                  />
                  Place sequence at source timecode
                </label>
                <small>
                  {zero.rate.toFixed(6)} fps{zero.drop ? ' · drop frame' : ''} · Sequence zero at project
                  sample {stage.lead + shift}. The original timecode is marked in the new project.
                </small>
              </div>
            )}
            {!ready && requested.length > 0 && (
              <div className="aaf-card">
                <div className="aaf-actions">
                  <strong>
                    {matched.size} of {requested.length} linked
                  </strong>
                  <Btn title="Add local audio" onClick={() => links.current?.click()}>
                    <FolderOpen />
                    Add local audio
                  </Btn>
                </div>
                <small>
                  Choose the untrimmed originals. Unique matching names are suggested. For duplicates, choose
                  by file details and SHA-256 prefix. No path is opened automatically.
                </small>
                <div className="aaf-links">
                  {requested.map((src, i) => {
                    const active = matched.get(src.key)
                    return (
                      <div key={src.key} className="aaf-match">
                        <div>
                          <b>{src.name}</b>
                          <small>{slotBySource.get(src.key)}</small>
                          <small>{layout(src)}</small>
                        </div>
                        <select
                          aria-label={'Local media ' + (i + 1) + ' · ' + src.name}
                          value={active?.id ?? ''}
                          onChange={(e) => pick(new Map(manual).set(src.key, e.currentTarget.value))}
                        >
                          <option value="">Choose local file…</option>
                          {candidates.map((candidate) => {
                            const reason = mismatch(src, candidate)
                            return (
                              <option key={candidate.id} value={candidate.id} disabled={!!reason}>
                                {candidate.id.slice(0, 12)} · {candidate.file.name} · {layout(candidate)}
                                {reason ? ' · ' + reason : ''}
                              </option>
                            )
                          })}
                        </select>
                      </div>
                    )
                  })}
                </div>
                {unresolved > 0 && (
                  <small role="status">
                    Resolve {unresolved} missing or ambiguous {unresolved === 1 ? 'source' : 'sources'} before
                    continuing.
                  </small>
                )}
              </div>
            )}
            {!!issues.length && (
              <div className="aaf-warnings" role="region" aria-label="AAF notices" tabIndex={0}>
                {issues.map((issue, i) => (
                  <p key={i}>
                    <b>
                      {issue.track} · {clock(issue.frame + shift)}
                    </b>{' '}
                    {issue.reason}
                  </p>
                ))}
              </div>
            )}
            <div className="aaf-card">
              <div className="aaf-actions">
                <h3>{ready ? 'Verified placement' : 'Placement preview'}</h3>
                <Btn
                  title="Download placement report"
                  onClick={() =>
                    download(
                      new Blob([report], { type: 'text/plain' }),
                      cleanName(stage.name) + ' placement.txt',
                    )
                  }
                >
                  <Download />
                  Report
                </Btn>
              </div>
              <div className="aaf-list" tabIndex={0} role="region" aria-label="AAF track timing">
                {stage.tracks.map((t) => (
                  <div key={t.slot}>
                    <strong>{t.name}</strong>
                    <small>
                      {t.regions.length} {t.regions.length === 1 ? 'region' : 'regions'} · {t.rate.toFixed(3)}{' '}
                      units/s
                    </small>
                    <span className="mono">{clock(t.regions[0].start + shift)}</span>
                  </div>
                ))}
              </div>
              {ready ? (
                <>
                  <small>
                    WAVs align to the same start without adding timecode silence. They include the supported
                    gain and fades.
                  </small>
                  <Btn title="Download aligned WAVs" onClick={() => void render()} disabled={blocked}>
                    <Download />
                    Download aligned WAVs
                  </Btn>
                </>
              ) : (
                <small>
                  Review track times above. The report lists every cut, offset and available trim handle.
                </small>
              )}
            </div>
          </>
        )}
        {error && (
          <p role="alert" className="hot">
            {error}
          </p>
        )}
        {notice && <p role="status">{notice}</p>}
        {blocked && !pending && (
          <p role="alert">Finish the current recording, render, audition or edit first.</p>
        )}
      </div>
    </Dialog>
  )
}
