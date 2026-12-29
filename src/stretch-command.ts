import { applyLoop, type EdgeLoop } from './edge-loops'
import { checkStretchGeometry } from './storage/stretch'
import type { QueuedEdit } from './stretch-actions'
import { clipSelection, sliceClip, update } from './domain'
import { originalInput, originalSlice, sourceWindow, resized, type EdgePreview } from './stretch-edit'
import type { AudioClip, Clip, Song, MediaFile } from './model'
import type { Studio } from './studio'
import { clipTiming, planTime, previewTiming, type TimeChange, type TimePlan } from './clip-time'

type Request = {
  change?: TimeChange
  applied?: boolean
  repeat?: EdgeLoop
  previewAudio?: Set<string>
  edit?: QueuedEdit
  prior?: string[]
  id: string
  targets: Map<string, Clip>
  ratio: number
  trim: boolean
  controller: AbortController
  progress: number
  resolve: (ok: boolean) => void
  done: Promise<boolean>
}

/** Only the UI and listening graph see in-flight clips. History, files,
 * playback exports and comparisons always use complete, verified renders. */
export class StretchQueue {
  private tasks: Request[] = []
  private running = false
  private committing = false
  visible = new Map<string, Clip>()
  private tracking = new Set<string>()
  private cache?: { base: Song; view: Song; monitor: string[] }
  draft?: QueuedEdit
  constructor(private u: Studio) {}
  get busy() {
    return !!this.tasks.length
  }
  get count() {
    return this.tasks.length
  }
  get progress() {
    return this.tasks[0]?.progress ?? 0
  }
  has(id: string) {
    return this.visible.has(id)
  }
  current(c: Clip) {
    return this.visible.get(c.id) ?? c
  }
  project(song: Song): Song {
    if (!this.busy) return song
    if (this.cache && (this.cache.base === song || this.committing)) return this.cache.view
    try {
      return this.layout(song)
    } catch (error) {
      // A queued layout may be invalidated by an intervening track edit.
      // Keep the last complete arrangement usable and drop the pending work.
      const running = this.tasks[0]
      this.cache = { base: song, view: song, monitor: [] }
      queueMicrotask(() => {
        if (this.tasks[0] === running) {
          this.cancel(true)
          this.u.warn(error)
        }
      })
      return song
    }
  }
  private layout(song: Song) {
    let view = song
    const monitor = new Set<string>(),
      affected = new Set<string>()
    const transform = (op: QueuedEdit) => {
      view = update(view, (s) => {
        if (!op.apply(s, this.u.project.assets))
          throw Error('The destination for this pending edit is no longer available.')
      })
      for (const id of op.ids) affected.add(id)
      for (const [original, key] of op.descendants) {
        if (monitor.has(original)) monitor.add(key)
        affected.add(key)
      }
    }
    for (const task of this.tasks) {
      // React subscribers can observe the new song before drain() resumes
      // from its await. Never project a just-committed edit a second time.
      if (task.applied) continue
      if (task.edit) {
        transform(task.edit)
        continue
      }
      const targets = task.targets
      const tracks = view.tracks.map((t) => {
        if (!t.clips.some((c) => targets.has(c.id))) return t
        return { ...t, clips: t.clips.map((c) => targets.get(c.id) ?? c) }
      })
      view = { ...view, tracks }
      for (const [key, c] of targets) {
        affected.add(key)
        if (c.kind === 'audio' && (!task.trim || task.previewAudio?.has(key))) monitor.add(key)
      }
      const repeat = task.repeat
      if (repeat) {
        view = update(view, (s) => {
          applyLoop(s, repeat, this.u.map, this.u.project.assets)
        })
        for (const id of repeat.keys) {
          affected.add(id)
          if (monitor.has(repeat.source)) monitor.add(id)
        }
      }
    }
    if (this.draft) transform(this.draft)
    this.tracking = affected
    this.visible = new Map(clipSelection(view, [...affected]).map((r) => [r.clip.id, r.clip]))
    this.cache = { base: song, view, monitor: [...monitor] }
    return view
  }
  listen(s: Song) {
    if (this.committing) return
    const u = this.u
    if (!this.busy) {
      u.transport.update(u.live.plan(s), u.sources)
      return
    }
    const view = this.project(s)
    u.transport.update(view, u.sources, { stretchPreview: this.cache!.monitor })
  }
  private refresh() {
    this.cache = undefined
    if (!this.busy) {
      this.visible = new Map()
      this.tracking.clear()
      this.draft = undefined
    }
    try {
      this.listen(this.u.song)
    } catch (error) {
      this.u.warn(error)
    }
    this.u.notify()
  }
  preview(edit: QueuedEdit) {
    this.draft = undefined
    this.cache = undefined
    const base = this.project(this.u.song)
    const next = update(base, (s) => {
      edit.apply(s, this.u.project.assets)
    })
    if (next !== base) this.draft = edit
    this.refresh()
    return !!this.draft
  }
  endPreview(commit: boolean) {
    const op = this.draft
    if (!op) return
    this.draft = undefined
    if (commit) this.enqueueEdit(op)
    else this.refresh()
  }
  enqueueEdit(edit: QueuedEdit) {
    return this.queue(new Map(), 1, false, edit)
  }
  /** A fader or solo edit may commit while a print runs. Other source
   * mutations need the corresponding print to be complete first. */
  check(before: Song, after: Song) {
    if (this.committing || !this.busy || before === after) return
    if (before.tempo !== after.tempo) throw Error('Finish or cancel the stretch before changing tempo.')
    if (before.tracks === after.tracks) return
    const ids = [...this.tracking],
      was = clipSelection(before, ids),
      next = clipSelection(after, ids)
    if (
      next.length !== was.length ||
      next.some((r, i) => r.clip !== was[i].clip || r.track.locked || r.track.id !== was[i].track.id)
    )
      throw Error('Stretch is still finishing. You can trim either edge now, or press Esc to cancel.')
  }
  async wait() {
    while (this.tasks.length) if (!(await this.tasks[0].done)) return false
    return true
  }
  cancel = (all = false) => {
    if (!this.tasks.length) return
    const removed = this.tasks.splice(all ? 0 : this.tasks.length - 1)
    for (const task of removed) {
      task.controller.abort()
      task.resolve(false)
    }
    if (!all && removed[0]?.prior) this.u.selected = removed[0].prior
    this.refresh()
    if (!all)
      this.u.alert(
        removed[0]?.edit
          ? 'Cancelled ' + removed[0].edit.label.toLowerCase()
          : 'Cancelled the last pending stretch or trim',
      )
  }
  submit(initial: Clip[], preview: EdgePreview, change?: TimeChange): Promise<boolean> {
    const u = this.u
    if (u.edgePreview === preview) u.edgePreview = undefined
    const targets = new Map<string, Clip>()
    for (const c of initial) {
      const next = preview.clips.get(c.id)
      if (!next || (!change && !preview.repeat && c.start === next.start && next.length === c.length))
        continue
      // Scale a fresh original for monitoring, never resample a previous
      // stretch or let a pitch-changing temporary clip enter the project.
      const view =
        c.kind === 'audio' && !preview.trim
          ? resized(sourceWindow(c, u.project.assets), next.start, next.length, u.map)
          : next
      targets.set(
        c.id,
        c.kind === 'audio' && view.kind === 'audio' ? previewTiming(c, view, !!preview.trim, change) : view,
      )
    }
    if (!targets.size || u.job || !u.writable() || u.timingLocked || u.live.open) {
      if (u.live.open) u.warn('Return to the arrangement before stretching clips.')
      u.notify()
      return Promise.resolve(false)
    }
    return this.queue(
      targets,
      preview.ratio,
      !!preview.trim,
      undefined,
      new Set(
        initial.filter((c) => c.kind === 'audio' && (c.stretchSource || this.has(c.id))).map((c) => c.id),
      ),
      preview.repeat,
      change,
    )
  }
  private queue(
    targets: Map<string, Clip>,
    ratio: number,
    trim: boolean,
    edit?: QueuedEdit,
    previewAudio?: Set<string>,
    repeat?: EdgeLoop,
    change?: TimeChange,
  ) {
    let resolve!: (ok: boolean) => void
    const done = new Promise<boolean>((f) => {
      resolve = f
    })
    this.tasks.push({
      change,
      id: this.u.project.id,
      previewAudio,
      repeat,
      targets,
      ratio,
      trim,
      edit,
      prior: edit ? edit.ids.slice() : undefined,
      controller: new AbortController(),
      progress: 0,
      resolve,
      done,
    })
    this.refresh()
    void this.drain()
    return done
  }
  private async drain() {
    if (this.running) return
    this.running = true
    try {
      while (this.tasks.length) {
        const task = this.tasks[0]
        try {
          await this.print(task)
          if (this.tasks[0] !== task) continue
          this.tasks.shift()
          task.resolve(true)
          this.refresh()
        } catch (error) {
          if (this.tasks[0] !== task) continue
          this.cancel(true)
          this.u.warn(error)
        }
      }
    } finally {
      this.running = false
    }
  }
  private async print(task: Request) {
    const u = this.u
    const session = u.project,
      signal = task.controller.signal
    if (task.edit) {
      const op = task.edit
      if (task.id !== session.id) throw Error('Project changed before applying the edit.')
      signal.throwIfAborted()
      task.applied = true
      this.committing = true
      const before = u.project.head
      try {
        u.edit(op.label, (s) => {
          if (!op.apply(s, session.assets)) throw Error('The pending clip edit is unavailable.')
        })
      } finally {
        this.committing = false
      }
      if (before === u.project.head) throw Error('The pending edit could not be saved.')
      return
    }
    const current = clipSelection(u.song, [...task.targets.keys()])
    if (task.id !== session.id || current.length !== task.targets.size || current.some((r) => r.track.locked))
      throw Error('The selected clips are no longer available.')
    const targets = new Map<string, Clip>(),
      audio: AudioClip[] = []
    const plans = new Map<string, TimePlan>()
    for (const { clip: c } of current) {
      const requested = task.targets.get(c.id)!
      const range = { start: requested.start, end: requested.start + requested.length }
      if (task.trim) {
        if (c.start === requested.start && c.length === requested.length) {
          targets.set(c.id, c)
          continue
        }
        // A trim within the current high-quality print is always an
        // exact slice. Extending farther uses the preserved input.
        try {
          targets.set(c.id, sliceClip(c, range, u.map, session.assets, false, true))
          continue
        } catch (error) {
          if (c.kind !== 'audio' || !c.stretchSource) throw error
        }
        const view = sliceClip(sourceWindow(c, session.assets, true), range, u.map, session.assets)
        if (view.kind !== 'audio') throw Error('Missing trim source.')
        targets.set(c.id, view)
        audio.push(originalSlice(c, view))
      } else {
        targets.set(c.id, resized(c, requested.start, requested.length, u.map))
        if (c.kind === 'audio') audio.push(originalInput(c, session.assets))
      }
    }
    const byId = new Map(current.map(({ clip }) => [clip.id, clip]))
    for (const source of audio) {
      const asset = session.assets[source.assetId]
      checkStretchGeometry(source, asset)
      const c = byId.get(source.id)
      const target = targets.get(source.id)
      if (c?.kind !== 'audio' || target?.kind !== 'audio') throw Error('Missing stretch source.')
      plans.set(source.id, planTime(c, source, target, asset.rate, task.change, task.trim))
    }
    let files: MediaFile[] = [],
      detail = ''
    if (audio.length) {
      const printStretches = task.trim
        ? (await import('./stretch-extend')).printHandles
        : (await import('./stretch-groups')).printStretches
      signal.throwIfAborted()
      let last = 0
      const result = await printStretches(
        u,
        audio,
        targets,
        {
          signal,
          progress: (f) => {
            if (!signal.aborted && performance.now() - last > 70) {
              last = performance.now()
              task.progress = f
              u.notify()
            }
          },
        },
        plans,
      )
      files = result.files
      const { linked, restored } = result
      detail =
        restored === audio.length
          ? ' · original audio restored'
          : audio.length === 1
            ? ''
            : linked === audio.length
              ? ' · linked timing'
              : linked
                ? ' · ' + linked + ' linked, others separate'
                : ' · separate sources'
      if (result.reused) detail += ' · reused previous audio'
    }
    signal.throwIfAborted()
    // Let an unrelated live fader, drag or automation pass keep its own
    // undo step. Do not close a user's gesture as a side effect of printing.
    while (u.hasDraft || this.draft || u.writer.active || u.edgePreview) {
      await new Promise<void>((r) => setTimeout(r, 16))
      signal.throwIfAborted()
    }
    const actual = clipSelection(u.song, [...task.targets.keys()])
    if (
      session.id !== u.project.id ||
      actual.length !== current.length ||
      actual.some((r, i) => r.track.locked || r.clip !== current[i].clip)
    )
      throw Error('A clip changed during processing. No partial stretch was saved.')
    const before = u.project.head
    task.applied = true
    this.committing = true
    try {
      u.edit(
        task.repeat
          ? 'Repeat clip'
          : task.change
            ? 'Clip time and pitch'
            : task.trim
              ? 'Trim clip'
              : targets.size === 1
                ? 'Stretch clip'
                : 'Stretch selected clips',
        (s) => {
          const wanted = new Set(targets.keys())
          for (const track of s.tracks)
            for (let i = 0; i < track.clips.length; i++) {
              const id = track.clips[i].id
              if (wanted.delete(id)) track.clips[i] = targets.get(id)!
            }
          if (wanted.size) throw Error('The selection changed before the stretch was ready.')
          if (task.repeat) {
            const assets = { ...session.assets }
            for (const f of files) assets[f.asset.id] = f.asset
            applyLoop(s, task.repeat, u.map, assets)
          }
        },
        files,
      )
    } finally {
      this.committing = false
    }
    if (before === u.project.head) throw Error('The clip edit could not be saved.')
    if (!task.trim && this.tasks.length === 1) {
      const first = targets.values().next().value
      const state = first?.kind === 'audio' && targets.size === 1 ? clipTiming(first) : undefined
      const linked = Array.from(targets.values()).some(
        (c) => c.kind === 'audio' && c.linkedStretch !== undefined,
      )
      const pitch =
        first?.kind === 'audio' && first.stretchSource?.pitch?.points?.length && targets.size === 1
          ? ' · pitch curve'
          : state?.semitones
            ? ' · ' + state.semitones + ' st'
            : linked
              ? ' · pitch follows speed'
              : audio.length
                ? ' · pitch preserved'
                : ''
      const label = state
        ? 'Time stretch '
        : targets.size + ' ' + (targets.size === 1 ? 'clip' : 'clips') + ' · '
      if (linked && detail === ' · original audio restored') detail = ''
      u.alert(label + Number(((state?.stretch ?? task.ratio) * 100).toFixed(2)) + '%' + pitch + detail)
    }
  }
}

export function stretchSelection(u: Studio, initial: Clip[], preview: EdgePreview) {
  return u.stretches.submit(initial, preview)
}
