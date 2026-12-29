import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Archive, AudioLines, Check, Download, FolderOpen, Headphones, Layers } from 'lucide-react'
import { cleanName, clock } from '../domain'
import { mediaTask, printSources } from '../media'
import type { Job, Project } from '../model'
import { download } from '../session'
import { packProject } from '../storage'
import { applyTransfer } from '../transfer/stage'
import { Btn, Dialog, type Props } from '../ui/common'
import { Audition } from './Audition'
import { Chooser } from './Chooser'
import { assemble, estimate, originals, recover, sourceCopy } from './package'
import { mutedCopies } from './review'
import { overview, peakText, processingReport, type Overview } from './summary'
import type { Bundle, Rendered } from './types'
import './portable.css'

const size = (n: number) => (n / 1024 ** 2).toFixed(1) + ' MiB'
const message = (e: unknown) => (e instanceof Error ? e.message : String(e))
function blockedNow(u: Props['u']) {
  return !!(
    u.timingLocked ||
    u.stretches.busy ||
    u.job ||
    u.writer.active ||
    u.editing ||
    u.files.missing.length ||
    (u.audition && u.pairOwner !== 'portable-print')
  )
}

function Issues({ inventory, received }: { inventory: Overview; received: boolean }) {
  if (!inventory.issues && !inventory.safe) return null
  return (
    <aside className="pp-warning" aria-label="Device compatibility">
      <strong>
        {inventory.issues > 0
          ? inventory.issues + ' unavailable or unsupported in this build'
          : 'Review safe mode'}
      </strong>
      <small>
        {inventory.affected > 0 &&
          'Unavailable active inserts pass dry audio. Unsupported instrument voices are silent. '}
        {inventory.safe && 'Safe mode has bypassed inserts. '}
        {received
          ? 'These limits apply when editing the source. The sender’s prints play as audio.'
          : 'Disabled and frozen devices are listed separately. Only the active sound can be printed.'}
      </small>
      {inventory.issues > 0 && (
        <div className="pp-issues">
          {inventory.channels
            .filter((c) => c.issues)
            .map((c) => (
              <small key={c.track.id}>
                <b>{c.track.name}</b> ·{' '}
                {c.devices
                  .filter((d) => d.unavailable)
                  .map((d) => d.type + ' · ' + d.state)
                  .join(' / ')}
              </small>
            ))}
        </div>
      )}
    </aside>
  )
}

function ReviewFacts({
  bundle,
  inventory,
  received,
}: {
  bundle: Bundle
  inventory: Overview
  received: boolean
}) {
  const fact = bundle.rendered.portablePrint
  return (
    <>
      <div className="pp-head">
        <strong>{bundle.source.song.name}</strong>
        <Btn
          title="Download processing report"
          onClick={() =>
            download(
              new Blob([processingReport(bundle, inventory)], { type: 'text/plain' }),
              cleanName(bundle.source.song.name) + ' processing.txt',
            )
          }
        >
          <Download />
          Report
        </Btn>
      </div>
      <div className="pp-stats">
        <span>
          <small>Full mix</small>
          <b>{clock(fact.frames)}</b>
        </span>
        <span>
          <small>True peak</small>
          <b>{fact.truePeakDb === undefined ? 'Silence' : fact.truePeakDb.toFixed(2) + ' dBTP'}</b>
        </span>
        <span>
          <small>Integrated</small>
          <b>{fact.lufs === undefined ? 'Below gate' : fact.lufs.toFixed(1) + ' LUFS'}</b>
        </span>
        <span>
          <small>Aligned prints</small>
          <b>{fact.outputs.length} · 48 kHz</b>
        </span>
      </div>
      {fact.acknowledged && (
        <small className="pp-alert">
          The sender printed with unavailable processing or safe-mode bypasses.
        </small>
      )}
      {received && <Issues inventory={inventory} received />}
    </>
  )
}

export function PortablePrintPanel({ u }: Props) {
  const received = useMemo(() => recover(u.project, u.blobs), [u.project, u.blobs])
  const [staged, stage] = useState<{ bundle: Bundle; project: Project }>()
  const bundle = received.bundle ?? staged?.bundle
  const restore = !!received.bundle
  const original = bundle?.source.song ?? u.song
  const inventory = useMemo(() => overview(original), [original])
  const [picks, pick] = useState(() => new Set(restore ? [] : original.tracks.map((t) => t.id)))
  const [dry, bypass] = useState(true)
  const [sourceMode, showSource] = useState(false)
  const [consent, acknowledge] = useState(false)
  const [ackOver, approve] = useState(false)
  const [status, state] = useState('')
  const [progress, update] = useState(0)
  const [error, fail] = useState('')
  const [notice, inform] = useState('')
  const controller = useRef<AbortController>(undefined)
  const stale = !!staged && staged.project !== u.project
  const blocked = blockedNow(u) || stale
  const needsConsent = !!(inventory.affected || inventory.safe)
  const fact = bundle?.rendered.portablePrint
  const mix = fact?.outputs[0]
  const checkMix = !!mix && (mix.first < 0 || mix.over > 0 || (fact?.truePeakDb ?? -1) > 0)
  const estimateSource = useMemo(() => {
    if (bundle || received.error) return
    try {
      const all = originals(u.project, u.blobs)
      return { bytes: all.bytes, count: all.blobs.size }
    } catch (e) {
      return { error: message(e) }
    }
  }, [bundle, received.error, u.project, u.blobs])
  const estimatePrints = useMemo(() => {
    if (bundle || received.error) return
    try {
      return { plan: estimate(u.project, u.sources, picks) }
    } catch (e) {
      return { error: message(e) }
    }
  }, [bundle, received.error, u.project, u.sources, picks])
  const proposal = useMemo(() => {
    if (!bundle || !restore || !sourceMode || !picks.size) return
    try {
      return { plan: mutedCopies(u.project, u.song, bundle, picks, dry) }
    } catch (e) {
      return { error: message(e) }
    }
  }, [bundle, restore, sourceMode, picks, dry, u.project, u.song])
  const problem = received.error || estimateSource?.error || estimatePrints?.error || proposal?.error
  const run = useCallback(
    async (title: string, task: (job: Job) => Promise<void>) => {
      if (controller.current) return
      const next = new AbortController()
      controller.current = next
      state(title)
      update(0)
      fail('')
      inform('')
      u.endAudition('portable-print')
      let last = -Infinity
      try {
        await task({
          signal: next.signal,
          progress: (f) => {
            if (!next.signal.aborted && performance.now() - last > 60) {
              update(Math.min(1, Math.max(0, f)))
              last = performance.now()
            }
          },
        })
      } catch (e) {
        if (!next.signal.aborted) fail(message(e))
        else if (controller.current === next) inform('Cancelled. Your current session is unchanged.')
      } finally {
        if (controller.current === next) {
          controller.current = undefined
          state('')
        }
      }
    },
    [u],
  )
  useLayoutEffect(
    () => () => {
      controller.current?.abort()
      controller.current = undefined
      u.endAudition('portable-print')
    },
    [u],
  )
  function unchanged(project: Project, job: Job) {
    job.signal?.throwIfAborted()
    if (u.project !== project || u.panel !== 'portable-print' || blockedNow(u))
      throw Error('The session changed. Review the active project before continuing.')
  }
  const render = () =>
    run('Rendering the mix and channels together', async (job) => {
      const before = u.project
      unchanged(before, job)
      if ((needsConsent && !consent) || !estimatePrints?.plan || problem)
        throw Error('Review the selected channels and missing devices first.')
      const result = await mediaTask<Rendered>(
        {
          op: 'portablePrint',
          song: u.song,
          sources: printSources(u.song, u.sources),
          picks: original.tracks.filter((t) => picks.has(t.id)).map((t) => t.id),
        },
        job,
      )
      unchanged(before, job)
      const prepared = assemble(before, u.blobs, result, consent)
      if (result.frames !== estimatePrints.plan.frames)
        throw Error('The print timing changed while rendering. Please review the session again.')
      stage({ bundle: prepared, project: before })
      approve(false)
    })
  const save = () =>
    bundle &&
    run('Verifying all media and collecting the portable project', async (job) => {
      const before = u.project
      unchanged(before, job)
      if (stale || (checkMix && !ackOver)) throw Error('Check the current print before downloading.')
      const file = await packProject(bundle.project, bundle.blobs, true, job)
      unchanged(before, job)
      download(file, cleanName(original.name) + ' - portable prints.mixelry')
      inform('Download requested · ' + size(file.size) + ' · your current project is unchanged.')
    })
  const copy = () =>
    bundle &&
    run('Saving your current project before opening a separate editable copy', async (job) => {
      const before = u.project
      const output = sourceCopy(bundle)
      await u.files.safeToLeave()
      unchanged(before, job)
      const media = Object.values(output.assets).map((asset) => {
        const item = u.library.get(asset.id)
        if (!item) throw Error('Relink the missing original ' + asset.name + ' before restoring.')
        return item
      })
      u.replace(output, media)
      u.files.changed()
      u.alert('Opened an independent editable copy. Your previous project is still in Projects.')
    })
  const merge = () =>
    bundle &&
    proposal?.plan &&
    run('Preparing muted originals', async (job) => {
      const before = u.project
      unchanged(before, job)
      if (!proposal.plan) throw Error('Choose tracks to add.')
      await applyTransfer(u, bundle, proposal.plan, job)
    })
  const plan = estimatePrints?.plan
  const footer = (
    <div className="pp-footer">
      {status ? (
        <Btn title="Cancel portable prints" onClick={() => controller.current?.abort()}>
          Cancel
        </Btn>
      ) : received.error ? (
        <Btn title="View project versions" onClick={() => u.open('versions')}>
          Versions
        </Btn>
      ) : !bundle ? (
        <>
          <small>{plan ? size(plan.bytes) + ' of new audio' : 'Check the print selection'}</small>
          <Btn
            title="Render portable prints"
            className="primary"
            disabled={blocked || !!problem || !plan || (needsConsent && !consent)}
            onClick={() => void render()}
          >
            <AudioLines />
            Render portable prints
          </Btn>
        </>
      ) : restore ? (
        sourceMode ? (
          <>
            <Btn title="Open source copy" disabled={blocked} onClick={() => void copy()}>
              <FolderOpen />
              Open source copy
            </Btn>
            <Btn
              title="Add muted copies"
              disabled={blocked || u.files.readOnly || !proposal?.plan}
              className="primary"
              onClick={() => void merge()}
            >
              <Layers />
              Add muted copies
            </Btn>
          </>
        ) : (
          <>
            <Btn
              title="Save full history"
              onClick={() => void u.files.portable(true)}
              disabled={blocked || !!u.audition}
            >
              <Archive />
              Save full history
            </Btn>
            <Btn title="Review editable source" onClick={() => showSource(true)} className="primary">
              <Layers />
              Review editable source
            </Btn>
          </>
        )
      ) : (
        <>
          <Btn
            title="Back to print choices"
            onClick={() => {
              stage(undefined)
              inform('')
              fail('')
            }}
          >
            Back
          </Btn>
          <Btn
            title="Download portable prints"
            disabled={blocked || (checkMix && !ackOver)}
            className="primary"
            onClick={() => void save()}
          >
            <Download />
            Download portable prints
          </Btn>
        </>
      )}
    </div>
  )
  return (
    <Dialog title="Portable prints" wide u={u} footer={footer}>
      <section className="pp-app">
        {status ? (
          <div className="pp-card" role="status">
            <strong>{status}</strong>
            <progress aria-label={status} max={1} value={progress || undefined} />
          </div>
        ) : received.error ? null : !bundle ? (
          <>
            <div className="pp-head">
              <strong>Keep the sound and editable setup</strong>
              <span className="mono">Float32 · 48 kHz</span>
            </div>
            <small>
              One .mixelry opens on the finished mix with separate post-fader prints muted. A second revision
              keeps the current source and device settings. Earlier history is excluded.
            </small>
            <Issues inventory={inventory} received={false} />
            {needsConsent && (
              <label className="pp-option">
                <input type="checkbox" checked={consent} onChange={(e) => acknowledge(e.target.checked)} />
                Print the current sound with these bypasses or silent voices
              </label>
            )}
            <Chooser inventory={inventory} selected={picks} set={pick} restore={false} />
            {plan && (
              <div className="pp-head">
                <small>
                  {estimateSource?.count} originals · {size(estimateSource?.bytes ?? 0)} · {plan.count} prints
                  · {clock(plan.frames)} each
                </small>
                <small>From sample 0 · {plan.frames - plan.body} tail samples</small>
              </div>
            )}
            <small>
              Current mutes and solos apply. Review source media and private metadata before sharing. No
              external plug-in code is loaded.
            </small>
          </>
        ) : (
          <>
            {restore && (
              <div className="pp-head">
                <div className="pp-actions" role="group" aria-label="Portable print view">
                  <Btn title="Review prints" active={!sourceMode} onClick={() => showSource(false)}>
                    <Headphones />
                    Prints
                  </Btn>
                  <Btn title="Inspect editable source" active={sourceMode} onClick={() => showSource(true)}>
                    <Layers />
                    Editable source
                  </Btn>
                </div>
                <small>Save full history to keep the source and edits.</small>
              </div>
            )}
            {!sourceMode ? (
              <>
                <ReviewFacts bundle={bundle} inventory={inventory} received={restore} />
                <Audition u={u} bundle={bundle} inventory={inventory} blocked={blocked} />
                {checkMix && !restore && mix && (
                  <label className="pp-option pp-alert">
                    <input type="checkbox" checked={ackOver} onChange={(e) => approve(e.target.checked)} />
                    {mix.first < 0
                      ? 'Keep this mix with no signal above −120 dBFS'
                      : 'Keep the untrimmed Float32 mix above full scale · sample peak ' + peakText(mix.peak)}
                  </label>
                )}
                <small>
                  Only the mix plays when the original file opens. The other tracks can contain overlapping
                  bus and send audio. Audition them individually.
                </small>
              </>
            ) : (
              <>
                <Issues inventory={inventory} received />
                <small>
                  <b>Open source copy</b> saves this session and opens a new project with the exact source,
                  routes, master and freeze states. Use Processors there to review or replace unavailable
                  devices.
                </small>
                <Chooser inventory={inventory} selected={picks} set={pick} restore />
                <label className="pp-option">
                  <input type="checkbox" checked={dry} onChange={(e) => bypass(e.target.checked)} />
                  Bypass inserts on the added copies
                </label>
                <small>
                  <b>Add muted copies</b> brings editable originals and dependencies into this project at
                  their original times. Frozen tracks are unfrozen. Instruments stay assigned and this master
                  stays in place.
                </small>
                {proposal?.plan && (
                  <details className="pp-device" open>
                    <summary>{proposal.plan.channels.length} new muted channels · no replacements</summary>
                    <pre>
                      {proposal.plan.channels
                        .map((c) => c.track.name + ' · ' + c.reason)
                        .concat(proposal.plan.notices)
                        .join('\n')}
                    </pre>
                  </details>
                )}
              </>
            )}
          </>
        )}
        {!status && blocked && (
          <p role="alert" className="hot">
            {stale
              ? 'The source project changed. Return to setup and print again.'
              : u.files.missing.length
                ? 'Relink missing media before continuing.'
                : 'Finish the active audition, edit, recording or render first.'}
          </p>
        )}
        {(error || problem) && (
          <p role="alert" className="hot">
            {error || problem}
          </p>
        )}
        {notice && (
          <div role="status" className="pp-notice">
            <Check />
            {notice}
          </div>
        )}
      </section>
    </Dialog>
  )
}
