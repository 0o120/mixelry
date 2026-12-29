import { inputBank, inputRoute, minimumInputs, type ChannelChoice } from './inputs'
import { MAX_INPUT_CHANNELS } from './engine/live'
import type { Studio } from './studio'
import type { estimateLoopback } from './calibration'
import { message, preference, remember } from './studio'
import { audioClip, cleanName, findClip, findTrack, newTrack } from './domain'
import { recordCell, type Destination } from './scenes'
import { RecordingPeaks } from './peaks'
import { decode, recording } from './media'
import type { VoiceMonitor } from './vocal/settings'
import * as store from './storage'
import { RATE, type MediaFile, type PCM } from './model'
import { placeTake, type TakePlan } from './takes'
import type { DialogueRequest } from './adr/record'

function processing(settings?: MediaTrackSettings) {
  return [
    settings?.echoCancellation && 'echo cancellation',
    settings?.autoGainControl && 'auto gain',
    settings?.noiseSuppression && 'noise suppression',
  ]
    .filter(Boolean)
    .join(', ')
}

function captureDetails(
  settings: MediaTrackSettings | undefined,
  offset: number,
  gaps: number,
  storageGaps = 0,
) {
  return {
    inputRate: String(settings?.sampleRate ?? 'unreported'),
    inputChannels: String(settings?.channelCount ?? 'unreported'),
    echoCancellation: String(settings?.echoCancellation ?? 'unreported'),
    autoGainControl: String(settings?.autoGainControl ?? 'unreported'),
    noiseSuppression: String(settings?.noiseSuppression ?? 'unreported'),
    processing: processing(settings) || 'none reported',
    gaps: String(gaps),
    storageGaps: String(storageGaps),
    placementOffset: String(offset),
  }
}

export class Capture {
  constructor(private u: Studio) {}
  armed = new Map<string, ChannelChoice>()
  requestedChannels = preference<number>('inputChannels', 2, (n) => [1, 2, 4, 6, 8].includes(n))
  device = preference('inputDevice', '')
  busId?: string
  destination?: Destination
  private dialogue?: DialogueRequest
  get dialogueLine() {
    return this.dialogue?.lineId
  }
  peaks?: RecordingPeaks
  cellStart = 0
  devices: MediaDeviceInfo[] = []
  stream?: MediaStream
  settings?: MediaTrackSettings
  monitor = false
  vocal?: VoiceMonitor
  readonly inputHolds = new Float32Array(MAX_INPUT_CHANNELS)
  private observedChannels = 0
  lastTake?: {
    frames: number
    rate: number
    channels: number
    destinations: number
    source: 'device' | 'bus'
    offset: number
    gaps: number
    storageGaps: number
    clipped: boolean
    incomplete: boolean
    writtenToBrowser: boolean
    streamed: boolean
  }
  private measured?: { route: string; reading: ReturnType<typeof estimateLoopback> }
  rememberMeasurement(reading: ReturnType<typeof estimateLoopback>) {
    this.measured = { route: this.key, reading }
  }
  get roundTrip() {
    return this.stream?.active && this.measured?.route === this.key ? this.measured.reading : undefined
  }
  observePeaks() {
    if (!this.stream?.active) return
    const d = this.u.transport.diagnostics
    if (!d.inputSteadyFrames) return
    const total = Math.min(this.inputHolds.length, d.inputChannels)
    if (this.observedChannels !== total) {
      this.inputHolds.fill(0)
      this.observedChannels = total
      this.u.notify()
    }
    for (let i = 0; i < total; i++) this.inputHolds[i] = Math.max(this.inputHolds[i], d.inputPeaks[i] ?? 0)
  }
  count = preference<number>('countIn', 0, (n) => [0, 1, 2, 3, 4, 6, 8].includes(n))
  offset = 0
  private nextOffset?: number
  calibration?: AbortController
  wired = false
  replace = false
  punch = false
  preRoll = preference<number>('preRoll', 0, (n) => n >= 0 && n <= 60000)
  postRoll = preference<number>('postRoll', 0, (n) => n >= 0 && n <= 60000)
  scheduled = false
  postRolling = false
  active = false
  starting = false
  finishing = false
  error = ''
  incomplete = false
  permissionPending = false
  private connecting = 0
  private connection?: Promise<boolean>
  private startup?: {
    controller: AbortController
    phase: 'connecting' | 'arming'
    ownsInput: boolean
    autoArm?: string
  }
  private journal?: Promise<string>
  private queued: Promise<void> = Promise.resolve()
  private queueSize = 0
  private storageWarning = ''
  private plan?: TakePlan
  private name = ''
  private interrupted = false
  reason = ''
  private takeSettings?: MediaTrackSettings
  private packetCount = 0
  private stopAfterSave = false
  private spaceWarned = false
  get recoveryLimited() {
    return !!this.storageWarning
  }
  get busy() {
    return this.starting || this.active || this.finishing || !!this.calibration
  }
  get key() {
    const ctx = this.u.transport.context as (AudioContext & { sinkId?: string }) | null
    return (
      'inputOffset:v2:' +
      JSON.stringify([
        this.settings?.deviceId || this.device || 'default',
        ctx?.sinkId || 'default',
        ctx?.sampleRate ?? 48000,
        this.settings?.sampleRate ?? 0,
        this.u.latencyMode,
        this.requestedChannels,
      ])
    )
  }
  setOffset(n: number) {
    if (!Number.isInteger(n) || Math.abs(n) > RATE || this.busy) return
    this.offset = n
    if (this.stream?.active) remember(this.key, n)
    else this.nextOffset = n
    this.u.notify()
  }
  refreshOffset() {
    this.calibration?.abort()
    this.nextOffset = undefined
    this.offset = this.stream?.active
      ? preference<number>(this.key, 0, (n) => Number.isInteger(n) && Math.abs(n) <= RATE)
      : 0
    this.u.notify()
  }
  get channels() {
    if (this.busId) return 2
    const d = this.u.transport.diagnostics
    const observed = this.stream?.active && d.inputSteadyFrames > 0 ? d.inputChannels : 0
    return Math.min(MAX_INPUT_CHANNELS, observed || 1)
  }
  get processing() {
    return processing(this.settings)
  }
  async list() {
    const devices = await navigator.mediaDevices?.enumerateDevices()
    this.devices = (devices ?? []).filter((d) => d.kind === 'audioinput' && d.deviceId)
    this.u.notify()
  }
  connect() {
    if (this.connection) return this.connection
    const pending = this.acquire().finally(() => {
      if (this.connection === pending) this.connection = undefined
    })
    this.connection = pending
    return pending
  }
  private async acquire() {
    if (this.busId) {
      try {
        await this.u.transport.resume()
        return true
      } catch (e) {
        this.error = message(e)
        this.u.open('input')
        return false
      }
    }
    if (this.stream?.active) return true
    if (this.permissionPending) return false
    const token = ++this.connecting
    this.error = ''
    this.permissionPending = true
    this.u.notify()
    try {
      if (!navigator.mediaDevices?.getUserMedia)
        throw Error('Microphone capture needs HTTPS and browser support. Import a dry recording instead.')
      await this.u.transport.resume()
      if (token !== this.connecting) return false
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          autoGainControl: false,
          noiseSuppression: false,
          channelCount: { ideal: this.requestedChannels },
          ...(this.device ? { deviceId: { exact: this.device } } : {}),
        },
        video: false,
      })
      if (token !== this.connecting) {
        stream.getTracks().forEach((t) => t.stop())
        return false
      }
      this.stream = stream
      const input = stream.getAudioTracks()[0]
      this.settings = input.getSettings()
      const advance = this.nextOffset
      this.nextOffset = undefined
      if (advance !== undefined) {
        this.offset = advance
        remember(this.key, advance)
      } else this.offset = preference<number>(this.key, 0, (n) => Number.isInteger(n) && Math.abs(n) <= RATE)
      input.onended = () => {
        if (token !== this.connecting) return
        this.interrupted = true
        this.reason = 'Input device disconnected.'
        this.error = 'Input disconnected. Reconnect the device or choose another input.'
        if (this.active) void this.finish()
        this.release()
        this.u.warn(this.error)
      }
      input.onmute = () => {
        if (token !== this.connecting || input.readyState !== 'live') return
        this.calibration?.abort()
        if (this.active) {
          this.interrupted = true
          this.reason = 'The browser muted the input. Inspect the take for silence.'
          this.u.warn(this.reason)
        }
      }
      await this.u.transport.input(stream, false)
      if (token !== this.connecting) {
        if (!this.stream) await this.u.transport.input(null, false)
        return false
      }
      await this.list().catch(() =>
        this.u.warn('Connected to the active input. This browser did not list the other devices.'),
      )
      return token === this.connecting
    } catch (e) {
      if (token === this.connecting) {
        this.release()
        this.error =
          (e as Error).name === 'NotAllowedError'
            ? 'Microphone permission was denied. Allow access for this site and retry, or import an audio file.'
            : (e as Error).name === 'NotSupportedError'
              ? 'This browser cannot capture microphone input. Use a full desktop browser, record an internal channel or import a dry recording.'
              : message(e)
        this.u.open('input')
      }
      return false
    } finally {
      if (token === this.connecting) this.permissionPending = false
      this.u.notify()
    }
  }
  release() {
    this.calibration?.abort()
    this.wired = false
    this.offset = 0
    this.connecting++
    this.connection = undefined
    this.permissionPending = false
    this.stream?.getTracks().forEach((t) => {
      t.onended = t.onmute = null
      t.stop()
    })
    this.stream = undefined
    this.observedChannels = 0
    this.measured = undefined
    this.inputHolds.fill(0)
    this.monitor = false
    this.vocal = undefined
    this.settings = undefined
    void this.u.transport.input(null, false).catch(this.u.warn)
  }
  toggle = async (trackId: string) => {
    if (this.busy || !this.u.writable()) return
    const t = findTrack(this.u.song, trackId)
    if (t?.kind !== 'audio' || t.locked) return
    if (trackId === this.busId) return this.u.warn('Choose a different audio track to receive this channel.')
    if (this.armed.has(trackId)) {
      this.armed.delete(trackId)
      if (!this.armed.size) this.release()
    } else {
      this.armed.set(trackId, undefined)
      this.u.select(trackId)
      await this.connect()
    }
    this.u.notify()
  }
  reconcile() {
    if (this.busy) return
    if (this.busId && !findTrack(this.u.song, this.busId)) this.busId = undefined
    for (const key of this.armed.keys()) {
      const t = findTrack(this.u.song, key)
      if (!t || t.locked) this.armed.delete(key)
    }
    if (!this.armed.size && this.stream) this.release()
  }
  disarmAll() {
    if (this.busy) return
    this.armed.clear()
    this.busId = undefined
    if (this.stream || this.permissionPending) this.release()
    this.u.notify()
  }
  chooseBus(value: string) {
    if (this.busy) return
    this.release()
    this.busId = value || undefined
    for (const key of this.armed.keys()) this.armed.set(key, undefined)
    this.error = ''
    this.armed.delete(value)
    if (!value && this.armed.size) void this.connect()
    this.u.notify()
  }
  mapBank(mode: 'mono' | 'stereo') {
    const u = this.u
    if (this.busy || !this.stream?.active || !u.writable() || !u.transport.diagnostics.inputSteadyFrames)
      return
    const routes = inputBank(this.channels, mode)
    const assigned = u.song.tracks
      .filter((t) => this.armed.has(t.id) && !t.locked && t.kind === 'audio')
      .map((t) => t.id)
    if (assigned.length > routes.length)
      return u.warn('Disarm the extra destinations before remapping this input.')
    if (assigned.length < routes.length)
      u.edit('Add input tracks', (s) => {
        for (let i = assigned.length; i < routes.length; i++) {
          const route = routes[i]
          const label =
            route === undefined
              ? '1–2'
              : Array.isArray(route)
                ? route[0] + 1 + '–' + (route[1] + 1)
                : String(route + 1)
          const t = newTrack('audio', 'Input ' + label, s.tracks.length)
          s.tracks.push(t)
          assigned.push(t.id)
        }
      })
    this.armed.clear()
    assigned.forEach((key, i) => {
      if (findTrack(u.song, key)) this.armed.set(key, routes[i])
    })
    u.notify()
  }
  async requestChannels(count: number) {
    if (this.busy || this.busId || ![1, 2, 4, 6, 8].includes(count)) return
    const reconnect = this.stream?.active || this.armed.size > 0
    this.release()
    this.nextOffset = undefined
    this.requestedChannels = count
    remember('inputChannels', count)
    for (const key of this.armed.keys()) this.armed.set(key, undefined)
    this.u.notify()
    if (reconnect) await this.connect()
  }
  async changeDevice(value: string) {
    if (this.busy) return
    this.release()
    for (const key of this.armed.keys()) this.armed.set(key, undefined)
    this.nextOffset = undefined
    this.device = value
    remember('inputDevice', value)
    if (this.armed.size) await this.connect()
    this.u.notify()
  }
  enableMonitor(value: boolean, voice?: VoiceMonitor) {
    if (!this.stream || (value && (this.calibration || this.wired))) return
    if (
      value &&
      voice &&
      (!Number.isInteger(voice.channel) || voice.channel < -1 || voice.channel >= this.channels)
    ) {
      this.u.warn('Choose a connected input for vocal monitoring.')
      return
    }
    this.monitor = value
    this.vocal = value ? voice : undefined
    this.u.transport.monitor(value, this.vocal)
    this.u.notify()
  }
  private async checkSpace(plan: TakePlan) {
    if (this.spaceWarned) return
    const { usage, quota } = await store.spaceInfo()
    if (!quota || this.plan !== plan || !this.busy || this.storageWarning) return
    // The numbered PCM journal and the final lossless source briefly coexist.
    const perSecond = 8 * this.channels * (this.u.transport.context?.sampleRate ?? 48000)
    if (quota - usage < perSecond * 120) {
      this.spaceWarned = true
      this.u.warn(
        'Low browser storage. The take and its final file may exceed available space. Stop soon and save a portable copy.',
      )
    }
  }
  private write = (pcm: PCM, offset: number) => {
    this.peaks?.feed(pcm, offset)
    if (this.storageWarning) return
    const plan = this.plan!
    if (this.packetCount++ % 64 === 0) void this.checkSpace(plan).catch(() => undefined)
    if (!this.journal) {
      const { offset, routes, loop, punch } = plan
      this.journal = store.beginTake({
        projectId: this.u.project.id,
        trackId: plan.routes[0].id,
        start: plan.start,
        rate: pcm.rate,
        channels: pcm.channels.length,
        name: this.name,
        settings: this.takeSettings,
        placement: { offset, routes, loop, punch },
      })
    }
    if (this.queueSize >= 32) {
      this.failedJournal('The recording disk queue filled.')
      return
    }
    const journal = this.journal
    this.queueSize++
    this.queued = this.queued
      .then(async () => {
        const key = await journal
        // Never acknowledge past a failed write. The transport retains the
        // contiguous suffix, which can still complete the take in this tab.
        if (this.storageWarning) return
        await store.appendTake(key, offset, pcm.channels)
        this.u.transport.confirmWrite(offset + pcm.channels[0].length)
      })
      .catch((e) => this.failedJournal(message(e)))
      .finally(() => this.queueSize--)
  }
  private failedJournal(e: string) {
    if (!this.storageWarning) this.u.warn('Take recovery is incomplete. Stop and save a portable copy. ' + e)
    this.storageWarning = e
  }
  async beginCell(target: Destination, at: number) {
    this.destination = target
    this.cellStart = at
    try {
      await this.toggleRecord()
    } finally {
      if (!this.active && this.destination === target) this.destination = undefined
    }
  }
  /** A line uses the dry, journalled punch path. The monitor graph and
   * destination are temporary, independent of armed tracks and loop setup. */
  async beginDialogue(request: DialogueRequest) {
    if (this.busy || this.destination || this.dialogue || this.u.panel !== 'adr') return
    this.dialogue = request
    try {
      await this.toggleRecord()
    } finally {
      if (!this.active && !this.finishing && this.dialogue === request) this.endDialogue()
    }
  }
  private endDialogue() {
    if (!this.dialogue) return
    this.dialogue = undefined
    this.u.transport.update(this.u.song, this.u.sources)
    this.u.transport.click(this.u.click)
    if (!this.armed.size && this.stream) this.release()
    this.u.notify()
  }
  /** Cancel permission/clock preparation immediately. If the worklet already
   * accepted the start, finish its real buffer instead of discarding PCM. */
  cancelStart = () => {
    const start = this.startup
    if (!start || !this.starting || this.active) return
    start.controller.abort()
    if (start.phase === 'connecting') {
      this.startup = undefined
      this.starting = false
      if (start.ownsInput) this.release()
      if (start.autoArm) this.armed.delete(start.autoArm)
      this.destination = undefined
      this.endDialogue()
    }
    this.u.alert('Recording start cancelled.')
  }
  toggleRecord = async () => {
    const u = this.u
    if (this.active) return this.finish()
    if (this.starting) return this.cancelStart()
    if (u.stretches.busy) return u.alert('Finish or cancel the stretch before recording audio.')
    if (this.busy || u.job || u.midi.recording || u.live.midi || !u.writable()) return
    const cell = this.destination
    const dialogue = this.dialogue
    if (u.playing && !cell) u.stop()
    let autoArm: string | undefined
    if (!this.armed.size && !cell && !dialogue) {
      const t = !this.busId && u.track?.kind === 'audio' && !u.track.locked ? u.track.id : u.addTrack('audio')
      if (!t) return
      this.armed.set(t, undefined)
      autoArm = t
    }
    const startup: NonNullable<Capture['startup']> = {
      controller: new AbortController(),
      phase: 'connecting',
      ownsInput: !this.busId && !this.stream,
      autoArm,
    }
    this.startup = startup
    const { signal } = startup.controller
    u.paused = false
    this.starting = true
    u.notify()
    try {
      if (!(await this.connect()) || signal.aborted) return
      if (!this.armed.size && !cell && !dialogue) return
      if (!cell && !dialogue && this.punch && !u.range)
        throw Error('Select a time range for punch recording first.')
      if (!cell && !dialogue && this.punch && u.song.loopEnabled)
        throw Error(
          'Turn off the arrangement loop before punch recording, or record loop takes with Punch off.',
        )
      const loop = !dialogue && !cell && u.song.loopEnabled ? { ...u.song.loop } : undefined
      const punch = dialogue?.punch ?? (!cell && this.punch ? u.range : undefined)
      if (loop && loop.end - loop.start < 480) throw Error('Set a recording loop of at least 10 ms.')
      if (punch && punch.end - punch.start < 480) throw Error('Choose at least 10 ms for punch recording.')
      this.plan = {
        start: cell
          ? this.cellStart
          : punch
            ? Math.max(0, punch.start + (this.busId ? 0 : Math.min(0, this.offset)))
            : loop && u.position >= loop.end
              ? loop.start
              : u.position,
        routes: dialogue
          ? [dialogue.route]
          : cell
            ? [inputRoute(cell.trackId, this.armed.get(cell.trackId))]
            : [...this.armed].map(([id, choice]) => inputRoute(id, choice)),
        loop,
        offset: this.busId || cell ? 0 : this.offset,
        punch,
        replace: !dialogue && !cell && this.replace,
      }
      if (dialogue) {
        if (dialogue.punch.start + this.plan.offset < 0)
          throw Error(
            'This input correction needs audio before project zero. Reduce the correction or choose a later cue.',
          )
        await dialogue.beforeRoll(signal, dialogue.punch.start)
        if (signal.aborted || u.panel !== 'adr') return
        u.transport.update(dialogue.monitor, u.sources)
        u.transport.click(false)
      }
      this.name =
        dialogue?.filename ??
        cleanName('Take ' + (u.project.revisions.filter((r) => r.label === 'Record take').length + 1)) +
          '.wav'
      this.interrupted = this.incomplete = false
      this.reason = ''
      const { deviceId: _deviceId, groupId: _groupId, ...settings } = this.settings ?? {}
      this.takeSettings = this.busId
        ? { channelCount: 2, sampleRate: u.transport.context?.sampleRate }
        : settings
      this.spaceWarned = false
      this.packetCount = 0
      this.storageWarning = ''
      this.journal = undefined
      this.queued = Promise.resolve()
      this.peaks = new RecordingPeaks(this.plan.start, this.plan.loop)
      u.transport.onchunk = this.write
      u.transport.oncapturestop = (reason) => {
        this.interrupted = true
        this.reason = reason
        u.warn(reason)
        if (this.starting && !this.active) this.startup?.controller.abort()
        else void this.finish()
      }
      if (!dialogue) u.open()
      startup.phase = 'arming'
      await u.transport.record(this.plan.start, cell || dialogue ? 0 : this.count, {
        signal,
        requiredChannels: minimumInputs(this.plan.routes),
        quantized: !!cell,
        preRoll: dialogue
          ? Math.max(0, dialogue.preRoll - (dialogue.punch.start - this.plan.start))
          : punch
            ? Math.round(this.preRoll * 48)
            : undefined,
        busId: this.busId,
        journalThreshold: 60 * (u.transport.context?.sampleRate ?? 48000),
      })
      this.active = true
      if (signal.aborted) {
        await this.finish()
        return
      }
      if (punch) void this.finish(punch.end + Math.max(0, this.plan.offset), true)
    } catch (e) {
      if (!signal.aborted) u.warn(e)
    } finally {
      if (this.startup === startup) {
        this.startup = undefined
        this.starting = false
        if (!this.active && !this.finishing) this.peaks = undefined
        if (signal.aborted) {
          if (startup.ownsInput) this.release()
          if (autoArm) this.armed.delete(autoArm)
        }
        u.notify()
      }
    }
  }
  private place(file: MediaFile, plan: TakePlan) {
    const u = this.u
    if (this.destination) {
      const before = u.project.head
      const target = this.destination
      u.edit(
        'Record audio cell',
        (s) => {
          const clip = audioClip(file.asset, plan.start)
          clip.channel = plan.routes[0].channel
          clip.channelRight = plan.routes[0].channelRight
          recordCell(s, target, clip)
        },
        [file],
      )
      if (before === u.project.head)
        throw Error('The cell could not be filled. Recovery is available in Projects.')
      return
    }
    let first = ''
    const dialogue = this.dialogue
    u.edit(
      dialogue ? 'Record dialogue take' : 'Record take',
      (s) => {
        first = dialogue
          ? dialogue.place(s, file.asset, plan).id
          : placeTake(s, file.asset, plan, u.project.assets)[0]?.id
      },
      [file],
    )
    const entry = findClip(u.song, first)
    if (entry) {
      u.select(entry.track.id, first)
      if (entry.clip.kind === 'audio' && entry.clip.take) u.dock = 'edit'
    }
    if (!entry) throw Error('Could not place this take. Open recovery from the project menu.')
  }
  stopCell = () => {
    if (this.active) {
      void this.finish().then(() => this.u.stop())
      return
    }
    if (!this.finishing) return
    // The live transport may outlast the captured input while the take is
    // being published. Never send a second finish to a drained worklet.
    this.stopAfterSave = true
    if (this.u.transport.recording) void this.u.transport.finish().catch(this.u.warn)
    else this.u.transport.stop()
  }
  finish = async (at?: number, automatic = false) => {
    const u = this.u
    if (this.scheduled) {
      u.transport.cancelStop()
      if (u.transport.recording) await u.transport.finish().catch(u.warn)
      u.transport.stop()
      return
    }
    if (!this.active || this.finishing) return
    this.scheduled = automatic
    this.finishing = !automatic
    this.active = automatic
    u.notify()
    try {
      const take = u.transport.finish(at)
      const stop =
        automatic && at !== undefined
          ? u.transport.scheduleStop(at + (this.dialogue ? 0 : Math.round(this.postRoll * 48))).catch((e) => {
              if ((e as Error).name !== 'AbortError') {
                this.interrupted = true
                u.warn(e)
              }
            })
          : undefined
      const { pcm, gaps, frames, streamed, uncommitted, interrupted } = await take
      if (interrupted) {
        this.interrupted = true
        this.reason ||= 'The audio device interrupted capture.'
      }
      this.active = false
      this.finishing = true
      if (automatic) {
        this.postRolling = true
        u.notify()
        if (!this.interrupted) await stop
        this.postRolling = false
        u.transport.stop()
        this.scheduled = false
      }
      await this.queued
      if (!frames) {
        if (this.interrupted || gaps) {
          this.incomplete = true
          u.warn('Recording interrupted before any input reached the project. Check the device and retry.')
        } else u.alert('Stopped before recording began.')
        return
      }
      const durable =
        streamed && this.journal
          ? await store.finalizeTake(await this.journal, { frames, blocks: uncommitted ?? [] })
          : null
      const f = durable ? await decode(durable.blob, this.name) : await recording(pcm, this.name)
      this.incomplete = !!gaps || this.interrupted || !!durable?.info.gaps || f.asset.frames !== frames
      f.asset = {
        ...f.asset,
        incomplete: this.incomplete,
        metadata: {
          ...captureDetails(this.takeSettings, this.plan!.offset, gaps, durable?.info.gaps),
          deliveredChannels: String(f.asset.channels),
          fullScale: String(!!this.peaks?.clipped),
          path: this.busId ? 'Internal · post-fader' : 'Device',
          ...(this.reason ? { interruption: this.reason } : {}),
        },
      }
      this.place(f, this.plan!)
      if (!this.destination) u.position = this.plan!.start
      const saved = await u.files.flush()
      this.lastTake = {
        frames: f.asset.frames,
        rate: f.asset.rate,
        channels: f.asset.channels,
        destinations: this.plan!.routes.length,
        source: this.busId ? 'bus' : 'device',
        offset: this.plan!.offset,
        gaps,
        storageGaps: durable?.info.gaps ?? 0,
        clipped: !!this.peaks?.clipped,
        incomplete: this.incomplete,
        writtenToBrowser: saved,
        streamed,
      }
      const takeId = this.journal ? await this.journal.catch(() => undefined) : undefined
      if (saved && takeId) {
        try {
          await store.discardTake(takeId)
        } catch (e) {
          u.warn('Take saved. A recovery copy remains. ' + message(e))
          await u.files.refresh()
          return
        }
      }
      if (!saved || u.files.takes.length) await u.files.refresh()
      if (this.incomplete)
        u.warn(
          'Recording incomplete · ' +
            (this.reason ? this.reason + ' ' : '') +
            (gaps ? gaps + ' missing input frames. ' : '') +
            (durable?.info.gaps ? durable.info.gaps + ' missing stored frames. ' : '') +
            (f.asset.frames !== frames ? 'Final length differs from the worklet count. ' : '') +
            (saved ? 'Available audio was saved.' : 'Download a portable copy now.'),
        )
      else if (saved)
        u.alert(
          'Take saved · ' +
            f.asset.frames.toLocaleString() +
            ' frames' +
            (this.lastTake.clipped ? ' · Full scale reached. Check the input level.' : ''),
          this.lastTake.clipped,
        )
    } catch (e) {
      this.incomplete = true
      u.warn('Recording incomplete. ' + message(e))
      await u.files.refresh()
    } finally {
      this.finishing = this.active = this.scheduled = this.postRolling = false
      this.peaks = undefined
      if (this.destination && !this.armed.size && this.stream) this.release()
      this.destination = undefined
      this.endDialogue()
      if (this.stopAfterSave) {
        this.stopAfterSave = false
        u.stop()
      }
      u.notify()
    }
  }
  recover = (key: string) =>
    this.u.work('Recover take', async (job) => {
      const { info, blob } = await store.finalizeTake(key)
      const f = await decode(blob, info.name, job)
      job.signal?.throwIfAborted()
      const placement = info.placement ?? { offset: 0, routes: [{ id: info.trackId }] }
      f.asset = {
        ...f.asset,
        incomplete: true,
        metadata: {
          ...captureDetails(info.settings, placement.offset, info.gaps, info.gaps),
          deliveredChannels: String(f.asset.channels),
        },
      }
      this.place(f, { ...placement, start: info.start, replace: false })
      if ((await this.u.files.flush()) && info.projectId === this.u.project.id) await store.discardTake(key)
      await this.u.files.refresh()
      this.u.open()
      this.u.alert(
        'Recovered ' + info.frames + ' frames · inspect the end and ' + info.gaps + ' missing frames.',
      )
    })
}
