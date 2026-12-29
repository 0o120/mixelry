import { barsOnly, caretFrame, MEASURE_GRID, gridFrame, timelineGrid, VISIBLE_GRID } from './timeline-grid'
import { copyRange, copyWhole, eraseRange, pasteParts, type ClipBuffer, type EditRange } from './range-edit'
import { rememberPeaks } from './wave'
import { pcmBudget } from './pcm-budget'
import { nudgeIntent, splitIntent } from './stretch-actions'
import { planLoop, singleLoopEnd } from './edge-loops'
import { StretchQueue } from './stretch-command'
import { additionalSteps, snapFrame } from './snapping'
import { snaps } from './domain'
import { rateChoices } from './timing'
import { matchedClips, visibleTrack, visibleClip } from './folders'
import { CueDevice } from './cue-device'
import { ScrubController } from './scrub'
import { AutomationWriter } from './write'
import { Midi } from './midi'
import { Launcher } from './live'
import { syncCacheLeases } from './media/cache'
import { reconcileLinks, createInstrument } from './arrange'
import { instrumentPresets, instrumentSpecs } from './engine/instruments'
import { Transport } from './engine/live'
import { MeterMap, TempoMap } from './engine/time'
import {
  audioClip,
  clamp,
  clipSelection,
  commit,
  crossfade,
  extent,
  findClip,
  findTrack,
  fx,
  head,
  id,
  midiClip,
  moveClip,
  newProject,
  newTrack,
  removeTrack,
  routeSafe,
  update,
} from './domain'
import {
  RATE,
  type Asset,
  type Blobs,
  type Clip,
  type Job,
  type Library,
  type MediaFile,
  type Project,
  type Range,
  type Revision,
  type Song,
  type Sources,
  type Track,
} from './model'
import { SessionFiles, decodeAsset } from './session'
import { Capture } from './capture'

export type Dock = 'edit' | 'mixer' | 'piano' | 'automation' | 'analysis' | 'performance' | 'video' | 'score'
export type Panel =
  | 'project'
  | 'versions'
  | 'export'
  | 'batch'
  | 'transfer'
  | 'dawproject'
  | 'aaf'
  | 'portable-print'
  | 'patch'
  | 'spatial'
  | 'adr'
  | 'conform'
  | 'phrase'
  | 'groove'
  | 'harmony'
  | 'articulations'
  | 'snapshots'
  | 'arrangements'
  | 'release'
  | 'show'
  | 'input'
  | 'settings'
  | 'palette'
  | 'time'
  | 'diagnostics'
  | 'shortcuts'
  | 'sequences'
  | 'tools'
  | 'routing'
  | 'help'
  | 'plugin'
  | 'new'
  | 'portable'
  | 'section'
  | 'track'
  | 'midi'
  | 'instruments'
  | 'comp'
  | 'library'
  | 'cue'
  | 'vca'
  | 'packs'
  | 'separation'
  | 'vocal'
  | 'backing'
  | 'webclap'
  | 'vst3'
  | 'score'
  | 'source'
  | 'stretch'
  | 'eq'
type PairOwner =
  | 'sync'
  | 'reference'
  | 'rack'
  | 'spectral'
  | 'tuning'
  | 'versions'
  | 'phrase'
  | 'separation'
  | 'vocal'
  | 'backing'
  | 'webclap'
  | 'vst3'
  | 'comp'
  | 'transients'
  | 'portable-print'
  | 'groove'
  | 'harmony'
  | 'articulations'
  | 'snapshots'
  | 'arrangements'
  | 'release'
  | 'show'
  | 'spatial'
  | 'adr'
  | 'conform'
export type Sidebar = 'files' | 'instruments' | 'markers' | 'projects'
export type LevelMap = Record<string, [number, number]>
export type Change = (song: Song) => void
type TimelineSelection = {
  track: string
  clips: string[]
  notes: string[]
  region?: EditRange
  pointed?: string
  pasteRow?: string
}
type TimelineView = {
  pps: number
  origin: number
  head?: string
  selected?: string[]
  notes?: string[]
  track?: string
  position?: number
  range?: Range
  rangeRows?: 'all' | readonly string[]
}
export const message = (e: unknown) => (e instanceof Error ? e.message : String(e))
export { preference, remember } from './preferences'
import { preference, remember } from './preferences'
export class Studio {
  private listeners = new Set<() => void>()
  private serial = 0
  subscribe = (cb: () => void) => {
    this.listeners.add(cb)
    return () => {
      this.listeners.delete(cb)
    }
  }
  snapshot = () => this.serial
  notify = () => {
    this.serial++
    for (const fn of this.listeners) fn()
  }
  readonly transport = new Transport()
  readonly stretches = new StretchQueue(this)
  showInput?: string
  readonly cueDevice = new CueDevice(this)
  readonly cueDeviceB = new CueDevice(this, 'b')
  readonly files = new SessionFiles(this)
  readonly capture = new Capture(this)
  readonly midi = new Midi(this)
  readonly live = new Launcher(this)
  readonly writer = new AutomationWriter(this)
  readonly scrub = new ScrubController(this)
  readonly levels: { current: LevelMap } = { current: {} }
  project = newProject()
  song = head(this.project).song
  map = new TempoMap(this.song.tempo)
  meter = new MeterMap(this.song.meters)
  library: Library = new Map()
  sources: Sources = {}
  blobs: Blobs = new Map()
  selected: string[] = []
  noteSelection: string[] = []
  trackId = ''
  range?: Range
  // Other editors also use range for analysis and export. Only an explicit
  // timeline selection gives the clipboard a set of editable rows.
  private marked?: EditRange
  get editRange() {
    return this.marked?.range === this.range ? this.marked : undefined
  }
  setEditRange(range: Range | undefined, tracks?: readonly string[]) {
    this.range = range
    this.marked = range ? { range, tracks } : undefined
  }
  clearEditRange() {
    if (this.editRange) this.setEditRange(undefined)
  }
  pointed?: string
  pasteRow?: string
  get sourceClip() {
    return (
      this.clip ??
      (this.pointed ? this.track?.clips.find((c) => c.id === this.pointed && visibleClip(c)) : undefined)
    )
  }
  focusSource() {
    const c = this.sourceClip
    if (c && !this.selected.length) this.select(this.trackId, c.id)
  }
  edgePreview?: import('./stretch-edit').EdgePreview
  snapGuide?: number
  position = 0
  cursor = () =>
    this.transport.playing || this.transport.scrubbing
      ? Math.max(0, Math.round(this.transport.frame()))
      : this.position
  audition?: Revision
  private comparisonRequest = 0
  comparisonStarting = false
  private pair?: { a: Song; b: Song; range: Range; origin: number; owner: PairOwner; additional?: Sources }
  get pairOwner() {
    return this.pair?.owner
  }
  auditionMode: 'a' | 'b' | 'difference' = 'a'
  matchDb = 0
  private redoStack: string[] = []
  private selectionHistory = new Map<string, TimelineSelection>()
  private draft?: { song: Song; label: string; before?: TimelineSelection }
  private clipboard: ClipBuffer = { parts: [] }
  private toastTimer?: number
  paused = false
  private playingFrom = 0
  pendingPlay?: Promise<void>
  playGeneration = 0
  booting = true
  panel?: Panel
  private panelRequest = 0
  latencyMode: 'tracking' | 'mixing' = 'tracking'
  panelTrack = ''
  vocalFocus?: { track: string; insert: string }
  openVocal = (track: string, insert: string) => {
    this.vocalFocus = { track, insert }
    this.open('vocal')
  }
  eqBand = ''
  dock?: Dock
  dockSession = 0
  drumRequest = false
  pitchRequest = false
  openPitch = () => {
    this.focusSource()
    if (!this.song.tracks.some((t) => t.clips.some((c) => c.kind === 'audio' && this.sources[c.assetId])))
      return this.warn('Choose an audio recording first.')
    this.open()
    this.drumRequest = false
    this.pitchRequest = true
    this.dock = 'analysis'
    this.dockHeight = Math.max(this.dockHeight, 430)
    this.dockSession++
    this.notify()
  }
  dockHeight = clamp(preference('dockHeight', 290), 150, 800)
  private side: Sidebar | undefined = window.innerWidth > 1050 ? 'files' : undefined
  private inspecting = false
  compact = window.innerWidth <= 960
  get sidebar() {
    return this.side
  }
  set sidebar(value: Sidebar | undefined) {
    this.side = value
    if (this.compact && value) this.inspecting = false
  }
  get inspector() {
    return this.inspecting
  }
  set inspector(value: boolean) {
    this.inspecting = value
    if (this.compact && value) this.side = undefined
  }
  private widePanels?: { sidebar?: Sidebar; inspector: boolean }
  syncWidth = (compact: boolean) => {
    if (this.compact === compact) return
    if (compact) {
      this.widePanels = { sidebar: this.side, inspector: this.inspecting }
      this.side = undefined
      this.inspecting = false
    } else if (this.widePanels) {
      this.side = this.widePanels.sidebar
      this.inspecting = this.widePanels.inspector
      this.widePanels = undefined
    }
    this.compact = compact
    this.notify()
  }
  closeOverlay = () => {
    if (this.compact && (this.side || this.inspecting)) {
      this.side = undefined
      this.inspecting = false
      this.notify()
    }
  }
  origin = 0
  // Scroll the timeline in world coordinates to avoid browser limits on element width.
  pps = 92
  private viewTimer = 0
  width = 900
  inlineGain = false
  toggleInlineGain = () => {
    this.inlineGain = !this.inlineGain
    if (this.inlineGain)
      this.alert(
        'Click the waveform to add clip gain. Drag a point to adjust it, or right-click to remove it.',
      )
    this.notify()
  }
  chordLane = preference('chord-lane', true)
  tempoLane = preference('tempoLane', false)
  toggleTempoLane = () => {
    this.tempoLane = !this.tempoLane
    remember('tempoLane', this.tempoLane)
    this.notify()
  }
  edgeRepeat = preference('edgeRepeat', true)
  repeatOnce = () => {
    const c = this.clip
    if (!c || !this.writable() || !this.selectionEditable()) return
    const t = findClip(this.arrangement, c.id)?.track
    if (!t) return
    try {
      const end = singleLoopEnd(c, this.map)
      const repeat = planLoop(c, t.id, end, this.map, this.project.assets)
      void this.stretches.submit([c], {
        clips: new Map([[c.id, c]]),
        length: end - c.start,
        repeat,
        ratio: 1,
        trim: true,
        side: 'end',
        x: 0,
        y: 0,
      })
      const last = repeat.keys.at(-1)!
      if (findClip(this.arrangement, last)) this.select(t.id, last)
    } catch (e) {
      this.warn(e)
    }
  }
  relativeSnap = preference('relativeSnap', false)
  snapStep = preference<number>(
    'snap',
    VISIBLE_GRID,
    (n) => n === VISIBLE_GRID || [...snaps, ...additionalSteps].some(([v]) => v === n),
  )
  setSnap = (step: number) => {
    this.snapStep = step
    remember('snap', step)
    this.notify()
  }
  snapToGrid = () => {
    this.relativeSnap = false
    remember('relativeSnap', false)
    this.setSnap(VISIBLE_GRID)
  }
  toggleSnap = () => (this.snapStep === 0 ? this.snapToGrid() : this.setSnap(0))
  get grid() {
    return this.snapStep === MEASURE_GRID
      ? barsOnly
      : timelineGrid(this.map, this.meter, this.origin, this.pps)
  }
  rowHeight = preference<number>('rowHeight', 96, (n) => n >= 70 && n <= 360)
  follow = preference('follow', true)
  click = preference('click', false)
  autoReturn = preference('autoReturn', false)
  fps = preference<number>('fps', 30, (n) => rateChoices.includes(n))
  timeDisplay = preference<'bars' | 'clock' | 'frames' | 'smpte'>('timeDisplay', 'bars', (v) =>
    ['bars', 'frames', 'clock', 'smpte'].includes(v),
  )
  automationParam = 'gainDb'
  contextMenu?: { x: number; y: number; kind: 'track' | 'clip' | 'timeline' }
  toast?: { text: string; alert: boolean }
  job?: { name: string; progress: number; controller: AbortController; finalizing?: boolean }
  constructor() {
    window.addEventListener('pagehide', () => this.rememberTimeline())
    window.addEventListener('blur', () => {
      if (this.scrub.active) void this.scrub.end()
    })
    this.scrub.gainDb = preference<number>('scrubLevel', -12, (n) => n >= -60 && n <= 0)
    this.scrub.selectedOnly = preference('scrubSelected', false)
    this.transport.onerror = (m) => this.warn(m)
    this.transport.onmonitorfailed = () => {
      this.capture.vocal = undefined
      this.capture.monitor = false
      this.notify()
    }
    this.transport.onmeter = (data) => {
      this.levels.current = data
      this.capture.observePeaks()
    }
    this.transport.onended = () => {
      if (this.capture.scheduled) return
      if (this.capture.active) void this.capture.finish()
      else {
        this.position = this.transport.frame()
        this.stop()
      }
    }
    this.transport.click(this.click)
    this.transport.update(this.song, this.sources)
  }
  get revision() {
    return head(this.project)
  }
  get arrangement() {
    return this.stretches.project(this.song)
  }
  get track() {
    return findTrack(this.arrangement, this.trackId)
  }
  get clip() {
    return this.selected.length ? findClip(this.arrangement, this.selected[0])?.clip : undefined
  }
  get canUndo() {
    return this.stretches.busy || !!this.revision.parent
  }
  get canRedo() {
    return this.redoStack.length > 0
  }
  get hasDraft() {
    return !!this.draft
  }
  get editing() {
    return !!this.draft || !!this.edgePreview || !!this.stretches.draft
  }
  get pendingPerformance() {
    return (
      this.capture.active ||
      this.capture.starting ||
      this.capture.finishing ||
      this.midi.recording ||
      this.live.recording ||
      this.live.capturing ||
      this.live.pendingPrint
    )
  }
  get saveTitle() {
    if (this.live.pendingPrint) return 'Open Performance to retry the pending launch capture'
    if (this.capture.finishing) return 'Saving the finished take in this browser'
    if (this.stretches.busy) return 'Save after the pending audio edits finish'
    if (this.live.midi || this.midi.recording)
      return this.midi.recoveryText + ' · Finish the take to save it in the project'
    if (this.pendingPerformance) return 'Finish the recording to save it'
    return this.files.lastError || 'Save in this browser'
  }
  get saveText() {
    if (this.booting) return 'Opening…'
    if (this.stretches.busy) return 'Finishing stretch…'
    if (this.edgePreview) return 'Editing…'
    // Transport reports the take lifecycle. The save control tracks
    // publication once the recording has reached the project writer.
    if (this.capture.finishing) return this.files.status === 'Saving…' ? this.files.status : 'Saving take…'
    if (this.capture.active)
      return this.capture.recoveryLimited ? 'Recording · check storage' : 'Recording audio…'
    if (this.live.midi || this.midi.recording) return 'Recording MIDI…'
    if (this.capture.starting || this.live.preparing) return 'Preparing take…'
    if (this.live.capturing) return 'Capturing launches…'
    if (this.live.pendingPrint) return 'Launch capture pending'
    if (this.writer.active) return 'Writing automation…'
    return this.draft ? 'Editing…' : this.files.status
  }
  saveLocal = async (): Promise<boolean> => {
    if (this.stretches.busy && !(await this.stretches.wait())) return false
    if (this.live.pendingPrint) {
      this.dock = 'performance'
      this.warn('Retry capture in Performance before saving the new launch recording.')
      return false
    }
    if (this.pendingPerformance) {
      this.warn('Finish the take to include it in the browser save.')
      return Promise.resolve(false)
    }
    if (this.writer.armed) this.writer.disarm()
    this.commitPreview()
    return this.files.flush()
  }
  get playing() {
    return this.transport.playing || !!this.pendingPlay
  }
  get timingLocked() {
    return (
      this.capture.busy ||
      this.midi.recording ||
      this.live.recording ||
      this.live.capturing ||
      this.scrub.active
    )
  }
  private assertTiming(s: Song) {
    this.stretches.check(this.song, s)
    if (this.timingLocked && (s.tempo !== this.song.tempo || s.meters !== this.song.meters))
      throw Error('Finish recording or preview before changing the tempo or meter.')
  }
  alert = (text: string, alert = false) => {
    window.clearTimeout(this.toastTimer)
    this.toast = { text, alert }
    this.notify()
    if (!alert)
      this.toastTimer = window.setTimeout(() => {
        this.toast = undefined
        this.notify()
      }, 4200)
  }
  warn = (e: unknown) => this.alert(message(e), true)
  run = async (fn: () => void | Promise<void>) => {
    try {
      await fn()
    } catch (e) {
      if ((e as Error)?.name === 'AbortError') this.alert('Cancelled')
      else this.warn(e)
    }
  }
  async work(name: string, fn: (job: Job) => Promise<void>) {
    if (this.stretches.busy) {
      this.alert('Finishing the stretch before ' + name.toLowerCase() + '…')
      if (!(await this.stretches.wait())) return
    }
    if (this.scrub.active) {
      this.warn('Release the ruler or stop jogging first.')
      return
    }
    if (this.job || this.capture.busy || this.midi.recording || this.live.recording) {
      this.warn('Finish the current recording or file operation first.')
      return
    }
    const controller = new AbortController()
    this.job = { name, progress: 0, controller }
    this.notify()
    let last = 0
    await this.run(async () => {
      try {
        await fn({
          signal: controller.signal,
          progress: (f) => {
            if (this.job?.controller === controller && performance.now() - last > 60) {
              this.job.progress = clamp(f, 0, 1)
              last = performance.now()
              this.notify()
            }
          },
        })
      } finally {
        this.job = undefined
        this.notify()
      }
    })
  }
  open = (panel?: Panel): void => {
    const request = ++this.panelRequest
    if (panel !== 'vocal') this.vocalFocus = undefined
    if (
      panel &&
      this.stretches.busy &&
      [
        'export',
        'batch',
        'transfer',
        'dawproject',
        'aaf',
        'portable-print',
        'patch',
        'spatial',
        'adr',
        'conform',
        'vocal',
        'backing',
        'webclap',
        'vst3',
        'arrangements',
        'release',
        'show',
        'phrase',
        'snapshots',
        'portable',
        'project',
        'new',
        'versions',
        'comp',
        'source',
        'separation',
      ].includes(panel)
    ) {
      this.alert(
        'Finishing the stretch before opening ' + (panel === 'portable' ? 'portable save' : panel) + '…',
      )
      const project = this.project.id
      const parent = this.panel
      void this.stretches.wait().then((ok) => {
        // A child dialog opened from Tools can still have a parent while a
        // print is pending. Preserve only the most recent, uncancelled choice.
        if (ok && this.project.id === project && this.panel === parent && this.panelRequest === request)
          this.open(panel)
      })
      return
    }
    if (this.scrub.active && panel) void this.scrub.end()
    if (this.comparisonStarting && panel !== 'versions') this.compare()
    if (this.pair && panel) this.endAudition()
    if ((panel === 'export' || panel === 'batch') && this.audition) {
      this.warn('End version preview before exporting.')
      return
    }
    if ((panel === 'export' || panel === 'batch') && this.files.missing.length) {
      this.warn(this.files.readOnlyReason)
      panel = 'project'
    }
    // Give the browser copy a head start before portable serialization. A
    // failed local write must never prevent the user from taking a backup.
    if (
      panel &&
      [
        'portable',
        'versions',
        'project',
        'transfer',
        'dawproject',
        'aaf',
        'portable-print',
        'patch',
        'spatial',
        'adr',
        'conform',
        'vocal',
        'backing',
        'webclap',
        'vst3',
        'arrangements',
        'release',
        'show',
        'export',
        'batch',
        'snapshots',
        'phrase',
        'new',
        'stretch',
      ].includes(panel) &&
      this.writer.active
    )
      this.writer.disarm()
    if (panel === 'portable') this.files.savePending()
    if (panel && ['source', 'separation', 'vocal', 'backing', 'webclap', 'vst3'].includes(panel))
      this.focusSource()
    this.contextMenu = undefined
    this.panel = panel
    this.notify()
  }
  toggleDock = (dock: Dock) => {
    if (this.dock !== dock && ['edit', 'analysis', 'piano', 'score', 'performance'].includes(dock))
      this.focusSource()
    this.dock = this.dock === dock ? undefined : dock
    if (
      this.dock === 'mixer' ||
      this.dock === 'analysis' ||
      this.dock === 'score' ||
      this.dock === 'performance'
    )
      this.dockHeight = Math.max(395, this.dockHeight)
    this.notify()
  }
  select = (trackId: string, clipId?: string, extend = false) => {
    this.pointed = undefined
    this.pasteRow = undefined
    if (trackId !== this.trackId && this.writer.armed) this.writer.disarm()
    this.trackId = trackId
    if (clipId !== this.selected[0]) this.noteSelection = []
    const track = findTrack(this.arrangement, trackId)
    const keys = clipId && track ? matchedClips(this.arrangement, track, clipId) : []
    const previous = extend ? this.selected.filter((k) => !keys.includes(k)) : []
    this.selected = extend && clipId && this.selected.includes(clipId) ? previous : [...keys, ...previous]
    this.automationParam = this.writer.armed?.target.param ?? 'gainDb'
    this.notify()
  }
  selectTrackClips = (trackId = this.trackId) => {
    const track = findTrack(this.arrangement, trackId)
    if (!track || track.kind === 'master') return
    this.clearEditRange()
    this.pointed = this.pasteRow = undefined
    if (trackId !== this.trackId && this.writer.armed) this.writer.disarm()
    this.trackId = trackId
    this.noteSelection = []
    this.selected = track.clips.filter(visibleClip).map((c) => c.id)
    this.notify()
  }
  channelToggle = (trackId: string, property: 'muted' | 'solo', clear = false) => {
    if (clear) {
      this.edit(property === 'solo' ? 'Clear all solos' : 'Unmute all tracks', (s) => {
        for (const track of s.tracks) if (track[property]) track[property] = false
      })
      return
    }
    this.trackEdit(trackId, property === 'solo' ? 'Solo track' : 'Mute track', (t) => {
      t[property] = !t[property]
    })
  }
  private syncSong(s: Song) {
    if (!s.cue && this.cueDevice.attached) this.cueDevice.disconnect()
    if (!s.cueB && this.cueDeviceB.attached) this.cueDeviceB.disconnect()
    if (this.song.tempo !== s.tempo) this.map = new TempoMap(s.tempo)
    if (this.song.meters !== s.meters) this.meter = new MeterMap(s.meters)
    this.song = s
    try {
      this.stretches.listen(s)
    } catch (e) {
      this.warn(e)
    }
  }
  pcmMemory = { bytes: 0, over: 0, paged: 0 }
  canSample = (id: string) =>
    !!this.sources[id] && (!this.sources[id].stream || !!this.library.get(id)?.paging)
  useSample = (id: string, apply: () => void) => {
    if (!id || !this.sources[id]?.stream) {
      apply()
      return
    }
    const file = this.library.get(id)
    if (!file?.paging) return this.warn('Trim and bounce a shorter sample first.')
    const before = this.project
    void this.work('Loading sample', async (job) => {
      const original = await decodeAsset(file.asset, file.blob, job)
      job.signal?.throwIfAborted()
      if (before !== this.project) throw Error('The session changed before this sample could load.')
      if (original.pcm.stream) throw Error('Trim and bounce a shorter sample first.')
      this.register([original], this.project, this.song, id)
      apply()
    })
  }
  register(files: MediaFile[], project = this.project, active = this.song, keep?: string) {
    if (!files.length) return
    const sources = { ...this.sources }
    for (const file of files) {
      this.library.set(file.asset.id, file)
      this.blobs.set(file.asset.id, file.blob)
      sources[file.asset.id] = file.pcm
      const overview = file.paging
      if (!file.pcm.stream && overview)
        for (const [i, channel] of file.pcm.channels.entries())
          if (overview.peaks[i]) rememberPeaks(channel, overview.peaks[i], overview.previewStride)
    }
    const budget = pcmBudget(this.library, project, active, keep)
    for (const file of budget.changes) sources[file.asset.id] = file.pcm
    let paged = 0
    for (const file of this.library.values()) if (file.pcm.stream && file.paging) paged++
    this.pcmMemory = { bytes: budget.afterBytes, over: budget.overBytes, paged }
    this.sources = sources
    syncCacheLeases(sources)
  }
  selectionSnapshot(): TimelineSelection {
    return {
      track: this.trackId,
      clips: this.selected.slice(),
      notes: this.noteSelection.slice(),
      region: this.editRange,
      pointed: this.pointed,
      pasteRow: this.pasteRow,
    }
  }
  restoreSelection(selection: TimelineSelection) {
    this.trackId = selection.track
    this.selected = selection.clips.slice()
    this.noteSelection = selection.notes.slice()
    if (selection.region) this.setEditRange(selection.region.range, selection.region.tracks)
    else this.clearEditRange()
    this.pointed = selection.pointed
    this.pasteRow = selection.pasteRow
  }
  private apply(p: Project) {
    this.selectionHistory.set(this.project.head, this.draft?.before ?? this.selectionSnapshot())
    if (this.selectionHistory.size > 512)
      this.selectionHistory.delete(this.selectionHistory.keys().next().value!)
    this.project = p
    this.draft = undefined
    this.audition = undefined
    this.syncSong(head(p).song)
    const selection = this.selectionHistory.get(p.head)
    if (selection) this.restoreSelection(selection)
    if (!this.track) this.trackId = this.song.tracks[0]?.id ?? ''
    this.selected = clipSelection(this.arrangement, this.selected)
      .filter((item) => visibleTrack(this.arrangement, item.track))
      .map((item) => item.clip.id)
    this.capture.reconcile()
    this.files.changed()
    this.notify()
  }
  replace(p: Project, files: MediaFile[], readOnly = false) {
    this.stretches.cancel(true)
    this.edgePreview = undefined
    if (this.cueDevice.attached) this.cueDevice.disconnect()
    if (this.cueDeviceB.attached) this.cueDeviceB.disconnect()
    this.stop()
    this.compare()
    this.capture.disarmAll()
    this.capture.lastTake = undefined
    this.capture.incomplete = false
    this.midi.sync.reset()
    this.midi.resetTechniques()
    this.midi.phrase.clear()
    this.midi.target = ''
    this.rememberTimeline()
    this.files.release()
    this.library = new Map()
    this.blobs = new Map()
    this.sources = {}
    this.pcmMemory = { bytes: 0, over: 0, paged: 0 }
    this.register(files, p, head(p).song)
    if (!files.length) syncCacheLeases(this.sources)
    this.project = p
    this.audition = this.draft = this.dock = this.panel = this.range = undefined
    this.redoStack = []
    this.selectionHistory.clear()
    this.clipboard = { parts: [] }
    this.marked = undefined
    this.pointed = this.pasteRow = undefined
    this.inlineGain = false
    this.selected = []
    const view = preference<TimelineView>('view:' + p.id, { pps: 92, origin: 0 })
    this.pps = Number.isFinite(view.pps) ? clamp(view.pps, 0.0125, RATE * 32) : 92
    this.origin = Number.isSafeInteger(view.origin) ? clamp(view.origin, 0, 1e12) : 0
    this.position = 0
    this.noteSelection = []
    const song = head(p).song
    this.trackId = song.tracks[0]?.id ?? ''
    if (view.head === p.head) {
      if (view.track && findTrack(song, view.track)) this.trackId = view.track
      if (Array.isArray(view.selected)) {
        const visible = new Set(
          song.tracks
            .filter((t) => visibleTrack(song, t))
            .flatMap((t) => t.clips.filter(visibleClip).map((c) => c.id)),
        )
        this.selected = view.selected.slice(0, 512).filter((k) => visible.has(k))
        const clip = this.selected.length ? findClip(song, this.selected[0])?.clip : undefined
        if (clip?.kind === 'midi' && Array.isArray(view.notes)) {
          const notes = new Set(clip.notes.map((n) => n.id))
          this.noteSelection = view.notes.slice(0, 512).filter((k) => notes.has(k))
        }
      }
      if (view.position !== undefined && Number.isSafeInteger(view.position))
        this.position = clamp(view.position, 0, 1e12)
      const r = view.range
      if (
        r &&
        Number.isSafeInteger(r.start) &&
        Number.isSafeInteger(r.end) &&
        r.start >= 0 &&
        r.end > r.start &&
        r.end <= 1e12
      ) {
        this.range = { start: r.start, end: r.end }
        const scope = view.rangeRows
        if (scope === 'all') this.setEditRange(this.range)
        else if (Array.isArray(scope) && scope.every((k) => typeof k === 'string'))
          this.setEditRange(this.range, scope)
      }
    }
    this.syncSong(song)
    this.transport.seek(this.position)
    this.files.readOnly = readOnly
    this.inspector = false
    this.files.rememberOpen()
    this.notify()
  }
  writable() {
    if (this.scrub.active) {
      this.warn('Release the ruler or stop jogging before editing.')
      return false
    }
    if (this.booting) {
      this.warn('Wait for the local session to finish opening.')
      return false
    }
    if (this.files.readOnly) {
      this.warn(this.files.readOnlyReason)
      return false
    }
    if (this.audition) {
      this.warn('End version preview in Versions before editing.')
      return false
    }
    return true
  }
  private save(
    song: Song,
    label: string,
    version: Partial<Pick<Revision, 'branch' | 'snapshot' | 'tags' | 'note'>> = {},
    assets = this.project.assets,
  ) {
    if (!routeSafe(song)) {
      this.cancel()
      this.warn('This routing would create a feedback loop or a missing connection.')
      return
    }
    this.redoStack = []
    this.apply(commit(this.project, song, label, version, assets))
  }
  edit = (label: string, fn: Change, files: MediaFile[] = []) => {
    if (!this.writable()) return
    if (this.writer.active) this.writer.done()
    this.commitPreview()
    try {
      const next = reconcileLinks(this.song, update(this.song, fn))
      if (next === this.song && !files.length) return
      this.assertTiming(next)
      this.register(files, this.project, next)
      let assets = this.project.assets
      if (files.length) {
        assets = { ...assets }
        for (const f of files) assets[f.asset.id] = f.asset
      }
      this.save(next, label, {}, assets)
    } catch (e) {
      this.warn(e)
    }
  }
  trackEdit = (id: string, label: string, fn: (track: Track, s: Song) => void, preview = false) => {
    const op = preview ? this.preview : this.edit
    op(label, (s) => {
      const track = findTrack(s, id)
      if (track) fn(track, s)
    })
  }
  gain = (id: string, gainDb: number, preview = false) =>
    this.trackEdit(
      id,
      'Set volume',
      (track, s) => {
        const delta = gainDb - track.gainDb
        track.gainDb = gainDb
        if (track.faderGroup)
          for (const t of s.tracks)
            if (t.id !== track.id && t.faderGroup === track.faderGroup)
              t.gainDb = clamp(t.gainDb + delta, -120, 12)
      },
      preview,
    )
  selectionEditable = () => {
    if (!this.selected.length) return true
    const keys = new Set(this.selected)
    const locked = this.arrangement.tracks.find((t) => t.locked && t.clips.some((c) => keys.has(c.id)))
    if (locked) {
      this.warn('Unlock or exclude ' + locked.name + ' to edit this selection.')
      return false
    }
    return true
  }
  clipEdit = (label: string, fn: (clip: Clip, t: Track, s: Song) => void, preview = false) => {
    if (!this.selectionEditable()) return
    const op = preview ? this.preview : this.edit
    op(label, (s) => {
      for (const { clip, track } of clipSelection(s, this.selected)) if (!track.locked) fn(clip, track, s)
    })
  }
  preview = (label: string, fn: Change, before?: TimelineSelection) => {
    if (!this.writable()) return
    if (this.writer.active) this.writer.disarm()
    this.draft ??= { song: this.song, label, before }
    try {
      const next = reconcileLinks(this.draft.song, update(this.draft.song, fn))
      this.assertTiming(next)
      if (!routeSafe(next)) throw Error('Unsafe routing.')
      this.syncSong(next)
      this.notify()
    } catch (e) {
      this.cancel()
      this.warn(e)
    }
  }
  commitPreview = () => {
    if (this.writer.active) this.writer.done()
    if (!this.draft) return
    const { song, label } = this.draft
    // apply() consumes the pre-gesture selection and clears the draft.
    if (song !== this.song) this.save(this.song, label)
    else this.draft = undefined
  }
  cancel = () => {
    if (this.draft) {
      this.syncSong(this.draft.song)
      this.draft = undefined
    }
    this.contextMenu = undefined
    this.notify()
  }
  undo = () => {
    if (this.stretches.draft) return this.stretches.endPreview(false)
    if (this.stretches.busy && !this.draft && !this.writer.active) return this.stretches.cancel()
    if (this.timingLocked) return this.warn('Finish the recording or preview before undo.')
    if (this.writer.active) {
      this.writer.cancel()
      return
    }
    if (!this.writable()) return
    if (this.draft) {
      this.cancel()
      return
    }
    const parent = this.revision.parent
    if (parent) {
      this.redoStack.push(this.project.head)
      this.apply({ ...this.project, head: parent })
    }
  }
  redo = () => {
    if (this.stretches.busy) return this.alert('Finish or cancel the stretch to redo.')
    if (this.timingLocked) return this.warn('Finish the recording or preview before redo.')
    if (!this.writable()) return
    const next = this.redoStack.pop()
    if (next) this.apply({ ...this.project, head: next })
  }
  version = (snapshot: string, branch: string, note: string, tags: string[]) => {
    if (!this.writable()) return
    this.commitPreview()
    this.save(this.song, 'Save version', { snapshot, branch, note, tags })
    this.alert('Version created · ' + snapshot)
  }
  startRecut(song: Song, name: string, description: string) {
    if (
      !this.writable() ||
      this.timingLocked ||
      this.stretches.busy ||
      this.writer.active ||
      this.editing ||
      this.live.pendingPrint
    )
      return false
    if (this.playing) this.stop()
    const before = this.project.head
    this.save(song, 'Apply picture changes', {
      branch: name,
      snapshot: name,
      tags: ['recut'],
      note: description,
    })
    return this.project.head !== before
  }
  keepArrangement(song: Song, name: string, arrangement: NonNullable<Revision['arrangement']>) {
    if (!this.writable() || this.timingLocked || this.stretches.busy || this.writer.active || this.editing)
      return
    const base = this.project
    const branch = commit(base, song, 'Save alternate arrangement', {
      snapshot: name,
      branch: name,
      tags: ['arrangement'],
      arrangement,
    })
    // Store the independent song in the version graph. Keep the active
    // branch and its undo path unchanged until the user promotes it.
    this.apply({ ...branch, head: base.head })
    return branch.head
  }
  forkVersion = (base: Revision, name: string) => {
    this.compare()
    if (this.capture.busy || this.midi.recording || this.live.recording || this.live.capturing) {
      this.warn('Finish recording before switching branches.')
      return
    }
    if (!this.writable()) return
    const branch = name.trim()
    if (!branch || this.project.revisions.some((r) => r.branch.toLowerCase() === branch.toLowerCase())) {
      this.warn('Use a new branch name.')
      return
    }
    if (!this.project.revisions.includes(base))
      return this.warn('The selected version is no longer in this project.')
    if (this.playing) this.stop()
    this.commitPreview()
    this.redoStack = []
    this.apply(
      commit({ ...this.project, head: base.id }, base.song, 'Start branch', {
        branch,
        snapshot: branch,
        note: 'From ' + (base.snapshot ?? base.label),
      }),
    )
    this.alert('Switched to ' + branch)
  }
  async auditionPair(
    a: Song,
    b: Song,
    mode: 'a' | 'b' | 'difference',
    levelDb: number,
    options: Range,
    owner: PairOwner = 'sync',
    additional?: Sources,
    resumeFrame?: number,
  ) {
    if (this.midi.recording || this.capture.busy || this.live.recording || this.live.capturing)
      throw Error('Finish recording before comparing signals.')
    if (
      !Number.isSafeInteger(options.start) ||
      !Number.isSafeInteger(options.end) ||
      options.start < 0 ||
      options.end <= options.start
    )
      throw Error('Choose a valid audition range.')
    const existing = this.pair
    if (
      existing &&
      existing.owner === owner &&
      existing.additional === additional &&
      existing.a === a &&
      (existing.b === b || owner === 'separation' || owner === 'vocal') &&
      existing.range.start === options.start &&
      existing.range.end === options.end &&
      this.transport.playing
    ) {
      if (existing.b !== b) {
        // Keep the original renderer and transport clock alive while a
        // different estimate fades in on the comparison bus.
        const sources = additional ? { ...this.sources, ...additional } : this.sources
        this.transport.compare({ ...b, loopEnabled: false }, sources, mode, levelDb, owner === 'vocal')
        existing.b = b
        this.audition = { ...this.revision, id: 'preview-' + owner, song: b, label: 'Audition' }
      } else this.transport.switch(mode, levelDb)
      this.auditionMode = mode
      this.matchDb = levelDb
      this.notify()
      return
    }
    if (this.pair) this.endAudition()
    if (this.cueDevice.attached) this.cueDevice.disconnect()
    if (this.cueDeviceB.attached) this.cueDeviceB.disconnect()
    if (this.audition || this.comparisonStarting) this.compare()
    if (this.playing) this.stop()
    this.commitPreview()
    if (additional && Object.keys(additional).some((key) => Object.hasOwn(this.sources, key)))
      throw Error('A temporary source conflicts with a project asset.')
    const sources = additional ? { ...this.sources, ...additional } : this.sources
    this.midi.phrase.boundary()
    const pair = (this.pair = { a, b, range: options, origin: this.position, owner, additional })
    this.audition = { ...this.revision, id: 'preview-' + owner, song: b, label: 'Audition' }
    this.auditionMode = mode
    this.matchDb = levelDb
    this.notify()
    try {
      await this.transport.resume()
      if (this.pair !== pair) return
      if (this.transport.auditioningCue) await this.transport.auditionCue(false)
      this.transport.update({ ...a, loopEnabled: false }, sources)
      this.transport.click(false)
      // Single-graph monitors do not need a second renderer or sample bank.
      const single =
        a === b &&
        levelDb === 0 &&
        mode !== 'difference' &&
        (owner === 'show' || owner === 'spatial' || owner === 'release' || owner === 'adr')
      if (!single) this.transport.compare({ ...b, loopEnabled: false }, sources, mode, levelDb)
      const begin =
        resumeFrame !== undefined &&
        Number.isSafeInteger(resumeFrame) &&
        resumeFrame >= options.start &&
        resumeFrame < options.end
          ? resumeFrame
          : options.start
      await this.transport.play(begin, { continuous: true, until: options.end })
      if (this.pair !== pair && !this.pair) this.transport.stop()
      this.notify()
    } catch (e) {
      if (this.pair === pair) this.endAudition()
      throw e
    }
  }
  endAudition(owner?: PairOwner) {
    const pair = this.pair
    if (!pair || (owner && owner !== pair.owner)) return
    this.pair = undefined
    if (pair.owner === 'show') {
      this.showInput = undefined
      this.transport.panic()
    }
    this.transport.stop()
    if (this.transport.output) this.transport.compare(null, this.sources)
    this.transport.update(this.song, this.sources)
    this.position = pair.origin
    this.transport.seek(this.position)
    this.transport.click(this.click)
    this.audition = undefined
    this.auditionMode = 'a'
    this.matchDb = 0
    this.levels.current = {}
    this.notify()
  }
  compare = (r?: Revision, mode: 'a' | 'b' | 'difference' = 'b', match = 0) => {
    const ticket = ++this.comparisonRequest
    this.comparisonStarting = false
    if (this.pair) this.endAudition()
    if (this.capture.busy || this.midi.recording || this.live.recording)
      return this.warn('Stop recording before switching versions.')
    if (r && this.live.open) this.stop()
    if (r && this.cueDevice.attached) this.cueDevice.disconnect()
    if (r && this.cueDeviceB.attached) this.cueDeviceB.disconnect()
    this.commitPreview()
    if (!r) {
      const resumeMidi = !!this.audition && this.transport.playing
      if (this.audition && this.transport.output) this.transport.compare(null, this.sources)
      this.audition = undefined
      this.auditionMode = 'a'
      this.matchDb = 0
      if (resumeMidi) this.midi.startOutput()
      this.notify()
      return
    }
    if (!this.transport.output) {
      this.comparisonStarting = true
      this.notify()
      void this.run(async () => {
        try {
          await this.transport.resume()
          if (ticket === this.comparisonRequest && !this.pair) this.compare(r, mode, match)
        } finally {
          if (ticket === this.comparisonRequest) {
            this.comparisonStarting = false
            this.notify()
          }
        }
      })
      return
    }
    if (!this.audition) this.midi.stopOutput()
    if (this.audition === r) this.transport.switch(mode, match)
    else this.transport.compare(r.song, this.sources, mode, match)
    this.audition = r
    this.auditionMode = mode
    this.matchDb = match
    this.notify()
  }
  restore = (r: Revision) => {
    this.compare()
    if (this.writable() && !this.capture.busy) this.save(r.song, 'Restore ' + (r.snapshot ?? r.label))
  }
  seek = (frame: number) => {
    if (this.scrub.active) {
      void this.scrub.end(frame)
      return
    }
    if (this.capture.busy || this.midi.recording || this.live.recording) return
    if (this.pair) this.endAudition()
    if (this.writer.active || this.writer.waiting) this.writer.disarm()
    this.midi.phrase.boundary()
    if (this.live.open) this.live.stop(this.cursor())
    this.paused = false
    this.position = Math.max(0, Math.round(frame))
    this.transport.seek(this.position)
    this.midi.resync()
    this.notify()
  }
  seekVisible = (frame: number) => {
    this.seek(frame)
    if (frame < this.origin || frame >= this.origin + (this.width * RATE) / this.pps)
      this.scroll(frame - ((this.width * RATE) / this.pps) * 0.25)
  }
  record = () =>
    this.live.preparing
      ? this.stop()
      : this.midi.recording ||
          (!this.capture.armed.size && !this.capture.busId && this.track?.kind === 'instrument')
        ? this.midi.toggle()
        : this.capture.toggleRecord()
  stop = () => this.halt(false)
  private halt(pause: boolean) {
    this.midi.phrase.boundary()
    if (this.capture.calibration) {
      this.capture.calibration.abort()
      return
    }
    if (this.scrub.active) {
      void this.scrub.end(undefined, true)
      return
    }
    if (this.pair) {
      this.endAudition()
      return
    }
    if (this.capture.busy) {
      if (this.capture.starting && !this.capture.active) {
        const cell = this.capture.destination
        this.capture.cancelStart()
        if (cell && !this.capture.busy) this.stop()
        else if (cell) this.transport.stop()
        return
      }
      if (this.capture.destination) this.capture.stopCell()
      else void this.capture.finish()
      return
    }
    if (this.writer.armed) this.writer.disarm()
    this.playGeneration++
    this.pendingPlay = undefined
    const stopPosition = this.midi.recording ? this.transport.recordPosition() : undefined
    const here = stopPosition?.frame ?? this.cursor()
    this.midi.stopOutput()
    this.transport.stop()
    this.paused = pause
    this.position = this.autoReturn && !pause ? this.playingFrom : here
    this.midi.finish(here, stopPosition?.pass)
    this.live.stop(here)
    this.levels.current = {}
    this.notify()
  }
  play = async () => {
    if (this.scrub.active) {
      await this.scrub.end(this.cursor())
      return
    }
    if (this.playing || this.capture.busy) {
      this.halt(this.playing && !this.timingLocked)
      return
    }
    if (!globalThis.AudioContext) {
      this.warn(
        'Web Audio is unavailable here. Edit or export locally, or use a desktop browser with AudioWorklet to listen.',
      )
      return
    }
    this.midi.phrase.boundary()
    const length = extent(this.stretches.project(this.song))
    if (this.position >= length && length > 0 && !this.song.loopEnabled) this.seekVisible(0)
    const token = ++this.playGeneration
    if (!this.paused) this.playingFrom = this.position
    this.paused = false
    try {
      this.pendingPlay = this.transport.play(this.position)
      this.notify()
      await this.pendingPlay
      if (token !== this.playGeneration || !this.transport.playing) return
      this.midi.startOutput()
      this.writer.startPlayback()
    } catch (e) {
      if (token === this.playGeneration) {
        if (this.writer.armed) this.writer.disarm()
        this.warn(e)
      }
    } finally {
      if (token === this.playGeneration) this.pendingPlay = undefined
      this.notify()
    }
  }
  playRange = async (start: number, end: number) => {
    if (this.scrub.active) await this.scrub.end()
    if (this.capture.busy || this.midi.recording || this.live.recording) return
    if (this.playing) this.stop()
    if (end <= start) return
    this.midi.phrase.boundary()
    this.paused = false
    this.position = this.playingFrom = Math.max(0, Math.round(start))
    try {
      await this.transport.play(this.position, { until: Math.round(end) })
      this.notify()
    } catch (e) {
      this.warn(e)
    }
  }
  toggleClick = () => {
    this.click = !this.click
    this.transport.click(this.click)
    remember('click', this.click)
    this.notify()
  }
  toggleLoop = () =>
    this.edit('Toggle loop', (s) => {
      s.loopEnabled = !s.loopEnabled
      if (s.loopEnabled && this.range) s.loop = { ...this.range }
    })
  private rememberTimeline() {
    window.clearTimeout(this.viewTimer)
    if (this.booting || this.files.readOnly) return
    remember('view:' + this.project.id, {
      pps: this.pps,
      origin: this.origin,
      head: this.project.head,
      track: this.trackId,
      selected: this.selected.slice(0, 512),
      notes: this.noteSelection.slice(0, 512),
      position: this.position,
      range: this.range,
      rangeRows: this.editRange ? (this.editRange.tracks ?? 'all') : undefined,
    } satisfies TimelineView)
  }
  scroll = (frame: number) => {
    this.origin = Math.round(clamp(frame, 0, 1e12))
    window.clearTimeout(this.viewTimer)
    this.viewTimer = window.setTimeout(() => this.rememberTimeline(), 120)
    this.notify()
  }
  zoom = (factor: number, anchor?: number) => {
    // Sample the live transport once per gesture. Keep its screen position
    // while visible, or bring it back to the middle after a manual pan.
    // The spectrum editor supplies its own explicit pixel anchor.
    const here = anchor === undefined ? this.cursor() : this.origin + (anchor * RATE) / this.pps
    const x = ((here - this.origin) * this.pps) / RATE
    const pixel = anchor ?? (x >= 0 && x < this.width ? x : this.width / 2)
    this.pps = clamp(this.pps * factor, 0.0125, RATE * 32)
    this.scroll(here - (pixel * RATE) / this.pps)
  }
  fit = (range = this.range) => {
    const r = range ?? { start: 0, end: Math.max(RATE, extent(this.arrangement)) || RATE * 8 }
    this.pps = clamp(((this.width - 40) * RATE) / (r.end - r.start), 0.0125, RATE * 32)
    this.scroll(r.start - (12 * RATE) / this.pps)
    this.rememberTimeline()
  }
  placement = (f: number, free = false) => {
    const raw = clamp(f, 0, 1e12)
    if (free || !this.snapStep) return Math.round(raw)
    const target = this.snapped(raw)
    if (this.snapStep === VISIBLE_GRID && this.grid.frames) return target
    return caretFrame(raw, target, this.pps)
  }
  snapped = (f: number, free = false, relativeTo?: number, skip?: string[]) =>
    !free && (this.snapStep === VISIBLE_GRID || this.snapStep === MEASURE_GRID)
      ? gridFrame(this.map, this.meter, this.grid, f, this.relativeSnap ? relativeTo : undefined)
      : snapFrame(
          this.arrangement,
          this.map,
          f,
          free ? 0 : this.snapStep,
          this.relativeSnap ? relativeTo : undefined,
          skip,
        )
  addTrack = (kind: Track['kind'] = 'audio', instrument = 'synth', assetId?: string) => {
    const n = this.song.tracks.filter((t) => t.kind === kind).length + 1
    const name =
      kind === 'instrument'
        ? (instrumentPresets.find((p) => p.id === instrument)?.name ??
          instrumentSpecs[instrument]?.name ??
          instrument)
        : kind === 'audio'
          ? 'Audio'
          : kind === 'bus'
            ? 'Bus'
            : 'Return'
    const t = newTrack(kind, name + ' ' + n, this.song.tracks.length)
    if (kind === 'instrument') {
      if (assetId && this.sources[assetId]?.stream) {
        this.warn('Trim and bounce a short sample first.')
        return
      }
      t.instrument = createInstrument(instrument, assetId)
      t.clips.push(midiClip(this.song, this.snapped(this.cursor()), t.name))
    }
    this.edit('Add ' + name, (s) => {
      s.tracks.push(t)
    })
    if (!findTrack(this.song, t.id)) return
    if (kind === 'instrument') {
      this.dock = 'piano'
      // Prepare silent processing alongside the first editor mount. Only
      // the explicit gesture that created an instrument may activate sound.
      if (
        globalThis.AudioContext &&
        globalThis.AudioWorkletNode &&
        navigator.userActivation?.isActive &&
        !this.transport.output &&
        !this.capture.busy
      ) {
        void this.run(async () => {
          await this.transport.resume()
          this.notify()
        })
      }
    }
    this.select(t.id, t.clips[0]?.id)
    return t.id
  }
  addMidi = (trackId: string, start = this.snapped(this.cursor())) => {
    const t = findTrack(this.song, trackId)
    if (t?.kind !== 'instrument' || t.locked) return
    const c = midiClip(this.song, start, t.name)
    this.edit('Add note clip', (s) => {
      findTrack(s, trackId)!.clips.push(c)
    })
    this.dock = 'piano'
    this.select(trackId, c.id)
  }
  addAudio = (assets: Asset[], files: MediaFile[] = [], start = this.cursor(), trackId?: string) => {
    if (!assets.length) return
    const ids: string[] = [],
      tracks: string[] = []
    this.edit(
      'Import audio',
      (s) => {
        for (const a of assets) {
          const c = audioClip(a, start)
          let t = trackId && !tracks.length ? findTrack(s, trackId) : undefined
          if (t?.kind !== 'audio' || t.locked) {
            t = newTrack('audio', c.name, s.tracks.length)
            s.tracks.push(t)
          }
          t.clips.push(c)
          ids.push(c.id)
          tracks.push(t.id)
        }
      },
      files,
    )
    if (ids.length) {
      this.trackId = tracks[0]
      this.selected = [ids[0]]
      if (this.song.tracks.length === assets.length && start === 0)
        this.fit({ start: 0, end: Math.max(RATE * 2, extent(this.song) * 1.08) })
      this.notify()
    }
  }
  split = () => {
    if (!this.selectionEditable()) return
    const frame = this.cursor()
    try {
      const pending = this.stretches.busy
      const edit = splitIntent(
        this.arrangement,
        !this.selected.length && this.sourceClip ? [this.sourceClip.id] : this.selected,
        frame,
        pending ? this.project.assets : undefined,
      )
      if (!edit) return this.alert('Place the playhead inside an unlocked clip to split it.')
      if (pending) void this.stretches.enqueueEdit(edit)
      else {
        const prior = this.project.head
        this.edit(edit.label, (s) => {
          edit.apply(s, this.project.assets)
        })
        if (prior === this.project.head) return
      }
      this.selected = [...edit.descendants.values()]
      this.notify()
    } catch (e) {
      this.warn(e)
    }
  }
  private rangeReady() {
    if (this.timingLocked || this.stretches.busy || this.editing || this.job) {
      this.alert('Finish recording or the current edit before changing a range.')
      return false
    }
    return true
  }
  private eraseMarked(cut: boolean) {
    const region = this.editRange
    if (!region || !this.rangeReady() || !this.writable()) return
    const before = this.project.head
    const buffer = cut ? copyRange(this.song, region, this.project.assets) : undefined
    let count = 0
    this.edit(cut ? 'Cut time selection' : 'Delete time selection', (s) => {
      count = eraseRange(s, region, this.project.assets)
    })
    if (this.project.head === before) {
      if (!count) this.alert('No editable clips in this range.')
      return
    }
    if (buffer) this.clipboard = buffer
    this.selected = []
    this.noteSelection = []
    this.pointed = this.pasteRow = undefined
    this.setEditRange(undefined)
    this.seek(region.range.start)
    this.notify()
  }
  cut = () => {
    if (this.editRange) return this.eraseMarked(true)
    if (!this.selectionEditable() || !this.writable()) return
    this.copy()
    this.deleteClips()
  }
  deleteClips = () => {
    if (this.editRange) return this.eraseMarked(false)
    const keys = new Set(this.selected)
    if (this.selectionEditable())
      this.edit('Delete clips', (s) => {
        for (const t of s.tracks)
          if (!t.locked && t.clips.some((c) => keys.has(c.id)))
            t.clips = t.clips.filter((c) => !keys.has(c.id))
      })
  }
  deleteTrack = (trackId = this.trackId) => {
    if (this.capture.busy || this.midi.recording) return this.warn('Stop recording before removing a track.')
    this.edit('Delete track', (s) => {
      if (!findTrack(s, trackId)?.locked) removeTrack(s, trackId)
    })
  }
  copy = () => {
    if (this.editRange) {
      if (!this.rangeReady()) return
      this.clipboard = copyRange(this.song, this.editRange, this.project.assets)
      const n = new Set(this.clipboard.parts.map((p) => p.trackId)).size
      this.alert('Copied time selection from ' + n + ' track' + (n === 1 ? '' : 's'))
      return
    }
    this.clipboard = copyWhole(this.song, this.selected)
    const n = this.clipboard.parts.length
    if (n) this.alert('Copied ' + n + ' clip' + (n === 1 ? '' : 's'))
  }
  paste = (duplicate = false, linked = false) => {
    if (duplicate && !this.selectionEditable()) return
    const before = this.project.head
    if (!duplicate && (this.editRange || this.clipboard.range)) {
      if (!this.rangeReady() || !this.clipboard.parts.length) return
      const region = this.editRange
      const cursor = this.cursor()
      let result: ReturnType<typeof pasteParts> | undefined
      this.edit(region ? 'Paste into time selection' : 'Paste time selection', (s) => {
        result = pasteParts(s, this.clipboard, this.project.assets, cursor, region, this.pasteRow)
      })
      if (result && this.project.head !== before) {
        this.setEditRange(undefined)
        this.selected = result.selected
        this.trackId = result.track
        this.pointed = this.pasteRow = undefined
        this.noteSelection = []
        if (region) this.seek(region.range.start)
        this.notify()
      }
      return
    }
    const list = duplicate
      ? clipSelection(this.song, this.selected).map((item) => ({ clip: item.clip, trackId: item.track.id }))
      : this.clipboard.parts
    if (!list.length) return
    let start = Infinity,
      end = 0
    for (const { clip } of list) {
      start = Math.min(start, clip.start)
      end = Math.max(end, clip.start + clip.length)
    }
    const delta = (duplicate ? end : this.cursor()) - start
    const ids: string[] = []
    this.edit(linked ? 'Duplicate linked clips' : duplicate ? 'Duplicate clips' : 'Paste clips', (s) => {
      const clips = linked
        ? new Map(
            clipSelection(
              s,
              list.map((i) => i.clip.id),
            ).map((item) => [item.clip.id, item.clip]),
          )
        : undefined
      const channels = new Map(s.tracks.map((t) => [t.id, t]))
      const takes = new Map<string, string>()
      for (const item of list) {
        const t =
          !duplicate &&
          list.length === 1 &&
          this.track?.kind === (item.clip.kind === 'audio' ? 'audio' : 'instrument')
            ? channels.get(this.trackId)
            : channels.get(item.trackId)
        if (!t || t.locked) throw Error('Choose available, unlocked destination tracks before pasting.')
        const c = structuredClone(item.clip)
        c.id = id()
        if (c.kind === 'audio' && c.take) {
          const key = c.take.group
          if (!takes.has(key)) takes.set(key, id())
          c.take.group = takes.get(key)!
        }
        if (linked) {
          const source = clips!.get(item.clip.id)
          if (source) source.group = c.group = c.group ?? id()
        } else delete c.group
        moveClip(c, c.start + delta, this.map)
        ids.push(c.id)
        t.clips.push(c)
      }
    })
    if (ids.length && this.project.head !== before) {
      this.selected = ids
      this.trackId = findClip(this.song, ids[0])?.track.id ?? this.trackId
      this.notify()
    }
  }
  crossfade = () => {
    let n = 0
    this.edit('Crossfade overlaps', (s) => {
      for (const t of s.tracks)
        if (!t.locked && (this.selected.length || t.id === this.trackId)) n += crossfade(t, this.selected)
    })
    if (!n) this.alert('Overlap two clips on the same track to create an equal-power crossfade.')
  }
  nudge = (frames: number) => {
    let delta = Math.round(frames)
    if (delta < 0)
      for (const item of clipSelection(this.arrangement, this.selected))
        delta = Math.max(delta, -item.clip.start)
    if (delta && this.stretches.busy && this.selected.length) {
      if (this.selectionEditable())
        void this.stretches.enqueueEdit(nudgeIntent(this.selected.slice(), delta, this.map))
      return
    }
    if (delta) this.clipEdit('Nudge clips', (c) => moveClip(c, c.start + delta, this.map))
  }
  sendDelay = (trackId = this.trackId) =>
    this.trackEdit(trackId, 'Send to shared delay', (t, s) => {
      let ret = s.tracks.find(
        (a) => a.kind === 'return' && a.effects.some((e) => e.type === 'delay') && a.id !== t.id,
      )
      if (!ret) {
        ret = newTrack('return', 'Delay', s.tracks.length)
        ret.effects.push({ ...fx('delay'), wet: 1 })
        s.tracks.push(ret)
      }
      if (!t.sends.some((a) => a.to === ret.id)) t.sends.push({ to: ret.id, pre: false, db: -12 })
    })
}
