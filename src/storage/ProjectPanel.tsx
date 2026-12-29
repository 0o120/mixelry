import { cleanupDecodedCache } from '../media/cache'
import { useEffect, useRef, useState } from 'react'
import {
  Archive,
  AudioLines,
  Check,
  CircleAlert,
  CloudOff,
  Copy,
  Download,
  FileAudio2,
  FileSearch,
  FolderOpen,
  HardDrive,
  History,
  LockKeyhole,
  Piano,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Trash2,
  Upload,
} from 'lucide-react'
import { Btn, Dialog, TextBox, type Props } from '../ui/common'
import { clock, newTrack } from '../domain'
import { message } from '../studio'
import { decodeAsset, download, part, pickers, type ProjectView } from '../session'
import * as store from './index'
import { projectMidiClip } from './midiFormat'
import { enableOffline, offlineReady, offlineSeparationReady, removeOffline } from './offline'
import './projects.css'

function bytes(value: number) {
  if (!value) return '0 B'
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB']
  const i = Math.min(units.length - 1, Math.floor(Math.log(value) / Math.log(1024)))
  return (value / 1024 ** i).toLocaleString(undefined, { maximumFractionDigits: 1 }) + ' ' + units[i]
}

const when = (time: number) =>
  new Date(time).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const countText = (count: number, name: string) =>
  count.toLocaleString() + ' ' + name + (count === 1 ? '' : 's')

type Action = (label: string, task: () => Promise<string | void>) => void
type PageProps = Props & { run: Action; busy: boolean }
const sections = [
  ['recent', 'Recent projects', History],
  ['recovery', 'Recovery', RotateCcw],
  ['backup', 'Backups', Archive],
  ['storage', 'Storage', HardDrive],
  ['trash', 'Trash', Trash2],
] as const

export function ProjectPanel({ u }: Props) {
  const files = u.files
  const [pending, setPending] = useState('')
  const [error, setError] = useState('')
  const busy = !!pending || u.capture.busy || !!u.job
  const view = files.projectView
  const originals = Object.values(u.project.assets)
  const size = originals.reduce((sum, asset) => sum + asset.size, 0)

  useEffect(() => {
    void files.refresh()
  }, [files])

  function select(view: ProjectView) {
    setError('')
    files.show(view)
  }
  const run: Action = async (label, task) => {
    if (busy) return
    setPending(label)
    setError('')
    files.notice = ''
    try {
      const result = await task()
      if (result) files.notice = result
      await files.refresh()
    } catch (e) {
      if ((e as Error).name !== 'AbortError') setError(message(e))
    } finally {
      setPending('')
    }
  }
  const props = { u, run, busy }
  const warning = error || files.lastError || files.storageError
  const needsMedia = !pending && view === 'recovery' && !!files.lost
  return (
    <Dialog title="Projects" u={u} wide>
      <div className="project-browser">
        <div className="project-current">
          <div className="project-emblem">{files.readOnly ? <LockKeyhole /> : <AudioLines />}</div>
          <div className="project-current-name">
            {files.readOnly || busy ? (
              <strong>{u.song.name}</strong>
            ) : (
              <TextBox
                label="Rename current project"
                value={u.song.name}
                onSet={(name) =>
                  u.edit('Rename project', (s) => {
                    s.name = name.trim() || s.name
                  })
                }
              />
            )}
            <small>
              {countText(u.project.revisions.length, 'revision')} · {countText(originals.length, 'file')} ·{' '}
              {bytes(size)}
            </small>
          </div>
          <div className={'project-state' + (files.readOnly || files.dirty ? ' attention' : '')}>
            {files.readOnly ? <LockKeyhole /> : files.dirty ? <CircleAlert /> : <HardDrive />}
            {files.status}
          </div>
          {files.readOnly ? (
            files.missing.length > 0 ? (
              <Btn title="Find missing files" onClick={() => select('recovery')}>
                Locate
              </Btn>
            ) : (
              <Btn title="Reopen to edit" disabled={busy} onClick={() => void files.open(u.project.id)}>
                Reopen to edit
              </Btn>
            )
          ) : (
            <Btn
              title="Save in this browser"
              disabled={busy}
              onClick={() =>
                run('Saving', async () => {
                  if (await files.flush()) return 'Saved in this browser.'
                })
              }
            >
              <Save />
              Save now
            </Btn>
          )}
        </div>
        <div className="project-actions">
          <Btn title="New project" className="primary" onClick={() => u.open('new')} disabled={busy}>
            <Plus />
            New project
          </Btn>
          <Btn title="Open file" disabled={busy} onClick={() => files.choose(true)}>
            <FolderOpen />
            Open file
          </Btn>
          <Btn title="Import tracks" disabled={busy || files.readOnly} onClick={() => u.open('transfer')}>
            <AudioLines />
            Import tracks
          </Btn>
          <Btn title="DAWproject exchange" disabled={busy} onClick={() => u.open('dawproject')}>
            <Archive />
            DAWproject exchange
          </Btn>
          <Btn title="Import AAF audio" disabled={busy} onClick={() => u.open('aaf')}>
            <AudioLines /> Import AAF audio
          </Btn>
          <Btn title="Album mastering" disabled={busy} onClick={() => u.open('release')}>
            <AudioLines /> Album mastering
          </Btn>
          <Btn
            title="Save as copy"
            disabled={busy || !!files.missing.length}
            onClick={() => run('Saving a copy', () => files.copy())}
          >
            <Copy />
            Save as copy
          </Btn>
          <Btn
            title="Portable backup"
            disabled={busy}
            onClick={() => (files.missing.length ? select('recovery') : u.open('portable'))}
          >
            <Download />
            Portable backup
          </Btn>
        </div>
        {files.readOnly && <p className="project-readonly">{files.readOnlyReason}</p>}
        {u.capture.busy && (
          <p className="project-readonly">Finish recording before changing projects or storage.</p>
        )}
        {warning && (
          <p role="alert" className="project-feedback warning">
            <CircleAlert />
            {warning}
          </p>
        )}
        {files.lastError && files.awaitingReceipt && (
          <Btn title="Confirm portable download received" onClick={() => files.confirmDownload()}>
            I received the full portable download
          </Btn>
        )}
        {files.lastError && files.requiresSave && (
          <div className="project-actions">
            <Btn title="Keep temporary tab copy" disabled={busy} onClick={() => void files.holdInTab()}>
              Keep a tab copy
            </Btn>
            <small>64 MiB total. Lost when this tab closes or reloads.</small>
          </div>
        )}
        <nav className="project-sections" aria-label="Project sections">
          {sections.map(([key, label, Icon]) => {
            const count = key === 'recovery' ? files.recoveries : key === 'trash' ? files.trash.length : 0
            return (
              <Btn
                key={key}
                title={label}
                active={view === key}
                disabled={!!pending}
                onClick={() => select(key)}
              >
                <Icon />
                {key === 'recent' ? (
                  <span>
                    Recent<span className="project-long"> projects</span>
                  </span>
                ) : (
                  label
                )}
                {count > 0 && <span className="project-count">{count}</span>}
              </Btn>
            )
          })}
        </nav>
        {(pending || files.notice) && (
          <div role="status" className={'project-feedback' + (needsMedia ? ' warning' : '')}>
            {pending ? <RefreshCw className="spin" /> : needsMedia ? <CircleAlert /> : <Check />}
            {pending ? pending + '…' : files.notice}
          </div>
        )}
        <section
          className="project-page"
          aria-label={sections.find((section) => section[0] === view)?.[1]}
          aria-busy={!!pending}
        >
          {view === 'recent' && <ProjectList {...props} />}
          {view === 'recovery' && <Recovery {...props} />}
          {view === 'backup' && <Backup {...props} />}
          {view === 'storage' && <Storage {...props} />}
          {view === 'trash' && <ProjectList {...props} trash />}
        </section>
      </div>
    </Dialog>
  )
}

function ProjectList({ u, run, busy, trash = false }: PageProps & { trash?: boolean }) {
  const [query, setQuery] = useState('')
  const [byName, setByName] = useState(false)
  const files = u.files
  const all = trash ? files.trash : files.recent
  const rows = all.filter((p) => p.name.toLocaleLowerCase().includes(query.toLocaleLowerCase().trim()))
  if (byName) rows.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))

  function move(item: store.Summary) {
    run(trash ? 'Restoring project' : 'Moving project to trash', async () => {
      if (trash) await store.restoreProject(item.id)
      else await store.trashProject(item.id)
      return (
        item.name +
        (trash ? ' was restored to Recent projects.' : ' moved to Trash. Restore it there at any time.')
      )
    })
  }

  if (!all.length)
    return (
      <div className="project-empty">
        {trash ? <Trash2 /> : <FolderOpen />}
        <strong>{trash ? 'Trash is empty' : 'No saved projects yet'}</strong>
        <p>
          {trash
            ? 'Projects you move here retain their history and media.'
            : 'Save this session or open a portable project. Recent projects stay in this browser.'}
        </p>
      </div>
    )

  return (
    <>
      {trash && (
        <p>Trashed projects remain recoverable. Restore any you want to include in a library backup.</p>
      )}
      <div className="project-search">
        <label>
          <Search />
          <input
            type="search"
            aria-label="Search projects"
            placeholder="Find a project"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <select
          aria-label="Sort projects"
          value={byName ? 'name' : 'recent'}
          onChange={(e) => setByName(e.target.value === 'name')}
        >
          <option value="recent">Newest first</option>
          <option value="name">Name A–Z</option>
        </select>
        <Btn
          title="Refresh projects"
          disabled={busy}
          onClick={() => run('Refreshing', () => files.refresh())}
        >
          <RefreshCw />
        </Btn>
      </div>
      <div className="project-rows">
        {rows.map((item) => {
          const current = u.project.id === item.id
          return (
            <div
              className={'project-row' + (current ? ' is-open' : '')}
              key={item.id}
              role="group"
              aria-label={item.name}
            >
              <div className="project-row-name">
                <FolderOpen />
                <div>
                  <strong title={item.name}>{item.name}</strong>
                  <small>
                    {current && <span className="project-open-label">Open · </span>}
                    {when(item.time)}
                  </small>
                </div>
              </div>
              <div className="project-row-actions">
                {trash ? (
                  <Btn title={'Restore ' + item.name} disabled={busy} onClick={() => move(item)}>
                    <RotateCcw />
                    Restore
                  </Btn>
                ) : (
                  <>
                    {item.hasPrevious && (
                      <Btn
                        title="Recover previous save"
                        disabled={busy}
                        onClick={() => void files.open(item.id, true)}
                      >
                        Previous save
                      </Btn>
                    )}
                    {current ? (
                      <Btn title="Return to studio" disabled={busy} onClick={() => u.open()}>
                        Return to studio
                      </Btn>
                    ) : (
                      <>
                        <Btn
                          title={'Open ' + item.name}
                          disabled={busy}
                          onClick={() => void files.open(item.id)}
                        >
                          Open
                        </Btn>
                        <Btn
                          title={'Move ' + item.name + ' to trash'}
                          disabled={busy}
                          onClick={() => move(item)}
                        >
                          <Trash2 />
                        </Btn>
                      </>
                    )}
                  </>
                )}
              </div>
            </div>
          )
        })}
        {!rows.length && <p className="project-empty">No projects match this search.</p>}
      </div>
      {!trash && (
        <p>Previous saves open as separate copies. Use Versions to compare edits within this project.</p>
      )}
    </>
  )
}

function Backup({ u, busy }: PageProps) {
  const file = useRef<HTMLInputElement>(null)
  const files = u.files
  return (
    <>
      <div className="project-setting">
        <div>
          <h2>Project library</h2>
          <p>
            Collect {countText(files.recent.length, 'saved project')} with complete history and shared media
            in one .mixelry-backup file. Recover interrupted work and restore any projects you need from Trash
            first.
          </p>
        </div>
        <div className="project-row-actions">
          {!!files.recent.length && (
            <Btn
              title="Back up all projects"
              className="primary"
              disabled={busy}
              onClick={() => void files.backup()}
            >
              <Download />
              Back up all projects
            </Btn>
          )}
          {!!files.recent.length && pickers.showSaveFilePicker && (
            <Btn title="Save library as" disabled={busy} onClick={() => void files.backup(true)}>
              Save as…
            </Btn>
          )}
        </div>
      </div>
      <div className="project-setting">
        <div>
          <h2>Restore a library</h2>
          <p>Verify the backup and add each project as a new copy. Your current session stays open.</p>
        </div>
        <input
          type="file"
          hidden
          accept=".mixelry-backup"
          aria-label="Choose library backup"
          ref={file}
          onChange={(e) => {
            const first = e.currentTarget.files?.[0]
            e.currentTarget.value = ''
            if (first) void files.import([first])
          }}
        />
        <Btn title="Restore library backup" disabled={busy} onClick={() => file.current?.click()}>
          <Upload />
          Restore library
        </Btn>
      </div>
      <div className="project-setting">
        <div>
          <h2>Moving to a new address</h2>
          <p>
            Site data belongs to this browser and origin. Before changing domains, download a backup, restore
            it at the new address and check playback.
          </p>
        </div>
      </div>
    </>
  )
}

function MidiRecovery({ u, busy, run }: PageProps) {
  const [confirm, setConfirm] = useState('')
  const { files } = u
  if (!files.midiTakes.length) return null
  const blocked = busy || u.midi.recording || u.live.recording
  function recover(take: store.MidiTakeInfo) {
    if (blocked || take.active || !u.writable()) return
    const before = u.project
    u.open()
    void u.work('Recover MIDI take', async (job) => {
      const recovered = await store.recoverMidiTake(take)
      job.signal?.throwIfAborted()
      if (before !== u.project || !u.writable())
        throw Error('Project changed. The MIDI take remains in Recovery.')
      const clip = projectMidiClip(recovered.clip, recovered.clock, u.song.tempo)
      clip.name = take.target ? 'Recovered live MIDI' : 'Recovered MIDI take'
      const track = newTrack('instrument', clip.name, u.song.tracks.length)
      track.clips.push(clip)
      if (u.transport.playing) u.stop()
      u.edit('Recover MIDI take', (song) => {
        song.tracks.push(track)
      })
      if (u.project.head === before.head || !u.song.tracks.some((t) => t.id === track.id))
        throw Error('Could not add the instrument track. The MIDI take remains in Recovery.')
      const placed = u.project
      u.dock = 'piano'
      u.select(track.id, clip.id)
      u.seekVisible(clip.start)
      if (!(await files.flush()) || u.project !== placed || files.dirty) {
        u.warn('MIDI added. The recovery copy was kept. Download a portable project before closing.')
        return
      }
      try {
        await store.discardMidiTake(take)
        u.alert('Recovered MIDI on a new instrument track.')
      } catch {
        u.warn('MIDI saved. A separate recovery copy may remain in Projects.')
      } finally {
        await files.refresh()
      }
    })
  }
  return (
    <>
      <h3>Interrupted MIDI takes</h3>
      <p>
        Recover to a new instrument track in “{u.song.name}” at the recorded time. Held notes end at the last
        checkpoint. Download keeps the original tempo map and leaves the take here.
      </p>
      {files.midiTakes.some((t) => t.active) && (
        <p>
          After closing another recording tab, allow up to 45 seconds for its lock to expire, then refresh
          Projects.
        </p>
      )}
      {files.midiTakes.map((take) => {
        if (take.damaged)
          return (
            <div className="project-row" key={take.id}>
              <div className="project-row-name">
                <CircleAlert />
                <div>
                  <strong>Unreadable MIDI checkpoint</strong>
                  <small>The header failed verification. Recovery data was left in place.</small>
                </div>
              </div>
            </div>
          )
        const source =
          take.projectId === u.project.id
            ? u.song.name
            : files.recent.find((p) => p.id === take.projectId)?.name
        const disabled = blocked || take.active
        return (
          <div className="project-row" key={take.id}>
            <div className="project-row-name">
              <Piano />
              <div>
                <strong>
                  {source || 'MIDI take'} ·{' '}
                  {take.target ? (take.target.overdub ? 'Live overdub' : 'Live cell') : 'Timeline'}
                </strong>
                <small>
                  {when(take.time)} · {clock(take.start)} → {clock(take.frame)} ·{' '}
                  {countText(take.events, 'event')}
                  {take.pass ? ' · Pass ' + (take.pass + 1) : ''}
                </small>
              </div>
            </div>
            <div className="project-row-actions">
              {take.active ? (
                <span>Recording in progress</span>
              ) : confirm === take.stamp ? (
                <>
                  <span>Delete this take?</span>
                  <Btn title="Keep MIDI take" onClick={() => setConfirm('')}>
                    Keep
                  </Btn>
                  <Btn
                    title="Confirm MIDI discard"
                    className="danger"
                    disabled={disabled}
                    onClick={() =>
                      run('Discarding MIDI take', async () => {
                        await store.discardMidiTake(take)
                        setConfirm('')
                        return 'MIDI recovery copy discarded.'
                      })
                    }
                  >
                    Delete
                  </Btn>
                </>
              ) : (
                <>
                  <Btn
                    title="Recover MIDI take"
                    disabled={disabled || files.readOnly}
                    onClick={() => recover(take)}
                  >
                    Recover to track
                  </Btn>
                  <Btn
                    title="Download MIDI take"
                    disabled={disabled}
                    onClick={() =>
                      run('Preparing MIDI file', async () => {
                        download(await store.downloadMidiTake(take), 'Recovered MIDI take.mid')
                        return 'MIDI download requested. Check the file before discarding the take.'
                      })
                    }
                  >
                    <Download />
                  </Btn>
                  <Btn title="Discard MIDI take" disabled={disabled} onClick={() => setConfirm(take.stamp)}>
                    <Trash2 />
                  </Btn>
                </>
              )}
            </div>
          </div>
        )
      })}
    </>
  )
}

function Recovery({ u, busy, run }: PageProps) {
  const picker = useRef<HTMLInputElement>(null)
  const files = u.files
  const [discard, setDiscard] = useState('')
  const [removeTab, setRemoveTab] = useState('')
  const lost = files.lost
  const prior = files.recent.filter((p) => p.hasPrevious)
  const search = () => {
    if (!lost || busy) return
    u.open()
    void u.work('Search this browser for original media', async (job) => {
      let linked = 0
      try {
        const found = await store.searchRetained(lost.id, lost.assets, part(job, 0, 4))
        const valid: typeof found.matches = []
        let decodeIssue = ''
        const targets = new Map(lost.assets.map((asset) => [asset.id, asset]))
        for (const [index, item] of found.matches.entries()) {
          job.signal?.throwIfAborted()
          try {
            await decodeAsset(
              targets.get(item.id)!,
              item.blob,
              part(part(job, 1, 4), index, found.matches.length),
            )
            valid.push(item)
          } catch (error) {
            job.signal?.throwIfAborted()
            decodeIssue ||= message(error)
          }
        }
        if (files.lost !== lost) throw new Error('The requested project changed. Search again.')
        if (!valid.length) {
          if (decodeIssue) {
            files.show(
              'recovery',
              'A local copy matched by checksum. ' + decodeIssue + ' Existing links are unchanged.',
            )
            return
          }
          const issue = found.unreadable ? ' Some local entries could not be checked.' : ''
          files.show(
            'recovery',
            'No verified original found in this browser.' + issue + ' Choose or drop the original files.',
          )
          return
        }
        const ids = await store.restoreRetained({ ...found, matches: valid }, part(job, 2, 4))
        linked = ids.length
        const restored = new Set(ids)
        const remaining = lost.assets.filter((asset) => !restored.has(asset.id))
        if (remaining.length) {
          lost.assets = remaining
          files.show(
            'recovery',
            'Relinked ' +
              countText(linked, 'original') +
              ' in this browser. ' +
              (decodeIssue ? decodeIssue + ' ' : '') +
              'Locate the remaining media to continue.',
          )
          return
        }
        await files.load(lost.id, false, part(job, 3, 4))
        if (files.lost?.id !== lost.id)
          u.alert('Relinked ' + countText(linked, 'original') + ' from this browser.')
      } catch (error) {
        const reason = (error as Error).name === 'AbortError' ? 'Search cancelled.' : message(error)
        files.show(
          'recovery',
          linked ? 'Verified originals were relinked. Reopen the project to finish. ' + reason : reason,
        )
      }
    })
  }
  return (
    <>
      {!!files.tabCopies.length && (
        <>
          <h3>Temporary tab copies</h3>
          <p>These copies disappear on reload or close. Download each project before leaving this tab.</p>
          {files.tabCopies.map((row) => (
            <div className="project-row" key={row.id}>
              <div className="project-row-name">
                <Archive />
                <div>
                  <strong>{row.name}</strong>
                  <small>
                    {when(row.time)} · {bytes(row.blob.size)}
                  </small>
                </div>
              </div>
              <div className="project-row-actions">
                {removeTab === row.id ? (
                  <>
                    <span>Remove this tab copy?</span>
                    <Btn title="Keep tab copy" onClick={() => setRemoveTab('')}>
                      Keep
                    </Btn>
                    <Btn
                      title="Confirm removal of tab copy"
                      disabled={busy}
                      onClick={() => files.removeTab(row.id)}
                    >
                      Remove
                    </Btn>
                  </>
                ) : (
                  <>
                    <Btn
                      title={'Open tab copy of ' + row.name}
                      disabled={busy}
                      onClick={() => void files.openTab(row)}
                    >
                      Open copy
                    </Btn>
                    <Btn
                      title={'Download tab copy of ' + row.name}
                      disabled={busy}
                      onClick={() => files.downloadTab(row)}
                    >
                      <Download />
                    </Btn>
                    <Btn
                      title={'Remove tab copy of ' + row.name}
                      disabled={busy}
                      onClick={() => setRemoveTab(row.id)}
                    >
                      <Trash2 />
                    </Btn>
                  </>
                )}
              </div>
            </div>
          ))}
        </>
      )}
      {lost && (
        <div
          className="project-relink"
          onDragOver={(event) => event.preventDefault()}
          onDrop={(event) => {
            event.preventDefault()
            event.stopPropagation()
            if (!busy) void files.locate([...event.dataTransfer.files])
          }}
        >
          <div className="project-row-name">
            <FileSearch />
            <div>
              <strong>Missing media · {lost.name}</strong>
              <p>
                Search only mixelry’s saved media in this browser, or choose or drop the original files. Exact
                copies are relinked automatically. The project opens when all files match.
              </p>
            </div>
          </div>
          {lost.assets.map((asset) => (
            <div className="project-row" key={asset.id}>
              <div className="project-row-name">
                <FileAudio2 />
                <strong>{asset.name}</strong>
              </div>
              <small title={asset.id}>
                {bytes(asset.size)} · {asset.id.slice(0, 10)}
              </small>
            </div>
          ))}
          <input
            type="file"
            multiple
            hidden
            ref={picker}
            aria-label="Choose original files"
            onChange={(e) => {
              const inputs = Array.from(e.currentTarget.files ?? [])
              e.currentTarget.value = ''
              void files.locate(inputs)
            }}
          />
          <div className="project-actions">
            <Btn title="Search this browser" disabled={busy} onClick={search}>
              <Search />
              Search this browser
            </Btn>
            <Btn
              title="Locate original files"
              className="primary"
              disabled={busy}
              onClick={() => picker.current?.click()}
            >
              <FileSearch />
              Locate files
            </Btn>
            {!(u.project.id === lost.id && files.missing.length) && (
              <Btn
                title="Open with missing clips"
                disabled={busy}
                onClick={() => void files.open(lost.id, false, true)}
              >
                Open read-only preview
              </Btn>
            )}
          </div>
        </div>
      )}
      <MidiRecovery u={u} busy={busy} run={run} />
      {!!files.takes.length && (
        <>
          <h3>Interrupted recordings</h3>
          <p>
            Only committed audio is available. Check the ending and any reported gaps before using a recovered
            take.
          </p>
          {files.takes.map((take) => {
            const current = take.projectId === u.project.id && !files.readOnly
            return (
              <div className="project-row" key={take.id}>
                <div className="project-row-name">
                  <AudioLines />
                  <div>
                    <strong>
                      {take.name} · {clock((take.frames * 48000) / take.rate)}
                    </strong>
                    <small>
                      {when(take.time)} · {countText(take.gaps, 'missing frame')}
                    </small>
                  </div>
                </div>
                <div className="project-row-actions">
                  {discard === take.id ? (
                    <>
                      <span>Delete dry recording?</span>
                      <Btn title="Keep recording" onClick={() => setDiscard('')}>
                        Keep
                      </Btn>
                      <Btn
                        title="Delete recording permanently"
                        className="danger"
                        disabled={busy}
                        onClick={() =>
                          run('Discarding', async () => {
                            await store.discardTake(take.id)
                            setDiscard('')
                            return 'Interrupted recording discarded.'
                          })
                        }
                      >
                        Delete
                      </Btn>
                    </>
                  ) : (
                    <>
                      <Btn
                        title={'Recover ' + take.name}
                        disabled={busy}
                        onClick={() => void files.recoverTake(take)}
                      >
                        {current ? 'Recover on timeline' : 'Recover as project'}
                      </Btn>
                      <Btn
                        title={'Download dry WAV of ' + take.name}
                        disabled={busy}
                        onClick={() => void files.downloadTake(take)}
                      >
                        <Download />
                      </Btn>
                      <Btn title={'Discard ' + take.name} disabled={busy} onClick={() => setDiscard(take.id)}>
                        <Trash2 />
                      </Btn>
                    </>
                  )}
                </div>
              </div>
            )
          })}
        </>
      )}
      {!!files.pending.length && (
        <>
          <h3>Interrupted saves</h3>
          {files.pending.map((entry) => (
            <div key={entry.id} className="project-row">
              <div className="project-row-name">
                <History />
                <div>
                  <strong>{entry.name}</strong>
                  <small>{when(entry.time)}</small>
                </div>
              </div>
              <Btn
                title={'Recover save of ' + entry.name}
                disabled={busy}
                onClick={() => void files.recoverSave(entry)}
              >
                Recover as copy
              </Btn>
            </div>
          ))}
        </>
      )}
      {!!prior.length && (
        <>
          <h3>Previous saves</h3>
          <p>Open a copy of the last successful save before the current one. The original stays unchanged.</p>
          {prior.map((row) => (
            <div key={row.id} className="project-row">
              <div className="project-row-name">
                <RotateCcw />
                <strong>{row.name}</strong>
              </div>
              <Btn
                title={'Recover previous save of ' + row.name}
                disabled={busy}
                onClick={() => void files.open(row.id, true)}
              >
                Recover as copy
              </Btn>
            </div>
          ))}
        </>
      )}
      {!files.recoveries && !files.midiTakes.length && !prior.length && (
        <div className="project-empty">
          <Check />
          <strong>No pending recovery</strong>
          <p>Interrupted recordings and earlier local saves will appear here.</p>
        </div>
      )}
    </>
  )
}

function Storage({ u, run, busy }: PageProps) {
  const [space, setSpace] = useState<Awaited<ReturnType<typeof store.spaceInfo>>>()
  const [ready, setReady] = useState<boolean>()
  const [separation, setSeparation] = useState(false)
  const [remove, setRemove] = useState(false)
  const [plan, setPlan] = useState<store.CleanupReport>()
  const [persistence, setPersistence] = useState('')
  const canCache = window.isSecureContext && !!navigator.serviceWorker && !!window.caches
  useEffect(() => {
    let live = true
    void store.spaceInfo().then((info) => {
      if (live) setSpace(info)
    })
    void Promise.all([offlineReady(), offlineSeparationReady()]).then(([ok, extra]) => {
      if (live) {
        u.files.offline = ok
        setReady(ok)
        setSeparation(extra)
      }
    })
    return () => {
      live = false
    }
  }, [u])
  const remaining = space?.quota ? Math.max(0, space.quota - space.usage) : 0
  const refresh = async () => {
    u.files.offline = await offlineReady()
    setReady(u.files.offline)
    setSeparation(await offlineSeparationReady())
    setSpace(await store.spaceInfo())
  }
  return (
    <>
      <div className="project-setting">
        <div>
          <h2>Browser storage</h2>
          {space?.quota ? (
            <>
              <meter
                aria-label="Estimated browser storage used"
                value={space.usage}
                min={0}
                max={space.quota}
              />
              <p>
                {bytes(space.usage)} used · {bytes(remaining)} free on this origin, estimated
              </p>
              {remaining < 128 * 1024 ** 2 && (
                <p className="hot">Low space. Back up projects and free storage before recording.</p>
              )}
            </>
          ) : (
            <p>Storage estimates are unavailable. Keep portable copies.</p>
          )}
          <p>
            {space?.persisted
              ? 'Persistent storage granted. Clearing site data still removes projects.'
              : 'The browser may reclaim site data. Clearing it removes saved projects.'}
          </p>
          {persistence && (
            <p className="project-readonly" role="status">
              {persistence}
            </p>
          )}
        </div>
        {!space?.persisted && typeof navigator.storage?.persist === 'function' && (
          <Btn
            title="Request persistent storage"
            disabled={busy}
            onClick={() =>
              run('Requesting persistence', async () => {
                const granted = await store.requestPersistence()
                setPersistence(granted ? '' : 'The browser declined persistence. Keep a portable backup.')
                await refresh()
              })
            }
          >
            Request persistence
          </Btn>
        )}
      </div>
      <div className="project-setting">
        <div>
          <h2>Offline studio</h2>
          <p>
            {!canCache
              ? 'This browser needs HTTPS and service worker support. Use portable projects here.'
              : ready === undefined
                ? 'Checking cached files…'
                : ready
                  ? 'Ready offline. Reopen to use cached files. Updates wait until open studio tabs close.'
                  : 'Download the studio, audio engine, fonts and codecs for use without a connection.'}
          </p>
          {ready && (
            <p>
              {separation
                ? 'Source separation runtime installed. For an offline start, choose local model files.'
                : 'The optional source separation runtime can be added in Separate source.'}
            </p>
          )}
          {remove && (
            <p className="project-readonly">
              Remove the cached app? Projects and recordings stay in this browser.
            </p>
          )}
        </div>
        {canCache && ready !== undefined && (
          <div className="project-row-actions">
            {ready ? (
              remove ? (
                <>
                  <Btn title="Keep offline" onClick={() => setRemove(false)}>
                    Keep offline
                  </Btn>
                  <Btn
                    title="Remove offline files"
                    disabled={busy}
                    onClick={() =>
                      run('Removing offline files', async () => {
                        await removeOffline()
                        await refresh()
                        setRemove(false)
                        return 'Offline files removed. Project data is unchanged.'
                      })
                    }
                  >
                    Remove files
                  </Btn>
                </>
              ) : (
                <Btn title="Remove offline studio" disabled={busy} onClick={() => setRemove(true)}>
                  <CloudOff />
                  Remove offline
                </Btn>
              )
            ) : (
              <Btn
                title="Enable offline studio"
                disabled={busy}
                onClick={() =>
                  run('Installing offline files', async () => {
                    await enableOffline()
                    await refresh()
                    return 'Offline files installed. Reopen the studio when ready.'
                  })
                }
              >
                <Download />
                Enable offline
              </Btn>
            )}
          </div>
        )}
      </div>
      <div className="project-setting">
        <div>
          <h2>Decoded audio cache</h2>
          <p>Clear idle previews and decoded pages. Open files and original media are preserved.</p>
        </div>
        <Btn
          title="Clear unused decoded audio"
          disabled={busy}
          onClick={() =>
            run('Clearing decoded audio', async () => {
              const result = await cleanupDecodedCache()
              await refresh()
              return 'Cleared ' + bytes(result.bytes) + '. Active or unrecognized files kept.'
            })
          }
        >
          Clear idle cache
        </Btn>
      </div>
      <div className="project-setting">
        <div>
          <h2>Storage cleanup</h2>
          <p>
            Remove unused files and interrupted staging data. Keep all projects, versions, recovery entries,
            recordings and trash.
          </p>
          {plan && (
            <p role="status">
              {plan.bytes || plan.files
                ? [
                    bytes(plan.bytes),
                    countText(plan.files, 'file'),
                    countText(plan.revisions, 'revision'),
                    countText(plan.generations, 'save record'),
                  ].join(' · ')
                : 'No unused data found.'}
            </p>
          )}
        </div>
        <div className="project-row-actions">
          {plan && (plan.bytes > 0 || plan.files > 0) ? (
            <>
              <Btn title="Cancel cleanup" onClick={() => setPlan(undefined)}>
                Cancel
              </Btn>
              <Btn
                title="Clean unused data"
                disabled={busy}
                onClick={() =>
                  run('Cleaning unused data', async () => {
                    const result = await store.cleanup()
                    setPlan(undefined)
                    await refresh()
                    return 'Removed ' + bytes(result.bytes) + ' of unused data.'
                  })
                }
              >
                Clean unused data
              </Btn>
            </>
          ) : (
            <Btn
              title="Review storage cleanup"
              disabled={busy}
              onClick={() =>
                run('Checking project references', async () => {
                  setPlan(await store.previewCleanup())
                })
              }
            >
              Review cleanup
            </Btn>
          )}
        </div>
      </div>
    </>
  )
}
