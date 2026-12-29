import { useEffect, useMemo, useRef, useState } from 'react'
import { Download, FolderOpen, RefreshCw, Save, Trash2 } from 'lucide-react'
import { cleanName } from '../domain'
import { instrumentSpecs } from '../engine/instruments'
import type { Job, Track } from '../model'
import { decodeAsset, download } from '../session'
import { Btn, Dialog, Field, type Props } from '../ui/common'
import { Controls, settings } from './Controls'
import { dependencies, locatePatch, readPatch, savePatch, type PatchFile } from './file'
import { describePatch, graph, type Patch } from './graph'
import { stagePatch } from './install'
import { loadLocal, localPatches, removeLocal, saveLocal, type Summary } from './library'
import { takePatch } from './request'
import { validatePatch } from './validate'
import './patch.css'

const size = (n: number) =>
  n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(1) + ' KiB' : (n / 1048576).toFixed(1) + ' MiB'
const when = (n: number) => new Date(n).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const message = (error: unknown) => (error instanceof Error ? error.message : String(error))
const title = (t: Track) => t.patch?.name ?? t.name
const filename = (name: string) => cleanName(name) + '.mxpatch'
const amount = (count: number, name: string) => count + ' ' + name + (count === 1 ? '' : 's')

function Details({ patch, missing }: { patch: Patch; missing?: Set<string> }) {
  const { entry, root, edges } = graph(patch.tracks, patch.root)
  const names = new Map(patch.tracks.map((t) => [t.id, t.name]))
  const sources = Object.values(patch.assets)
  const bytes = sources.reduce((n, a) => n + a.size, 0)
  const effects = patch.tracks.reduce((n, t) => n + t.effects.length, 0)
  const layers = (inst: Track['instrument']): number =>
    inst ? 1 + (inst.layers ?? []).reduce((n, v) => n + layers(v), 0) : 0
  return (
    <div className="patch-dependencies">
      <div className="patch-row">
        <strong>{instrumentSpecs[root.instrument!.type].name}</strong>
        <small>
          {amount(layers(root.instrument), 'layer')} · {amount(effects, 'insert')} ·{' '}
          {amount(root.macros?.length ?? 0, 'control')}
        </small>
      </div>
      <details open={!!missing?.size || undefined}>
        <summary>
          Samples and impulses · {sources.length} · {size(bytes)}
        </summary>
        {!sources.length && <small>This patch does not need audio files.</small>}
        {sources.map((a) => (
          <div className="patch-row" key={a.id}>
            <span className="patch-name">
              <strong title={a.name}>{a.name}</strong>
              <small>
                {a.rate} Hz · {a.channels} ch · {a.id.slice(0, 10)}
              </small>
              {(a.metadata?.packLicense || a.metadata?.mixelryLicense) && (
                <small>{a.metadata?.packLicense ?? a.metadata?.mixelryLicense}</small>
              )}
            </span>
            <span className={missing?.has(a.id) ? 'hot' : ''}>
              {missing?.has(a.id) ? 'Missing' : size(a.size)}
            </span>
          </div>
        ))}
      </details>
      <details>
        <summary>
          Routing · {amount(patch.tracks.length, 'channel')} · Play through {entry.name}
        </summary>
        {!edges.length && <small>Direct to the receiving master.</small>}
        {edges.map((edge, i) => (
          <div className="patch-row" key={i}>
            <span>{names.get(edge.from)}</span>
            <small>
              {edge.kind} · {names.get(edge.to)}
            </small>
          </div>
        ))}
        <small>
          Each dependency becomes a separate new channel. Sidechain and modulation sources carry no
          recordings. Supply any external feeds after loading.
        </small>
      </details>
    </div>
  )
}

type View = 'build' | 'library' | 'review'
type Task = { text: string; progress: number }

export function PatchPanel({ u }: Props) {
  const tracks = u.song.tracks.filter((t) => t.kind === 'instrument' && t.instrument && !t.frozen)
  const [selected, setSelected] = useState(() => tracks.find((t) => t.id === u.trackId)?.id ?? tracks[0]?.id)
  const track = tracks.find((t) => t.id === selected) ?? tracks[0]
  const [view, setView] = useState<View>(track ? 'build' : 'library')
  const [staged, setStaged] = useState<PatchFile>()
  const [bundled, setBundled] = useState(true)
  const [rows, setRows] = useState<Summary[]>()
  const [remove, setRemove] = useState('')
  const [task, setTask] = useState<Task>()
  const current = useRef<AbortController | undefined>(undefined)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const picker = useRef<HTMLInputElement>(null)
  const relink = useRef<HTMLInputElement>(null)
  const busy = !!task || !!u.job || u.stretches.busy || u.timingLocked || u.scrub.active || !!u.audition
  const locked = busy || u.files.readOnly || !!track?.locked
  const source = useMemo(() => {
    if (!track) return
    try {
      const patch = describePatch(u.song, u.project.assets, track.id, settings(track).name, bundled)
      validatePatch(patch)
      return { patch }
    } catch (e) {
      return { error: message(e) }
    }
  }, [track, u.song, u.project.assets, bundled])
  const readiness = useMemo(() => {
    if (!staged) return
    try {
      return { value: dependencies(staged, u.project.assets, u.blobs) }
    } catch (e) {
      return { error: message(e) }
    }
  }, [staged, u.project.assets, u.blobs])
  const ready = readiness?.value
  const missing = new Set(ready?.missing.map((a) => a.id))

  function reset() {
    setError('')
    setNotice('')
    setRemove('')
  }
  async function run(text: string, work: (job: Job) => Promise<void>) {
    if (current.current || busy) return
    const controller = new AbortController()
    current.current = controller
    reset()
    setTask({ text, progress: 0 })
    try {
      let last = 0
      await work({
        signal: controller.signal,
        progress: (n) => {
          if (current.current !== controller) return
          if (n === 1 || performance.now() - last >= 40) {
            last = performance.now()
            setTask({ text, progress: n })
          }
        },
      })
    } catch (e) {
      if (controller.signal.aborted) setNotice('Canceled. No tracks were added.')
      else setError(message(e))
    } finally {
      if (current.current === controller) {
        current.current = undefined
        setTask(undefined)
      }
    }
  }
  function review(get: () => Promise<Blob>) {
    setStaged(undefined)
    setView('review')
    void run('Checking patch', async (job) => {
      const result = await readPatch(await get(), job)
      job.signal?.throwIfAborted()
      setStaged(result)
      setView('review')
    })
  }
  function refresh() {
    void run('Reading local patches', async (job) => {
      const list = await localPatches()
      job.signal?.throwIfAborted()
      setRows(list)
      setView('library')
    })
  }
  useEffect(
    () => () => {
      current.current?.abort()
      current.current = undefined
    },
    [],
  )
  useEffect(() => {
    if (busy || current.current) return
    const file = takePatch(u)
    if (file) review(async () => file)
    else if (view === 'library' && rows === undefined && !error) refresh()
  })
  function save(local: boolean) {
    if (!source?.patch) return
    const patch = source.patch
    void run(local ? 'Saving local patch' : 'Preparing download', async (job) => {
      const file = await savePatch(
        patch,
        new Map(u.blobs),
        local ? { ...job, progress: (f) => job.progress?.(f * 0.5) } : job,
      )
      job.signal?.throwIfAborted()
      const name = title(patch.tracks[0])
      if (local) {
        await saveLocal(name, file, patch.bundled, { ...job, progress: (f) => job.progress?.(0.5 + f * 0.5) })
        setRows(await localPatches())
        setView('library')
        setNotice('Saved ' + name + ' in this browser.')
      } else {
        download(file, filename(name))
        setNotice('Patch download requested. Check the file before removing any local copy.')
      }
    })
  }
  function install() {
    if (!staged || !ready || missing.size || !u.writable()) return
    const before = u.project,
      base = u.song
    void run('Preparing instruments', async (job) => {
      const result = await stagePatch(
        staged,
        { song: base, assets: before.assets, blobs: u.blobs, sources: u.sources, start: u.cursor() },
        decodeAsset,
        job,
      )
      job.signal?.throwIfAborted()
      if (before !== u.project || base !== u.song || u.panel !== 'patch' || !u.writable())
        throw Error('The receiving session changed. Review the patch again.')
      u.edit(
        'Load playable patch',
        (s) => {
          s.tracks.push(...result.tracks)
        },
        result.files,
      )
      if (before === u.project) throw Error(u.toast?.text || 'The patch could not be loaded.')
      u.dock = 'piano'
      u.open()
      u.select(result.entry.id, result.clip.id)
      u.seekVisible(result.clip.start)
      u.alert('Loaded ' + title(result.root) + '. Play through ' + result.entry.name + '.')
    })
  }
  const footer = (
    <div className="patch-row">
      {task ? (
        <>
          <span role="status">{task.text}</span>
          <progress aria-label="Patch progress" max={1} value={task.progress} />
          <Btn title="Cancel patch operation" onClick={() => current.current?.abort()}>
            Cancel
          </Btn>
        </>
      ) : (
        <>
          <Btn title="Open patch file" disabled={busy} onClick={() => picker.current?.click()}>
            <FolderOpen />
            Open patch file
          </Btn>
          {view === 'build' && track && (
            <>
              <Btn title="Download patch" disabled={busy || !source?.patch} onClick={() => save(false)}>
                <Download />
                Download patch
              </Btn>
              <Btn
                title="Save patch in browser"
                className="primary"
                disabled={busy || !source?.patch}
                onClick={() => save(true)}
              >
                <Save />
                Save patch in browser
              </Btn>
            </>
          )}
          {view === 'review' && staged && (
            <>
              {!!missing.size && (
                <Btn title="Locate patch samples" disabled={busy} onClick={() => relink.current?.click()}>
                  Locate patch samples
                </Btn>
              )}
              <Btn
                title="Load patch"
                className="primary"
                disabled={busy || u.files.readOnly || !ready || !!missing.size}
                onClick={install}
              >
                Load patch
              </Btn>
            </>
          )}
        </>
      )}
    </div>
  )
  const warning =
    error || (view === 'build' ? source?.error : view === 'review' ? readiness?.error : undefined)
  return (
    <Dialog u={u} title="Playable instrument patch" wide footer={footer}>
      <div className="patch-panel">
        <input
          hidden
          type="file"
          accept=".mxpatch"
          aria-label="Choose patch file"
          ref={picker}
          onChange={(e) => {
            const file = e.target.files?.[0]
            e.target.value = ''
            if (file) review(async () => file)
          }}
        />
        <input
          hidden
          type="file"
          multiple
          aria-label="Locate original patch samples"
          ref={relink}
          onChange={(e) => {
            const candidates = Array.from(e.target.files ?? [])
            e.target.value = ''
            if (!staged || !candidates.length) return
            void run('Matching original files', async (job) => {
              const next = await locatePatch(staged, candidates, job)
              const count = next.blobs.size - staged.blobs.size
              setStaged(next)
              setNotice(
                count
                  ? 'Matched ' + amount(count, 'original file') + '.'
                  : 'No matching original bytes found.',
              )
            })
          }}
        />
        <div className="patch-row">
          <Btn
            title="Build patch"
            active={view === 'build'}
            disabled={busy}
            onClick={() => {
              reset()
              setView('build')
            }}
          >
            Build patch
          </Btn>
          <Btn title="Local patches" active={view === 'library'} disabled={busy} onClick={refresh}>
            Local patches
          </Btn>
          {staged && (
            <Btn
              title="Review patch"
              active={view === 'review'}
              disabled={busy}
              onClick={() => {
                reset()
                setView('review')
              }}
            >
              Review patch
            </Btn>
          )}
        </div>
        {warning ? <p role="alert">{warning}</p> : notice ? <p role="status">{notice}</p> : null}
        {view === 'build' &&
          (track ? (
            <>
              <Field label="Source instrument">
                <select
                  aria-label="Source instrument"
                  disabled={busy}
                  value={track.id}
                  onChange={(e) => {
                    reset()
                    setSelected(e.target.value)
                  }}
                >
                  {tracks.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </Field>
              <Controls key={track.id} t={track} u={u} disabled={locked} />
              {source?.patch && <Details patch={source.patch} />}
              <label>
                <input
                  type="checkbox"
                  checked={bundled}
                  disabled={busy}
                  onChange={(e) => setBundled(e.target.checked)}
                />
                Include original audio files
              </label>
              <small>
                {bundled
                  ? 'Includes whole samples and impulse responses. Only share sounds you have permission to distribute.'
                  : 'References only. Another project must supply matching files before this patch can play.'}{' '}
                Both forms include file names and media tags. Timeline clips and written automation points are
                excluded.
              </small>
            </>
          ) : (
            <div className="patch-empty">
              <p>Add an instrument or choose a saved patch.</p>
              <Btn
                title="Add instrument track"
                disabled={locked}
                onClick={() => {
                  u.open()
                  u.addTrack('instrument')
                }}
              >
                Add instrument track
              </Btn>
            </div>
          ))}
        {view === 'library' && (
          <>
            <div className="patch-row">
              <h3>Patches in this browser</h3>
              <Btn title="Refresh local patches" disabled={busy} onClick={refresh}>
                <RefreshCw />
              </Btn>
            </div>
            <small>
              Saved separately from projects at {window.location.origin}. Other browsers and addresses have
              separate libraries. Clearing site data or storage eviction can erase these files. Download a
              copy to keep or transfer them.
            </small>
            {rows && !rows.length && (
              <p className="patch-empty">No saved patches here yet. Build a patch or open a .mxpatch file.</p>
            )}
            {rows?.map((row) => (
              <div className="patch-row patch-item" key={row.id}>
                <div className="patch-name">
                  <strong>{row.name}</strong>
                  <small>
                    {when(row.time)} · {size(row.size)} ·{' '}
                    {row.pending ? 'Incomplete save' : row.bundled ? 'Bundled' : 'Linked files'}
                  </small>
                </div>
                {remove === row.id ? (
                  <>
                    <span>Remove local copy?</span>
                    <Btn title="Keep local patch" onClick={() => setRemove('')}>
                      Keep
                    </Btn>
                    <Btn
                      title="Confirm patch removal"
                      disabled={busy}
                      className="danger"
                      onClick={() => {
                        void run('Removing patch', async () => {
                          await removeLocal(row.id)
                          setRows(await localPatches())
                          setNotice('Local patch removed. Loaded projects are unchanged.')
                        })
                      }}
                    >
                      Confirm
                    </Btn>
                  </>
                ) : (
                  <>
                    <Btn
                      title={'Review ' + row.name}
                      disabled={busy || row.pending}
                      onClick={() => review(() => loadLocal(row.id))}
                    >
                      Review
                    </Btn>
                    <Btn
                      title={'Download ' + row.name}
                      disabled={busy || row.pending}
                      onClick={() => {
                        void run('Checking patch', async (job) => {
                          const file = await loadLocal(row.id)
                          await readPatch(file, job)
                          job.signal?.throwIfAborted()
                          download(file, filename(row.name))
                        })
                      }}
                    >
                      <Download />
                    </Btn>
                    <Btn title={'Remove ' + row.name} disabled={busy} onClick={() => setRemove(row.id)}>
                      <Trash2 />
                    </Btn>
                  </>
                )}
              </div>
            ))}
          </>
        )}
        {view === 'review' && staged && (
          <>
            <h3>{title(staged.patch.tracks[0])}</h3>
            <Details patch={staged.patch} missing={missing} />
            {ready && (
              <p>
                {missing.size
                  ? amount(missing.size, 'missing sample') + '. Locate the original files to continue.'
                  : 'Ready to load. ' +
                    amount(ready.reused.length, 'existing file') +
                    ' to reuse · ' +
                    amount(ready.required.length, 'new file') +
                    ' to verify and decode.'}
              </p>
            )}
            <small>
              This adds {amount(staged.patch.tracks.length, 'new channel')} and an empty instrument part at
              the playhead. Your current mix and tempo stay in place. Undo removes the patch in one step.
            </small>
          </>
        )}
      </div>
    </Dialog>
  )
}
