import { StagedAudio } from './pcm-budget'
import { copyWithMasters } from './release/links'
import type { Studio } from './studio'
import type { MidiTakeJournal } from './controller'
import { message, preference, remember } from './studio'
import { audioClip, cleanName, head, id, newProject, newTrack, songTemplate } from './domain'
import type { Asset, Blobs, Job, MediaFile, Project } from './model'
import { decode } from './media'
import { importSpecial } from './imports'
import { openDawproject } from './dawproject/request'
import { openPatch } from './patch/request'
import { openAaf } from './aaf/request'
import * as store from './storage'
import { savePointer, resumeHead, type Navigation } from './storage/navigation'

type Saved = { project: Project; blobs: Blobs }
export type ProjectView = 'recent' | 'recovery' | 'backup' | 'storage' | 'trash'
type LostFiles = { id: string; name: string; assets: Asset[] }
type TabCopy = { name: string; id: string; time: number; blob: Blob }
const TAB_BYTES = 64 * 1024 ** 2
type Pickers = Window & {
  showSaveFilePicker?: (options: {
    suggestedName: string
    types?: { description: string; accept: Record<string, string[]> }[]
  }) => Promise<FileSystemFileHandle>
  showOpenFilePicker?: (options: { multiple: boolean }) => Promise<FileSystemFileHandle[]>
}
export const pickers = window as Pickers

export function download(blob: Blob, name: string) {
  const a = document.createElement('a'),
    url = URL.createObjectURL(blob)
  a.href = url
  a.download = name
  a.rel = 'noopener'
  document.body.appendChild(a)
  a.click()
  a.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 60000)
}

export async function writeBlob(
  blob: Blob,
  name: string,
  handle?: FileSystemFileHandle,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted()
  if (!handle) {
    download(blob, name)
    return
  }
  const writable = await handle.createWritable()
  await blob.stream().pipeTo(writable, { signal })
}

export const part = (job: Job, index: number, total: number): Job => ({
  signal: job.signal,
  progress: (v) => job.progress?.((index + v) / total),
})

export async function decodeAsset(asset: Asset, blob: Blob, job: Job) {
  const f = await decode(blob, asset.name, job)
  if (
    f.asset.id !== asset.id ||
    f.asset.size !== asset.size ||
    f.asset.frames !== asset.frames ||
    f.asset.rate !== asset.rate ||
    f.asset.channels !== asset.channels
  ) {
    throw Error('Decoded source differs from the saved description for ' + asset.name + '.')
  }
  return { ...f, asset }
}

export class SessionFiles {
  constructor(private u: Studio) {}
  private timer = 0
  private writing?: Promise<boolean>
  private publishing?: Project
  private last?: Project
  private queued = false
  private keepWriter = false
  private protectedSnapshot?: Project
  private downloadedSnapshot?: Project
  private held?: { id: string; project: Project }
  private listGeneration = 0
  status = 'New project'
  dirty = false
  readOnly = false
  recent: store.Summary[] = []
  takes: store.TakeInfo[] = []
  midiTakes: store.MidiTakeInfo[] = []
  pending: store.Journal[] = []
  trash: store.Summary[] = []
  tabCopies: TabCopy[] = []
  missing: string[] = []
  lost?: LostFiles
  projectView: ProjectView = 'recent'
  notice = ''
  offline = false
  fileInput?: HTMLInputElement
  lastError = ''
  lastPortable = ''
  storageError = ''

  get recoveries() {
    return (
      this.pending.length +
      this.takes.length +
      this.midiTakes.filter((t) => !t.active).length +
      this.tabCopies.length +
      (this.lost?.assets.length ?? this.missing.length)
    )
  }
  get readOnlyReason() {
    return this.missing.length
      ? 'Media is missing. Open Projects and choose Recovery to locate the originals.'
      : 'Another tab is editing this project. Choose Save as copy from the project menu.'
  }
  get requiresSave() {
    return this.dirty && this.protectedSnapshot !== this.u.project && this.held?.project !== this.u.project
  }
  get awaitingReceipt() {
    return this.requiresSave && this.downloadedSnapshot === this.u.project
  }
  confirmDownload() {
    if (!this.awaitingReceipt) return
    this.protectedSnapshot = this.u.project
    this.status = 'Portable copy confirmed'
    this.notice = 'You confirmed this portable copy. You can switch projects without a browser save.'
    this.u.notify()
  }

  show(view: ProjectView, notice = '') {
    this.notice = notice
    this.projectView = view
    this.u.open('project')
  }

  async refresh() {
    const sequence = ++this.listGeneration
    try {
      const [recent, takes, pending, trash, midiTakes] = await Promise.all([
        store.recentProjects(),
        store.pendingTakes(),
        store.pendingSaves(),
        store.trashedProjects(),
        store.pendingMidiTakes(),
      ])
      if (sequence !== this.listGeneration) return
      this.recent = recent
      this.takes = takes
      this.midiTakes = midiTakes
      this.pending = pending
      this.trash = trash
      this.storageError = ''
      this.u.notify()
    } catch (error) {
      if (sequence !== this.listGeneration) return
      this.storageError =
        'Browser storage unavailable. Download a portable project before closing. ' + message(error)
      this.u.warn(this.storageError)
    }
  }

  // A tab-local pointer describes an in-flight edit only. It never carries
  // media or project names, and it is not evidence of a completed save.
  private rememberPending(project?: Project) {
    try {
      if (project)
        sessionStorage.setItem(
          'mixelry:pending',
          JSON.stringify(savePointer(project, this.last, this.publishing)),
        )
      else sessionStorage.removeItem('mixelry:pending')
    } catch {
      /* Private storage can be unavailable. The real journal stays authoritative. */
    }
  }
  private interrupted(): Navigation | undefined {
    try {
      const data = JSON.parse(sessionStorage.getItem('mixelry:pending') ?? 'null')
      if (typeof data?.id === 'string' && typeof data?.head === 'string')
        return { id: data.id as string, head: data.head as string, move: data.move }
    } catch {
      /* Ignore a malformed tab preference. */
    }
  }

  async start() {
    const u = this.u
    window.addEventListener('beforeunload', (e) => {
      if (
        this.requiresSave ||
        this.tabCopies.length ||
        u.stretches.busy ||
        u.editing ||
        u.writer.active ||
        u.capture.busy ||
        u.midi.recording ||
        u.live.recording ||
        u.live.capturing ||
        u.live.pendingPrint
      ) {
        e.preventDefault()
        e.returnValue = true
      }
    })
    window.addEventListener('pagehide', () => {
      if (!u.capture.busy) u.capture.disarmAll()
    })
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden' && this.dirty) void this.flush()
    })
    try {
      await this.refresh()
      const pending = this.interrupted()
      const previous = preference('open', '')
      const sameTab = pending && this.recent.some((p) => p.id === pending.id)
      if (sameTab) await this.load(pending.id, false, {}, false, pending)
      else if (this.recent.some((p) => p.id === previous)) await this.load(previous)
      if (pending) {
        if (!this.storageError && !this.dirty) this.rememberPending()
        if (pending.id !== u.project.id || pending.head !== u.project.head) {
          if (this.pending.some((item) => item.projectId === pending.id))
            this.show('recovery', 'The last save was interrupted. Review the staged copy before continuing.')
          else if (!this.lost && !this.storageError)
            u.warn(
              'The last tab closed before a browser save was confirmed. Review Projects and Recovery, or open a portable copy.',
            )
        }
      }
    } catch (error) {
      this.show('recovery', 'Could not reopen the last session. ' + message(error))
    } finally {
      u.booting = false
      u.notify()
    }
  }

  rememberOpen() {
    if (!this.readOnly) remember('open', this.u.project.id)
  }

  release() {
    clearTimeout(this.timer)
    if (!this.keepWriter) void store.releaseWriter(this.u.project.id)
    if (!this.u.booting) this.rememberPending()
    this.last = this.protectedSnapshot = this.downloadedSnapshot = undefined
    this.held = undefined
    this.dirty = this.readOnly = false
    this.missing = []
    this.status = 'New project'
    this.lastError = this.lastPortable = this.notice = ''
    this.projectView = 'recent'
  }

  changed() {
    if (this.readOnly) return
    this.rememberPending(this.u.project)
    this.dirty = true
    this.status = 'Unsaved changes'
    window.clearTimeout(this.timer)
    const navigating = this.last?.revisions === this.u.project.revisions
    this.timer = window.setTimeout(() => void this.flush(), navigating ? 16 : 220)
  }

  /** A File selected from disk can become unreadable after an external move.
   * Prefer the verified immutable original as soon as local publication ends. */
  private adoptOriginals(sealed: Blobs, sent: Blobs) {
    const u = this.u
    const files: MediaFile[] = []
    let streamChanged = false
    for (const [id, original] of sealed) {
      const file = u.library.get(id)
      if (!file || file.blob !== sent.get(id)) continue
      const blob =
        file.blob.type && file.blob.type !== original.type
          ? original.slice(0, original.size, file.blob.type)
          : original
      let pcm = file.pcm
      if (pcm.stream && pcm.stream.blob === file.blob) {
        pcm = { ...pcm, stream: { ...pcm.stream, blob } }
        streamChanged = true
      }
      files.push({ ...file, blob, pcm })
    }
    u.register(files)
    if (streamChanged && !u.playing && !u.capture.busy && !u.audition) {
      try {
        u.stretches.listen(u.song)
      } catch (error) {
        u.warn('Project saved. Reopen it to reconnect streamed audio. ' + message(error))
      }
    }
  }

  /** Keep the recoverable event log until a durable generation actually
   * includes this take. Opening another project, a quota error or an edit
   * rejection must not discard the original input. */
  async finishMidi(
    journal: MidiTakeJournal | undefined,
    frame: number,
    pass: number,
    published: string | 'empty' | undefined,
  ) {
    if (!journal) return
    const project = this.u.project.id
    try {
      const closed = journal.seal(frame, pass)
      const saved = published && published !== 'empty' ? this.flush() : Promise.resolve(false)
      const [, ok] = await Promise.all([closed, saved])
      if (
        published === 'empty' ||
        (ok && this.last?.id === project && this.last.revisions.some((r) => r.id === published))
      ) {
        await journal.discard()
      } else if (!published)
        this.u.warn('The MIDI take could not be placed. Open Projects and check Recovery.')
    } catch (error) {
      this.u.warn('Check MIDI take recovery. ' + message(error))
    } finally {
      if (!this.u.booting) await this.refresh()
    }
  }
  savePending() {
    if (this.dirty && !this.readOnly && !this.lastError && !this.writing) void this.flush()
  }
  async flush(): Promise<boolean> {
    window.clearTimeout(this.timer)
    if (this.readOnly) {
      this.show(this.missing.length ? 'recovery' : 'recent')
      return false
    }
    if (this.writing) {
      this.queued = true
      return this.writing.then((ok) => (ok && this.dirty ? this.flush() : ok))
    }
    if (!this.dirty && this.last === this.u.project) return true
    const p = this.u.project,
      blobs = new Map(this.u.blobs)
    this.status = 'Saving…'
    this.u.notify()
    this.publishing = p
    this.writing = (async () => {
      try {
        const sealed = await store.saveProjectWithFiles(p, blobs)
        if (this.u.project.id === p.id) {
          this.adoptOriginals(sealed, blobs)
          const hasPrevious = !!this.last || this.recent.some((r) => r.id === p.id)
          this.last = p
          this.dirty = p !== this.u.project
          if (!this.dirty) this.rememberPending()
          this.lastError = this.storageError = ''
          this.status = this.dirty ? 'Unsaved changes' : 'Saved in this browser'
          this.rememberOpen()
          this.recent = [
            { id: p.id, name: head(p).song.name, time: Date.now(), hasPrevious },
            ...this.recent.filter((a) => a.id !== p.id),
          ]
        }
        return true
      } catch (error) {
        this.dirty = true
        this.status = 'Unsaved changes'
        this.lastError = message(error)
        this.u.warn('Local save failed. ' + this.lastError + ' Download a portable copy before closing.')
        return false
      } finally {
        this.publishing = undefined
        this.writing = undefined
        if (this.queued) {
          this.queued = false
          if (this.dirty && !this.lastError) this.changed()
        }
        this.u.notify()
      }
    })()
    return this.writing
  }

  async safeToLeave() {
    const u = this.u
    if (u.live.pendingPrint)
      throw Error(
        'Open Performance and retry or discard the pending launch capture before changing projects.',
      )
    if (u.capture.busy || u.midi.recording || u.live.recording || u.live.capturing)
      throw Error('Finish recording first.')
    u.commitPreview()
    if (this.writing) await this.writing
    if (this.requiresSave && !(await this.flush())) {
      throw Error(
        'This session has unsaved changes. Retry the save or confirm a full portable download in Projects.',
      )
    }
  }

  async decodeProject({ project, blobs }: Saved, job: Job = {}, skip: string[] = []) {
    const batch = new StagedAudio(project, head(project).song)
    const missing = new Set(skip)
    for (const asset of Object.values(project.assets)) {
      if (missing.has(asset.id)) continue
      const blob = blobs.get(asset.id)
      if (!blob) throw Error('Missing original file “' + asset.name + '”.')
      batch.push(await decodeAsset(asset, blob, part(job, batch.files.length, blobs.size)))
    }
    return batch.finish()
  }

  /** Keep a damaged open request staged until relink succeeds or the user
   * explicitly chooses to audition the remaining tracks in read-only mode. */
  async load(key: string, previous = false, job: Job = {}, preview = false, intent?: Navigation) {
    const u = this.u
    if (!u.booting) await this.safeToLeave()
    const same = key === u.project.id
    const writer = !previous && (await store.acquireWriter(key, 'open'))
    let adopted = false
    try {
      const saved = previous
        ? { ...(await store.previousProject(key)), missing: [] }
        : await store.loadWithMissing(key)
      const { missing, project } = saved
      job.signal?.throwIfAborted()
      if (missing.length) {
        this.lost = {
          id: key,
          name: head(project).song.name,
          assets: missing.map((id) => project.assets[id]),
        }
        if (!preview) {
          this.show(
            'recovery',
            'The project is intact. Locate the missing originals or open a read-only preview.',
          )
          return
        }
      }
      const files = await this.decodeProject(saved, job, missing)
      job.signal?.throwIfAborted()
      const readOnly = !previous && (!writer || missing.length > 0)
      const restored =
        !previous && !readOnly && u.booting && !this.pending.some((item) => item.projectId === key)
          ? resumeHead(project, intent)
          : project
      this.keepWriter = same && writer && !readOnly
      try {
        u.replace(previous ? copyWithMasters(project, id()) : restored, files, readOnly)
      } finally {
        this.keepWriter = false
      }
      adopted = !readOnly
      if (previous) {
        this.changed()
        if (await this.flush()) u.alert('Previous save opened as a copy.')
      } else {
        this.missing = missing
        this.last = project
        if (missing.length) {
          this.status = 'Missing media · read-only'
          this.projectView = 'recovery'
          u.warn(this.readOnlyReason)
        } else {
          if (this.lost?.id === key) this.lost = undefined
          this.status = writer ? 'Saved in this browser' : 'Read-only · open elsewhere'
          if (restored !== project) {
            this.changed()
            if (await this.flush()) u.alert('Restored the last Undo or Redo from saved history.')
          }
        }
      }
      u.notify()
    } finally {
      if (writer && !adopted && (!same || u.files.readOnly)) await store.releaseWriter(key)
    }
  }

  open = (key: string, previous = false, preview = false) => {
    this.u.open()
    return this.u.work(previous ? 'Recover previous save' : 'Open project', (job) =>
      this.load(key, previous, job, preview),
    )
  }

  create = async (template: 'empty' | 'record' | 'beat' | 'mix' = 'empty', name = 'Untitled session') => {
    await this.safeToLeave()
    const s = songTemplate(name)
    if (template === 'record') s.tracks.push(newTrack('audio', 'Vocal'), newTrack('audio', 'Backing', 1))
    if (template === 'mix') s.tracks.push(newTrack('bus', 'Music'), newTrack('bus', 'Vocals', 1))
    this.u.replace(newProject(s), [])
    if (template === 'beat') this.u.addTrack('instrument', 'drums')
    this.changed()
    this.u.notify()
  }

  copy = async () => {
    const u = this.u
    if (u.capture.busy || u.midi.recording || u.live.recording || u.live.capturing || u.job)
      throw Error('Finish the current recording or file operation first.')
    if (this.missing.length) throw Error(this.readOnlyReason)
    u.commitPreview()
    if (this.writing) await this.writing
    const p = copyWithMasters(u.project, id())
    u.replace(p, [...u.library.values()])
    u.edit('Save as copy', (s) => {
      s.name += ' copy'
    })
    await this.flush()
  }

  choose = (native = false) => {
    if (native && pickers.showOpenFilePicker) {
      void this.u.run(async () => {
        const handles = await pickers.showOpenFilePicker!({ multiple: true })
        await this.import(await Promise.all(handles.map((h) => h.getFile())))
      })
    } else this.fileInput?.click()
  }

  /** Once decoded sources enter the active graph there is no cancellable
   * read left. Prevent a following task from racing first publication. */
  private async finishImport() {
    if (this.readOnly || !this.dirty) return
    const u = this.u
    if (u.job) {
      u.job.finalizing = true
      u.job.name = 'Saving imported project in this browser'
      u.job.progress = 0
      u.notify()
    }
    await this.flush()
  }

  import = (input: File[], start = this.u.cursor(), trackId?: string) => {
    if (!input.length) return Promise.resolve()
    if (this.u.panel === 'project') this.u.open()
    const aaf = input.filter((f) => /\.aaf$/i.test(f.name))
    if (aaf.length) {
      const links = input.filter((f) => f !== aaf[0])
      if (aaf.length !== 1 || links.some((f) => !/\.(wav|bwf|wave|aiff?|aifc)$/i.test(f.name)))
        this.u.warn('Choose one AAF, optionally with its linked WAV or AIFF files.')
      else if (this.u.timingLocked || this.u.job)
        this.u.warn('Finish recording or the current task before opening AAF.')
      else openAaf(this.u, aaf[0], links)
      return Promise.resolve()
    }
    if (input.some((f) => /\.mxpatch$/i.test(f.name))) {
      if (input.length !== 1) this.u.warn('Choose one playable patch at a time.')
      else if (this.u.timingLocked || this.u.job)
        this.u.warn('Finish recording or the current task before opening a patch.')
      else openPatch(this.u, input[0])
      return Promise.resolve()
    }
    if (input.some((f) => /\.dawproject$/i.test(f.name))) {
      if (input.length !== 1) this.u.warn('Choose one DAWproject file at a time.')
      else if (this.u.timingLocked || this.u.job)
        this.u.warn('Finish recording or the current task before opening DAWproject.')
      else openDawproject(this.u, input[0])
      return Promise.resolve()
    }
    return this.u.work('Import files', async (job) => {
      const u = this.u
      const magic = await input[0].slice(0, 7).text()
      if (magic === 'MIXBACK' || input.some((f) => /\.mixelry-backup$/i.test(f.name))) {
        if (input.length !== 1) throw Error('Open one library backup at a time.')
        const added = await store.restoreAll(input[0], job)
        await this.refresh()
        this.show(
          'recent',
          'Restored ' +
            added.length +
            ' project' +
            (added.length === 1 ? ' as a new copy.' : 's as new copies.') +
            ' Your current session is still open.',
        )
        return
      }
      if (magic === 'MIXELRY' || input.some((f) => /\.mixelry$/i.test(f.name))) {
        if (input.length > 1) throw Error('Open one portable project at a time.')
        await this.safeToLeave()
        const staged = await store.unpackProject(input[0], part(job, 0, 2))
        const media = await this.decodeProject(staged, part(job, 1, 2))
        job.signal?.throwIfAborted()
        // Imported documents never overwrite an existing local project.
        u.replace(copyWithMasters(staged.project, id()), media)
        this.changed()
        await this.finishImport()
        if (!this.dirty) {
          const n = staged.project.revisions.length
          u.alert('Portable project opened · ' + n + (n === 1 ? ' revision' : ' revisions'))
        }
        return
      }
      if (!u.writable()) return
      const before = u.project
      if (await importSpecial(u, input, start, trackId, job)) {
        if (u.project !== before) await this.finishImport()
        return
      }
      const batch = new StagedAudio(u.project, u.song)
      for (const f of input) batch.push(await decode(f, f.name, part(job, batch.files.length, input.length)))
      const files = batch.finish()
      job.signal?.throwIfAborted()
      u.panel = undefined
      u.addAudio(
        files.map((f) => f.asset),
        files,
        start,
        trackId,
      )
      if (u.project !== before) await this.finishImport()
      if (!this.lastError && files.some((f) => f.asset.channels > 2))
        u.alert(
          'Multichannel original retained. Playing channels 1 and 2. Open Editor → Source to map channels or extract mono tracks.',
        )
    })
  }

  portable = (full = true, native = false) =>
    this.u.work('Collect portable project', async (job) => {
      const u = this.u
      if (this.missing.length) {
        this.show('recovery', this.readOnlyReason)
        return
      }
      u.commitPreview()
      this.savePending()
      const p = u.project,
        name = cleanName(head(p).song.name) + (full ? '' : ' - current') + '.mixelry'
      const handle =
        native && pickers.showSaveFilePicker
          ? await pickers.showSaveFilePicker({
              suggestedName: name,
              types: [
                { description: 'mixelry project', accept: { 'application/octet-stream': ['.mixelry'] } },
              ],
            })
          : undefined
      if (handle) await store.packProjectTo(p, u.blobs, full, await handle.createWritable(), job)
      else await writeBlob(await store.packProject(p, u.blobs, full, job), name, undefined, job.signal)
      if (full) {
        if (handle) {
          this.protectedSnapshot = p
          if (this.dirty && this.lastError && u.project === p) this.status = 'Portable copy saved'
        } else this.downloadedSnapshot = p
      }
      this.lastPortable = handle ? 'Portable copy saved' : 'Portable download requested'
      u.open()
      u.alert(this.lastPortable + ' · ' + (full ? 'full history' : 'current revision only'))
    })

  /** Deliberate short-term fallback if persistence is unavailable. Materialize
   * the selected archive independently of any mutable external File handle. */
  holdInTab = () => {
    const u = this.u
    u.open()
    return u.work('Keep temporary tab copy', async (job) => {
      u.commitPreview()
      const project = u.project
      const free = TAB_BYTES - this.tabCopies.reduce((sum, row) => sum + row.blob.size, 0)
      const originals = Object.values(project.assets).reduce((sum, row) => sum + row.size, 0)
      const warning = 'Temporary copies share a 64 MiB limit. Download a portable project instead.'
      if (originals >= free) throw new Error(warning)
      const portable = await store.packProject(project, u.blobs, true, job)
      if (portable.size > free) throw new Error(warning)
      const blob = new Blob([await portable.arrayBuffer()], { type: portable.type })
      job.signal?.throwIfAborted()
      const copy = { id: id(), time: Date.now(), name: head(project).song.name, blob }
      this.tabCopies.unshift(copy)
      this.held = { project, id: copy.id }
      this.status = 'Temporary copy in this tab'
      this.show('recovery', 'This copy is temporary. Download it before closing or reloading this tab.')
    })
  }

  downloadTab(row: TabCopy) {
    download(row.blob, cleanName(row.name) + '.mixelry')
    if (this.held?.id === row.id) this.downloadedSnapshot = this.held.project
    this.notice = 'Portable download requested. Check the file before removing the tab copy.'
    this.u.notify()
  }

  removeTab(id: string) {
    this.tabCopies = this.tabCopies.filter((row) => row.id !== id)
    if (this.held?.id === id) {
      this.held = undefined
      if (this.requiresSave) this.status = 'Unsaved changes'
    }
    this.notice = 'Temporary copy removed.'
    this.u.notify()
  }

  openTab = (row: TabCopy) => {
    const u = this.u
    u.open()
    return u.work('Reopen temporary copy', async (job) => {
      await this.safeToLeave()
      const saved = await store.unpackProject(row.blob, part(job, 0, 2))
      const files = await this.decodeProject(saved, part(job, 1, 2))
      job.signal?.throwIfAborted()
      const project = copyWithMasters(saved.project, id())
      u.replace(project, files)
      this.held = { project, id: row.id }
      this.changed()
      if (!(await this.flush())) this.status = 'Temporary copy in this tab'
      u.notify()
    })
  }

  backup = (native = false) => {
    const u = this.u
    u.open()
    return u.work('Collect project library', async (job) => {
      const name = 'mixelry-' + new Date().toISOString().slice(0, 10) + '.mixelry-backup'
      const handle =
        native && pickers.showSaveFilePicker
          ? await pickers.showSaveFilePicker({ suggestedName: name })
          : undefined
      if ((this.writing || this.dirty) && !(await this.flush()))
        throw Error('Save the current session or download a portable copy first.')
      if (handle) await store.backupAllTo(await handle.createWritable(), job)
      else await writeBlob(await store.backupAll(job), name, undefined, job.signal)
      u.alert(handle ? 'Project library saved.' : 'Library download requested.')
    })
  }

  recoverSave = (entry: store.Journal) => {
    const u = this.u
    u.open()
    return u.work('Recover interrupted save', async (job) => {
      await this.safeToLeave()
      const saved = await store.recoverSave(entry)
      const files = await this.decodeProject(saved, job)
      job.signal?.throwIfAborted()
      const copy = { ...saved.project, id: id() }
      u.replace(copy, files)
      this.changed()
      if (await this.flush()) {
        await store.completeRecovery(entry, copy.id)
        await this.refresh()
        u.alert('Interrupted save recovered as a copy.')
      }
    })
  }

  recoverTake = (take: store.TakeInfo) => {
    const u = this.u
    u.open()
    if (take.projectId === u.project.id && !this.readOnly) return u.capture.recover(take.id)
    return u.work('Recover recording as a project', async (job) => {
      await this.safeToLeave()
      if (!(await store.acquireWriter(take.projectId)))
        throw Error(
          'A different tab still has the recording project open. Close it before recovering this take.',
        )
      try {
        const { info, blob } = await store.finalizeTake(take.id)
        const f = await decode(blob, info.name, job)
        f.asset = { ...f.asset, incomplete: true, metadata: { ...f.asset.metadata, gaps: String(info.gaps) } }
        const track = newTrack('audio', 'Recovered input')
        track.clips.push(audioClip(f.asset, info.start))
        const song = songTemplate('Recovered ' + info.name.replace(/\.wav$/i, ''))
        song.tracks.push(track)
        const project = newProject(song)
        project.assets[f.asset.id] = f.asset
        job.signal?.throwIfAborted()
        u.replace(project, [f])
        this.changed()
        if (await this.flush()) {
          await store.discardTake(take.id)
          await this.refresh()
          u.alert(
            'Recovered recording in a new project. Check the ending and ' + info.gaps + ' missing frames.',
          )
        }
      } finally {
        await store.releaseWriter(take.projectId)
      }
    })
  }

  downloadTake = (take: store.TakeInfo) => {
    this.u.open()
    return this.u.work('Prepare dry recording', async (job) => {
      const { blob, info } = await store.finalizeTake(take.id)
      await writeBlob(
        blob,
        cleanName(info.name.replace(/\.wav$/i, '')) + ' - recovery.wav',
        undefined,
        job.signal,
      )
      this.u.alert('Dry WAV download requested · ' + info.gaps + ' missing frames')
    })
  }

  locate = (input: File[]) => {
    const lost = this.lost
    if (!lost || !input.length) return Promise.resolve()
    this.u.open()
    return this.u.work('Locate missing media', async (job) => {
      const matches = await store.matchMedia(lost.assets, input, part(job, 0, 2))
      for (const { id, index } of matches) {
        const asset = lost.assets.find((a) => a.id === id)!
        await decodeAsset(asset, input[index], part(job, 1, 2))
        job.signal?.throwIfAborted()
        await store.relinkMedia(asset, input[index])
        lost.assets = lost.assets.filter((a) => a.id !== id)
      }
      if (!lost.assets.length) {
        await this.load(lost.id, false, job)
        this.u.alert('Original media restored.')
      } else {
        this.show(
          'recovery',
          matches.length
            ? 'Matched ' + matches.length + ' original files. Locate the remaining media to continue.'
            : 'No exact match. Select the original files, even if they were renamed.',
        )
      }
    })
  }
}
