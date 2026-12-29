import { id, sliceClip } from './domain'
import { TempoMap } from './engine/time'
import { visibleClip, visibleTrack } from './folders'
import { cutHole, retainPasses } from './takes'
import type { Clip, Project, Range, Song, Track } from './model'

type Fragment = Range & { clip: Clip }
type Span = Range & { parts: Fragment[]; open: Map<string, Fragment> }
type Window = { start: number; tracks: Track[] }

/** Record only the audible part of each confirmed plan. An unconfirmed
 * schedule can be cancelled without leaving speculative clips. Immutable
 * references avoid copying complete performances on each launch. */
export class SceneLog {
  private rows = new Map<string, Span[]>()
  private current?: Window
  private last = 0
  private append(end: number) {
    const w = this.current
    this.current = undefined
    if (!w) return
    // A long layer can extend past the compilation horizon. Capture what
    // this graph played up to the actual switch, including any silence.
    end = Math.round(end)
    this.last = Math.max(this.last, end)
    if (end <= w.start) return
    for (const t of w.tracks) {
      const intervals = this.rows.get(t.id) ?? []
      let span = intervals.at(-1)
      if (!span || span.end !== w.start) {
        span = { start: w.start, end, parts: [], open: new Map() }
        intervals.push(span)
        this.rows.set(t.id, intervals)
      }
      span.end = end
      const crossing = new Map<string, Fragment>()
      for (const clip of t.clips) {
        const start = Math.max(w.start, clip.start),
          last = Math.min(end, clip.start + clip.length)
        if (last <= start) continue
        const held = span.open.get(clip.id)
        let part: Fragment
        // A refresh in the middle of an unchanged note must not give it
        // a second attack in the captured arrangement.
        if (held && held.end === start && JSON.stringify(held.clip) === JSON.stringify(clip)) {
          held.end = last
          part = held
        } else {
          part = { clip, start, end: last }
          span.parts.push(part)
        }
        if (last < clip.start + clip.length) crossing.set(clip.id, part)
      }
      span.open = crossing
    }
  }
  confirm(start: number, compiled: Song, active: ReadonlyMap<string, unknown>) {
    this.append(start)
    this.last = Math.max(this.last, Math.round(start))
    this.current = { start: this.last, tracks: compiled.tracks.filter((t) => active.has(t.id)) }
  }
  finish(end: number) {
    this.append(end)
  }
  write(s: Song, assets: Project['assets']) {
    const map = new TempoMap(s.tempo)
    const rows = Array.from(this.rows, ([key, intervals]) => {
      const track = s.tracks.find((t) => t.id === key)
      if (!track || track.locked || track.frozen || !visibleTrack(s, track))
        throw Error(
          'Keep ' +
            (track?.name ?? 'the launched track') +
            ' visible and unlocked before printing a performance.',
        )
      return { track, intervals }
    })
    const added: string[] = []
    for (const { track, intervals } of rows) {
      const retained = new Map<string, string>()
      for (const c of track.clips)
        if (
          c.kind === 'audio' &&
          c.take?.index &&
          !c.muted &&
          intervals.some((r) => c.start < r.end && c.start + c.length > r.start)
        )
          retained.set(c.id, id())
      if (retained.size) retainPasses(track, retained)
      const hidden = track.clips.filter((c) => !visibleClip(c))
      track.clips = track.clips.filter(visibleClip)
      for (const span of intervals) {
        cutHole(track, span, s, assets)
        for (const part of span.parts) {
          const clip =
            part.start === part.clip.start && part.end === part.clip.start + part.clip.length
              ? { ...part.clip, id: id() }
              : sliceClip(part.clip, part, map, assets, true)
          track.clips.push(clip)
          added.push(clip.id)
        }
      }
      track.clips.push(...hidden)
    }
    return added
  }
}
