import type { InputMessage, MidiTakeJournal } from './controller'
import type { Song } from './model'
import type { Destination } from './scenes'
import { closeMidiCheckpoint, discardMidiTake, prepareMidiJournal, saveMidiCheckpoint } from './storage'
import { captureClock, MIDI_BATCH, midiEntry, type MidiEntry, type MidiStart } from './storage/midiFormat'

type Config = {
  projectId: string
  trackId: string
  start: number
  song: Song
  target?: Destination
  cursor: () => number
  pass?: () => number
  position?: () => { frame: number; pass?: number }
  warn: (text: string) => void
  checkpointChanged?: () => void
}

const BUFFERED = 8192

/** On input only copy scalars. Flush the first group of synchronous events
 * at the end of this turn. Later packets also advance held notes. */
export class MidiJournal implements MidiTakeJournal {
  readonly id = crypto.randomUUID()
  private readonly initial: MidiStart
  private queue: MidiEntry[] = []
  private timer?: ReturnType<typeof setTimeout>
  private writing?: Promise<void>
  private stopping?: Promise<void>
  private failed = false
  private stamp?: string
  private owner?: string
  private frame?: number
  private pass?: number
  private readonly config: Omit<Config, 'song' | 'target'>

  constructor({ song, target, ...config }: Config) {
    this.config = config
    const { trackId, start } = config
    this.initial = {
      trackId,
      start,
      clock: captureClock(song),
      target: target && {
        setId: target.setId,
        sceneId: target.sceneId,
        trackId: target.trackId,
        overdub: target.overdub,
      },
    }
    prepareMidiJournal()
  }

  get checkpoint(): MidiTakeJournal['checkpoint'] {
    if (this.failed) return 'unavailable'
    if (this.stamp) return 'ready'
    return this.writing || this.queue.length ? 'pending' : 'waiting'
  }

  add(m: InputMessage, frame: number, pass?: number) {
    if (this.failed || this.stopping) return
    // A key already down when recording starts can send a lone release.
    // It cannot open a recoverable note in MidiTake or MidiReplay.
    if (m.kind === 'note' && !m.velocity && this.checkpoint === 'waiting') return
    this.push(midiEntry(m, frame, pass))
  }
  release(frame: number, pass?: number) {
    if (this.failed || this.stopping || (!this.queue.length && !this.writing && !this.stamp)) return
    this.push([frame, pass ?? null, 2])
  }

  private push(e: MidiEntry) {
    if (this.queue.length >= BUFFERED) return this.fail(new Error('The recording queue is full.'))
    this.queue.push(e)
    if (!this.writing) {
      if (this.queue.length === 1 && !this.stamp) {
        globalThis.document?.addEventListener('visibilitychange', this.hidden)
        globalThis.window?.addEventListener('pagehide', this.flush)
        queueMicrotask(this.flush)
      } else if (this.queue.length === MIDI_BATCH) this.schedule(0)
    }
  }
  private schedule(ms: number) {
    clearTimeout(this.timer)
    this.timer = setTimeout(this.flush, ms)
  }
  private hidden = () => {
    if (document.hidden) this.flush()
  }
  private flush = () => {
    if (this.writing || this.failed || this.stopping) return
    clearTimeout(this.timer)
    this.writing = this.drain()
      .catch((e) => this.fail(e))
      .finally(() => {
        this.writing = undefined
        if (!this.stopping && !this.failed) this.schedule(this.queue.length >= MIDI_BATCH ? 0 : 250)
      })
    if (!this.stamp) this.config.checkpointChanged?.()
  }
  private async drain(end?: { frame: number; pass?: number }) {
    if (!this.queue.length && !this.stamp) return
    do {
      const entries = this.queue.splice(0, MIDI_BATCH)
      const last = entries.at(-1)
      const more = !!this.queue.length
      const sealed = !!end && !more
      const position = more
        ? { frame: last![0], pass: last![1] ?? undefined }
        : (end ?? this.config.position?.() ?? { frame: this.config.cursor(), pass: this.config.pass?.() })
      let { frame, pass } = position
      // A late device timestamp or a suspended transport must not shorten a
      // held key to a position preceding its last accepted MIDI message.
      if (!sealed) {
        const prevFrame = last?.[0] ?? this.frame
        const prevPass = last?.[1] ?? this.pass
        if (
          prevFrame !== undefined &&
          ((pass ?? 0) < (prevPass ?? 0) ||
            ((pass ?? 0) === (prevPass ?? 0) &&
              frame < prevFrame &&
              (!this.initial.clock.loopEnabled || pass !== undefined)))
        ) {
          frame = prevFrame
          pass = prevPass
        }
      }
      if (!entries.length && !sealed && frame === this.frame && pass === this.pass) return
      const result = await saveMidiCheckpoint(
        {
          id: this.id,
          projectId: this.config.projectId,
          initial: this.stamp ? undefined : this.initial,
          previous: this.stamp,
          entries,
          frame,
          pass,
          sealed,
        },
        this.owner,
      )
      const first = !this.stamp
      this.stamp = result.stamp
      this.owner = result.owner
      this.frame = frame
      this.pass = pass
      if (first && !this.stopping && !this.failed) this.config.checkpointChanged?.()
      if (!end || sealed) return
    } while (!this.failed)
  }
  private detach() {
    clearTimeout(this.timer)
    globalThis.document?.removeEventListener('visibilitychange', this.hidden)
    globalThis.window?.removeEventListener('pagehide', this.flush)
  }
  private fail(error: unknown) {
    if (this.failed) return
    this.failed = true
    this.detach()
    this.queue = []
    this.config.warn(
      'MIDI recovery stopped. Recording continues. Save a portable copy after stopping. ' +
        (error instanceof Error ? error.message : String(error)),
    )
  }
  seal(frame: number, pass?: number): Promise<void> {
    this.detach()
    return (this.stopping ??= Promise.resolve(this.writing)
      .then(async () => {
        if (!this.failed) await this.drain({ frame, pass })
      })
      .catch((e) => this.fail(e))
      .finally(() => {
        if (this.failed && this.stamp) closeMidiCheckpoint(this.id, this.stamp)
      }))
  }

  /** Only the caller knows when the captured revision is durable. */
  async discard(): Promise<void> {
    if (!this.stopping) throw new Error('Stop the MIDI take before removing its recovery data.')
    await this.stopping
    if (!this.stamp) return
    await discardMidiTake({ id: this.id, projectId: this.config.projectId, stamp: this.stamp })
    this.stamp = undefined
  }
}
