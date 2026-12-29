import { RATE, type Cell, type Clip, type LiveSet, type Scene, type Song } from './model'
import {
  boundary,
  assignPad,
  padMap,
  launchable,
  liveAt,
  type LiveInterval,
  cellFrom,
  emptySet,
  groupedLaunch,
  recordCell,
  renderOverrides,
  setCell,
  type Cue,
  type Destination,
  type Sync,
} from './scenes'
import { findTrack } from './domain'
import type { MidiTake, InputMessage } from './controller'
import { preference, type Studio } from './studio'
import { SceneLog } from './scene-log'

type MidiSlot = { target: Destination; take: MidiTake; start: number; end?: number }
export class Launcher {
  quantize = preference<Sync>('launchGrid', 'bar', (v) => ['beat', 'bar', 'free', 'two'].includes(v))
  active = new Map<string, Cue>()
  queued?: { frame: number; cues: Cue[] }
  capturing = false
  history: Cue[] = []
  private resolution = new SceneLog()
  pendingPrint = false
  private logProject = ''
  setKey = ''
  sceneKey = ''
  chosenTrack = ''
  midi?: MidiSlot
  preparing?: { target: Destination; release: boolean }
  private until = 0
  private intervals = new Map<string, LiveInterval[]>()
  playingCell(track: string, frame = this.u.cursor()) {
    return liveAt(this.intervals.get(track), frame)
  }
  override(trackId: string, sceneId?: string) {
    const u = this.u
    const now = u.transport.renderFrame(),
      decision = this.playingCell(trackId, now)?.next
    if (!decision || this.queued || !u.transport.playing)
      return u.warn('Select an active follow boundary before overriding.')
    if (decision.frame < now + RATE * 0.075)
      return u.warn('This transition is already due. Launch manually on the next grid.')
    if (decision.frame >= this.until)
      return u.warn(
        'The next follow is outside the current playback window. Try again closer to the transition.',
      )
    const set = u.song.liveSets?.find((v) => v.id === decision.set)
    const target = set?.scenes.find((v) => v.id === sceneId)
    if (sceneId && !target) return u.warn('Choose a scene still present in this set.')
    const cues: Cue[] = []
    for (const key of this.active.keys()) {
      const pending = this.playingCell(key, now)?.next
      if (
        !pending ||
        pending.frame !== decision.frame ||
        pending.origin !== decision.origin ||
        pending.set !== decision.set
      )
        continue
      if (!launchable(u.song, key))
        return u.warn('Keep the playing tracks visible and unlocked before overriding.')
      const cell = target?.cells.find((v) => v.trackId === key)
      if (sceneId && !cell)
        return u.warn('The selected scene has an empty cell on ' + findTrack(u.song, key)!.name + '.')
      cues.push({ trackId: key, frame: decision.frame, cell })
    }
    return this.launch(cues, decision.frame, true)
  }
  private timer = 0
  private token = 0
  private started = false
  private starting = 0
  private gates = new Map<string, Cell>()
  private pads = new Set<string>()
  private bindings?: { set: LiveSet; index: ReturnType<typeof padMap> }
  learning?: 'cell' | 'scene'
  private targetId?: string
  private midiTimer = 0
  constructor(private u: Studio) {}
  get open() {
    return this.started || !!this.queued || !!this.midi || !!this.u.capture.destination
  }
  get recording() {
    return !!this.preparing || !!this.midi || !!this.u.capture.destination
  }
  get liveSet() {
    return this.u.song.liveSets?.find((s) => s.id === this.setKey) ?? this.u.song.liveSets?.[0]
  }
  get scene() {
    return this.liveSet?.scenes.find((s) => s.id === this.sceneKey) ?? this.liveSet?.scenes[0]
  }
  get cell() {
    return this.scene?.cells.find((c) => c.trackId === this.chosenTrack)
  }
  select(scene: Scene, trackId: string) {
    if (this.sceneKey !== scene.id || this.chosenTrack !== trackId) this.learning = undefined
    this.sceneKey = scene.id
    this.chosenTrack = trackId
    this.u.notify()
  }
  edit(label: string, fn: (set: LiveSet, scene: Scene, cell?: Cell) => void) {
    const setId = this.liveSet?.id,
      sceneId = this.scene?.id
    this.u.edit(label, (s) => {
      const set = s.liveSets?.find((item) => item.id === setId)
      const scene = set?.scenes.find((item) => item.id === sceneId)
      if (!set || !scene) return
      fn(
        set,
        scene,
        scene.cells.find((c) => c.trackId === this.chosenTrack),
      )
    })
  }
  addSet = () => {
    this.learning = undefined
    const set = emptySet(this.u.song.liveSets?.length ?? 0)
    this.u.edit('New performance set', (s) => {
      ;(s.liveSets ??= []).push(set)
    })
    this.setKey = set.id
    this.sceneKey = set.scenes[0].id
    this.u.notify()
  }
  put(scene: Scene, trackId: string, clip: Clip, overdub = false) {
    const t = findTrack(this.u.song, trackId)
    if (!t || !launchable(this.u.song, trackId)) return
    this.u.run(() => {
      const slot = cellFrom(t, clip)
      this.select(scene, trackId)
      this.edit('Fill cell', (_, sc, prior) => {
        if (overdub && prior) prior.clips.push(slot.clips[0])
        else setCell(sc, slot)
      })
    })
  }
  plan(song: Song) {
    if (this.logProject && this.logProject !== this.u.project.id) {
      this.history = []
      this.resolution = new SceneLog()
      this.pendingPrint = this.capturing = false
      this.logProject = ''
    }
    if (!this.open) return song
    if (this.queued) {
      this.cancel(false)
      this.u.alert('Queued launch cancelled after the edit.')
      if (!this.open) return song
    }
    const seen = new Map(
      song.liveSets?.flatMap((s) => s.scenes.flatMap((sc) => sc.cells.map((c) => [c.id, c] as const))),
    )
    for (const [key, v] of this.active) {
      if (!launchable(song, key)) {
        this.active.delete(key)
        continue
      }
      if (v.cell) {
        const cell = seen.get(v.cell.id)
        if (!cell || cell.trackId !== key) this.active.set(key, { frame: v.frame, trackId: key })
        else this.active.set(key, { ...v, cell })
      }
    }
    return this.compile(song, this.active, this.u.cursor())
  }
  private compile(s: Song, active: Map<string, Cue>, frame: number) {
    const result = renderOverrides(s, active, frame, this.u.project.assets)
    if (this.capturing) this.resolution.confirm(frame, result.song, active)
    this.until = result.until
    this.intervals = result.intervals
    return result.song
  }
  private start() {
    this.u.paused = false
    this.started = true
    this.u.transport.continuous(true)
    if (this.timer) return
    this.timer = window.setInterval(() => {
      if (!this.u.transport.playing || this.queued) return
      const frame = this.u.cursor()
      if (frame + RATE * 12 < this.until) return
      try {
        // Begin the next window at a known scene entry. Never traverse
        // a long performance again from its first launch. Preserve the
        // unrounded musical origin as well as the original gate owner.
        const cells = new Map(
          this.u.song.liveSets?.flatMap((s) =>
            s.scenes.flatMap((sc) => sc.cells.map((c) => [c.id, c] as const)),
          ),
        )
        for (const [track, cue] of this.active) {
          const row = this.playingCell(track, frame - RATE)
          if (!row || row.first === undefined || row.first <= cue.frame) continue
          const cell = cells.get(row.cellId)
          this.active.set(track, {
            ...cue,
            frame: row.first,
            tick: row.tick,
            cell,
            gateId: cue.gateId ?? cue.cell?.id,
          })
        }
        const plan = this.compile(this.u.song, this.active, frame)
        this.u.transport.update(plan, this.u.sources)
      } catch (e) {
        this.u.warn(e)
        this.u.stop()
      }
    }, 500)
  }
  next(lead = RATE * 0.12) {
    return boundary(this.u.song, this.u.transport.renderFrame(), this.quantize, Math.round(lead))
  }
  async startContinuous() {
    if (this.u.audition) throw Error('End version preview before entering performance mode.')
    if (!this.started) {
      this.start()
      this.u.transport.update(this.plan(this.u.song), this.u.sources)
    }
    if (!this.u.transport.playing) await this.u.transport.play(this.u.position, { continuous: true })
    this.u.notify()
  }
  launch = (cues: Cue[], reserved?: number, strict = false): Promise<void> =>
    this.u.run(async () => {
      const u = this.u
      if (!cues.length) return
      if (cues.some((c) => c.cell && (!launchable(u.song, c.trackId) || c.cell.trackId !== c.trackId)))
        throw Error('Choose available, visible and unlocked performance tracks.')
      if (u.stretches.busy) throw Error('Finish the stretch before launching a scene.')
      if (u.audition || (u.capture.busy && !u.capture.destination) || u.midi.recording)
        throw Error('Finish the current comparison or recording before launching.')
      if (!this.started && u.song.loopEnabled) u.alert('The arrangement loop is paused during live playback.')
      // A second press while the graph is cold replaces its uncommitted
      // start intent. A release must be able to cancel that intent too.
      const running = !this.starting && u.transport.playing
      if (
        strict &&
        (!running || reserved === undefined || reserved <= u.transport.renderFrame() + 0.05 * RATE)
      )
        throw Error('The follow boundary has passed.')
      const pending = !running ? u.pendingPlay : undefined
      if (!this.started && running) {
        this.start()
        u.transport.update(this.plan(u.song), u.sources)
      }
      const target = running
        ? reserved !== undefined && reserved > u.transport.renderFrame() + 0.05 * RATE
          ? reserved
          : this.next()
        : boundary(u.song, u.position, this.quantize, pending ? Math.round(RATE * 0.12) : 0)
      const at =
        running &&
        this.queued &&
        this.queued.frame - target <= 0.05 * RATE &&
        this.queued.frame >= u.cursor() + 0.075 * RATE
          ? this.queued.frame
          : target
      const current = this.queued?.frame === at ? this.queued.cues : []
      const seed = current[0]?.seed ?? cues[0]?.seed ?? Math.floor(Math.random() * 4294967296)
      const merged = [
        ...current.filter((cue) => !cues.some((item) => item.trackId === cue.trackId)),
        ...cues.map((c) => ({ ...c, frame: at, seed: c.seed ?? seed })),
      ]
      // Play requested the arrangement clock before this pad. Keep its
      // future grid boundary while the worklet starts. New hits and releases
      // replace this intent and never create a second playback request.
      if (pending) {
        const token = ++this.token
        const generation = u.playGeneration
        this.queued = { frame: at, cues: merged }
        u.notify()
        try {
          await pending
        } catch {
          // Studio.play reports the audio setup error once.
          return
        } finally {
          if (token === this.token) {
            this.queued = undefined
            u.notify()
          }
        }
        if (token === this.token && generation === u.playGeneration && u.transport.playing)
          await this.launch(merged, at)
        return
      }
      const next = new Map(this.active)
      for (const cue of merged) {
        if (cue.release) next.delete(cue.trackId)
        else next.set(cue.trackId, cue)
      }
      // A queued scene does not become the active display until the audio
      // engine confirms its boundary. Cancellation retains the previous plan.
      const result = renderOverrides(u.song, next, at, u.project.assets)
      const plan = result.song
      const token = ++this.token
      this.queued = { frame: at, cues: merged }
      u.notify()
      try {
        if (running) {
          await u.transport.schedule(plan, u.sources, at)
        } else {
          if (this.starting) u.transport.stop()
          this.starting = token
          u.transport.update(plan, u.sources)
          await u.transport.play(at, { continuous: true })
        }
        if (token !== this.token) return
        this.start()
        this.active = next
        this.until = result.until
        this.intervals = result.intervals
        if (this.capturing) {
          this.history.push(...merged)
          this.resolution.confirm(at, result.song, next)
        }
        this.queued = undefined
        if (!this.active.size && !this.recording && !this.capturing) this.reset()
        u.notify()
      } catch (e) {
        if (token === this.token) {
          this.queued = undefined
          if (!this.active.size && !this.capturing) this.reset()
        }
        if ((e as Error).name !== 'AbortError') throw e
      } finally {
        if (this.starting === token) this.starting = 0
        u.notify()
      }
    })
  sceneLaunch(scene: Scene) {
    return this.launch(groupedLaunch(this.u.song, scene, 0))
  }
  hit(cell: Cell) {
    const running = this.playingCell(cell.trackId)?.cellId === cell.id
    return this.launch([
      { trackId: cell.trackId, cell: running && cell.mode === 'toggle' ? undefined : cell, frame: 0 },
    ])
  }
  silence(trackId: string) {
    return this.launch([{ trackId, frame: 0 }])
  }
  cancel(restore = true) {
    ++this.token
    this.queued = undefined
    this.u.transport.cancelSchedule()
    if (this.starting) {
      this.starting = 0
      this.u.transport.stop()
      this.u.transport.continuous(false)
      if (restore) this.u.transport.update(this.u.song, this.u.sources)
    }
    this.u.notify()
  }
  pressGate(key: string, cell: Cell) {
    if (this.gates.has(key)) return
    const already = [...this.gates.values()].some((c) => c.id === cell.id)
    this.gates.set(key, cell)
    if (!already) void this.hit(cell)
  }
  releaseGate(key: string) {
    const cell = this.gates.get(key)
    if (!cell) return
    this.gates.delete(key)
    if ([...this.gates.values()].some((c) => c.id === cell.id)) return
    const current = this.active.get(cell.trackId)
    const was = (current?.gateId ?? current?.cell?.id) === cell.id
    const queued = this.queued
    const replacing = queued?.cues.find((c) => c.trackId === cell.trackId)
    if (queued && replacing) {
      if (replacing.cell?.id !== cell.id) return
      const remaining = queued.cues.filter((c) => c.trackId !== cell.trackId)
      if (was) remaining.push({ trackId: cell.trackId, frame: queued.frame })
      this.cancel()
      if (remaining.length) void this.launch(remaining, queued.frame)
    } else if (was) void this.silence(cell.trackId)
  }
  releaseControls() {
    for (const key of this.gates.keys()) if (!key.startsWith('midi:')) this.releaseGate(key)
  }
  releasePads() {
    this.learning = undefined
    for (const k of this.gates.keys()) this.releaseGate(k)
    this.pads.clear()
  }
  learn(kind: 'cell' | 'scene') {
    this.learning = this.learning === kind ? undefined : kind
    this.targetId = kind === 'cell' ? this.cell?.id : this.scene?.id
    this.u.notify()
  }
  assign(kind: 'cell' | 'scene', pitch?: number) {
    this.learning = undefined
    this.edit(kind === 'cell' ? 'Map note to cell' : 'Map note to scene', (set, scene, cell) => {
      if (kind === 'cell' && !cell) throw Error('Select a cell first.')
      assignPad(set, scene, kind === 'cell' ? cell : undefined, pitch)
    })
    this.u.notify()
  }
  returnAll() {
    const ids = new Set([...this.active.keys(), ...(this.queued?.cues ?? []).map((c) => c.trackId)])
    if (!ids.size) {
      this.reset()
      return
    }
    return this.launch([...ids].map((trackId) => ({ trackId, frame: 0, release: true })))
  }
  togglePrint() {
    if (!this.u.writable()) return
    if (this.pendingPrint) {
      this.writeResolved()
      return
    }
    if (this.capturing) this.print(this.u.cursor())
    else {
      if (this.active.size) {
        this.u.warn('Return to the arrangement, then arm launch capture before the first launch.')
        return
      }
      this.capturing = true
      this.logProject = this.u.project.id
      this.history = []
      this.resolution = new SceneLog()
    }
    this.u.notify()
  }
  discardPending() {
    if (!this.pendingPrint) return
    this.pendingPrint = false
    this.history = []
    this.resolution = new SceneLog()
    this.logProject = ''
    this.u.alert('Discarded the in-memory launch capture. Saved arrangement edits are unchanged.')
    this.u.notify()
  }
  private print(end: number) {
    this.capturing = false
    this.resolution.finish(end)
    if (!this.history.length) return
    this.writeResolved()
  }
  private writeResolved() {
    if (this.logProject !== this.u.project.id)
      return this.u.warn('The original recording project is no longer open.')
    const history = this.history
    const before = this.u.project.head
    let ids: string[] = []
    let complete = false
    this.u.edit('Capture performance', (s) => {
      ids = this.resolution.write(s, this.u.project.assets)
      complete = true
    })
    this.pendingPrint = !complete || (!!ids.length && this.u.project.head === before)
    if (!this.pendingPrint) {
      this.resolution = new SceneLog()
      this.history = []
      this.logProject = ''
    }
    if (this.u.project.head !== before) {
      this.u.selected = ids
      this.u.trackId = history[0].trackId
      this.u.alert('Wrote ' + ids.length + ' editable clips to the arrangement.')
    }
    if (this.pendingPrint)
      this.u.warn(
        'The capture is still in memory. Make every launched track visible and unlocked, then choose Retry capture before closing.',
      )
    this.u.notify()
  }
  stop(at: number) {
    this.learning = undefined
    this.gates.clear()
    this.pads.clear()
    if (this.preparing) {
      if (this.preparing.release) this.u.capture.release()
      this.preparing = undefined
      this.u.notify()
    }
    if (this.midi) this.finishMidi(at)
    if (!this.open && !this.capturing) return
    this.cancel()
    this.reset()
    if (this.capturing) this.print(at)
  }
  private reset() {
    this.started = false
    this.active.clear()
    this.intervals.clear()
    window.clearInterval(this.timer)
    this.timer = 0
    this.u.transport.continuous(false)
    this.u.transport.update(this.u.song, this.u.sources)
    this.u.notify()
  }
  record = async (target: Destination) => {
    const u = this.u
    if (this.preparing) {
      u.stop()
      return
    }
    if (u.stretches.busy) return u.alert('Finish the stretch before recording a cell.')
    if (!u.writable() || u.job || u.midi.recording) return
    if (this.midi) {
      const slot = this.midi
      if (slot.end) return
      slot.end = Math.max(this.next(), boundary(u.song, slot.start + 1, this.quantize, 480))
      this.midiTimer = window.setInterval(() => {
        if (this.midi && u.cursor() >= this.midi.end!) this.finishMidi(this.midi.end!)
      }, 12)
      u.notify()
      return
    }
    if (u.capture.destination) {
      if (u.capture.active)
        await u.capture.finish(
          Math.max(this.next(), boundary(u.song, u.capture.cellStart + 1, this.quantize, 480)),
        )
      return
    }
    if (u.capture.busy) return
    const t = findTrack(u.song, target.trackId)
    if (!t || t.locked) return
    if (t.kind !== 'audio' && t.kind !== 'instrument') return
    const request = (this.preparing = {
      target,
      release: t.kind === 'audio' && !u.capture.stream && !u.capture.busId,
    })
    u.notify()
    const generation = u.playGeneration
    try {
      if (t.kind === 'audio' && !(await u.capture.connect())) return
      if (this.preparing !== request) return
      await this.startContinuous()
      if (this.preparing !== request) {
        if (!this.preparing && u.playGeneration === generation + 1) u.transport.stop()
        return
      }
      this.preparing = undefined
      if (t.kind === 'audio') await u.capture.beginCell(target, this.next(RATE * 0.22))
      else {
        const start = this.next()
        this.midi = {
          start,
          take: u.midi.createTake(t.id, start, { ...u.song, loopEnabled: false }, target),
          target,
        }
      }
    } catch (e) {
      if (this.preparing === request && request.release) u.capture.release()
      throw e
    } finally {
      if (this.preparing === request) this.preparing = undefined
      u.notify()
    }
  }
  receive(m: InputMessage, frame: number) {
    const slot = this.midi
    if (slot && frame >= slot.start && frame < (slot.end ?? Infinity)) slot.take.add(m, frame)
  }
  private finishMidi(at: number) {
    clearInterval(this.midiTimer)
    const slot = this.midi
    this.midi = undefined
    if (!slot) return
    const c = slot.take.finish(this.u.song, at)
    if (!c || c.length < 480) {
      void this.u.files.finishMidi(slot.take.journal, at, 0, c ? undefined : 'empty')
      this.u.alert('No complete notes were captured.')
      this.u.notify()
      return
    }
    c.name = 'MIDI cell'
    const previous = this.u.project.head
    this.u.edit('Record MIDI cell', (s) => recordCell(s, slot.target, c))
    void this.u.files.finishMidi(
      slot.take.journal,
      at,
      0,
      this.u.project.head === previous ? undefined : this.u.project.head,
    )
  }
  map(m: InputMessage) {
    if (m.kind !== 'note') return false
    const key = 'midi:' + m.channel + ':' + m.pitch
    if (!m.velocity) {
      if (!this.pads.delete(key)) return false
      this.releaseGate(key)
      return true
    }
    const u = this.u
    const set = this.liveSet
    if (!set || this.midi || u.midi.recording || (u.capture.busy && !u.capture.destination)) return false
    if (u.dock !== 'performance' && !this.open) return false
    if (this.learning && u.dock === 'performance') {
      const target = this.learning === 'cell' ? this.cell : this.scene
      if (!target || target.id !== this.targetId) {
        this.learning = undefined
        return false
      }
      this.pads.add(key)
      this.assign(this.learning, m.pitch)
      return true
    }
    if (this.bindings?.set !== set) this.bindings = { set, index: padMap(set) }
    const binding = this.bindings.index.get(m.pitch)
    if (binding === undefined) return false
    this.pads.add(key)
    if (!binding) {
      u.warn('More than one launch uses MIDI note ' + m.pitch + '. Clear a duplicate assignment.')
      return true
    }
    const { cell, scene } = binding
    if (!cell) void this.sceneLaunch(scene)
    else if (launchable(u.song, cell.trackId)) {
      if (cell.mode === 'gate') this.pressGate(key, cell)
      else void this.hit(cell)
    }
    return true
  }
}
