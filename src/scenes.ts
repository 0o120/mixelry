import {
  RATE,
  type Range,
  type Song,
  type Project,
  type Cell,
  type Scene,
  type LiveSet,
  type Clip,
  type Track,
} from './model'
import { MeterMap, TempoMap } from './engine/time'
import { clamp, findTrack, id, moveClip, musicalTick, sliceClip } from './domain'
import { cutHole } from './takes'

export type Cue = { frame: number; trackId: string; cell?: Cell; release?: boolean }
export type Sync = 'free' | 'beat' | 'bar' | 'two'
export function boundary(s: Song, frame: number, mode: Sync, lead = 0) {
  const map = new TempoMap(s.tempo),
    meter = new MeterMap(s.meters)
  const f = Math.max(0, Math.ceil(frame + lead))
  if (mode === 'free') return f
  const tick = musicalTick(map, f),
    start = meter.beatAt(tick)
  if (mode === 'beat')
    return map.tickToFrame(start) >= f ? map.tickToFrame(start) : map.tickToFrame(meter.nextBeat(tick))
  let bar = meter.position(tick).bar
  if (map.tickToFrame(meter.tickAt(bar)) < f) bar++
  if (mode === 'two' && bar % 2 === 0) bar++
  return map.tickToFrame(meter.tickAt(bar))
}
export function emptySet(i = 0): LiveSet {
  return {
    id: id(),
    name: 'Set ' + (i + 1),
    scenes: [emptyScene(0), emptyScene(1), emptyScene(2), emptyScene(3)],
  }
}
export function emptyScene(index: number): Scene {
  return { id: id(), name: 'Scene ' + (index + 1), cells: [] }
}
export function cellFrom(t: Track, c: Clip): Cell {
  if (t.kind !== (c.kind === 'audio' ? 'audio' : 'instrument')) throw Error('The cell and clip types differ.')
  if (c.length < 480) throw Error('Use at least 10 ms of audio or MIDI per cell.')
  const source = { ...c, id: id(), muted: false }
  if (source.kind === 'audio') {
    delete source.take
    delete source.picture
  }
  delete source.group
  return { id: id(), trackId: t.id, clips: [source], mode: 'toggle', loop: true, cycles: 1, gainDb: 0 }
}
export function setCell(scene: Scene, slot: Cell) {
  const i = scene.cells.findIndex((c) => c.trackId === slot.trackId)
  if (i >= 0) scene.cells[i] = slot
  else scene.cells.push(slot)
}
export function groupedLaunch(song: Song, scene: Scene, frame: number) {
  return scene.cells
    .filter((cell) => {
      const t = findTrack(song, cell.trackId)
      return t && !t.locked
    })
    .map((cell) => ({ frame, trackId: cell.trackId, cell }))
}
function nextCell(song: Song, cell: Cell) {
  for (const set of song.liveSets ?? []) {
    const i = set.scenes.findIndex((scene) => scene.cells.some((c) => c.id === cell.id))
    if (i >= 0) return set.scenes[(i + 1) % set.scenes.length]?.cells.find((c) => c.trackId === cell.trackId)
  }
}
export function adjustCellLevels(cell: Cell): Clip[] {
  if (!cell.gainDb) return cell.clips
  const lift = (n: number) => clamp(n + cell.gainDb, -120, 48)
  return cell.clips.map((clip) => ({
    ...clip,
    gainDb: lift(clip.gainDb),
    ...(clip.automation
      ? {
          automation: clip.automation.map((l) =>
            l.param === 'gainDb'
              ? { ...l, points: l.points.map((p) => ({ ...p, value: lift(p.value) })) }
              : l,
          ),
        }
      : {}),
  }))
}

export type LiveInterval = { cellId: string; start: number; end: number; pass: number }
export function liveAt(windows: LiveInterval[] | undefined, frame: number) {
  if (!windows?.length) return
  let lo = 0,
    hi = windows.length
  while (lo < hi) {
    const mid = lo + ((hi - lo) >> 1)
    if (windows[mid].start <= frame) lo = mid + 1
    else hi = mid
  }
  const row = windows[lo - 1]
  return row && frame < row.end ? row : undefined
}

/** Resolve a bounded window of activities into ordinary render clips.
 * Advance beat-based cells in ticks, avoiding accumulated rounded loop lengths. */
export function occurrences(
  s: Song,
  cue: Cue,
  range: Range,
  assets: Project['assets'],
  printed = false,
  intervals?: LiveInterval[],
): Clip[] {
  const map = new TempoMap(s.tempo)
  const result: Clip[] = []
  let cell = cue.cell
  let at = cue.frame,
    tick = musicalTick(map, at),
    iteration = 0
  if (!cell || at >= range.end) return result
  while (cell && at < range.end) {
    // A lane is absolute in dB. Offset its knots with the cell level too,
    // once per layer, before placement, tempo retiming or partial prints.
    const layers = adjustCellLevels(cell)
    const main: Clip = layers[0]
    const ticks = main.lengthTicks
    if (!ticks && main.length < 1) throw Error('Empty live cell.')
    const looping = cell.loop && cell.mode !== 'once'
    const limit = looping ? (cell.follow ? cell.cycles : Infinity) : 1
    let index = 0
    if (at < range.start) {
      const elapsed = ticks ? (map.frameToTick(range.start) - tick) / ticks : (range.start - at) / main.length
      index = Math.min(limit, Math.max(0, Math.floor(elapsed) - 1))
    }
    const baseTick = tick,
      baseFrame = at
    const advance = (n: number) =>
      ticks ? map.tickToFrame(baseTick + ticks * n) : baseFrame + main.length * n
    at = advance(index)
    for (; index < limit && at < range.end; index++) {
      if (++iteration > 8192) throw Error('Too many short cell repeats. Use a shorter launch capture.')
      const next = advance(index + 1)
      if (next <= at) throw Error('Invalid live clip duration.')
      if (intervals && next > range.start)
        intervals.push({ cellId: cell.id, start: at, end: next, pass: index + 1 })
      for (let k = 0; k < layers.length; k++) {
        const original = layers[k]
        const layer = {
          ...original,
          id: printed ? id() : cell.id + '-' + at + '-' + k,
        }
        if (layer.kind === 'audio' && layer.warp) layer.warp = layer.warp.map((v) => ({ ...v }))
        moveClip(layer, at, map, ticks ? baseTick + index * ticks : undefined)
        const end = Math.min(next, at + layer.length, printed ? range.end : Infinity)
        if (end <= range.start || end <= at) continue
        const start = printed ? Math.max(at, range.start) : at
        const part =
          start !== at || end < at + layer.length ? sliceClip(layer, { start, end }, map, assets) : layer
        result.push(part)
      }
      at = next
    }
    if (cell.follow !== 'next' || at >= range.end) break
    cell = nextCell(s, cell)
    tick = ticks ? baseTick + index * ticks : musicalTick(map, at)
    if (++iteration > 8192) throw Error('Too many chained follow actions.')
  }
  return result
}
export function renderOverrides(s: Song, active: Map<string, Cue>, at: number, assets: Project['assets']) {
  const from = Math.max(0, at - RATE)
  const until = at + RATE * 60
  const intervals = new Map<string, LiveInterval[]>()
  const tracks = s.tracks.map((t) => {
    const cue = active.get(t.id)
    if (!cue) return t
    const windows: LiveInterval[] = []
    const clips = occurrences(s, cue, { start: from, end: until }, assets, false, windows)
    intervals.set(t.id, windows)
    return { ...t, clips }
  })
  return { song: { ...s, tracks, loopEnabled: false, liveSets: undefined }, until, intervals }
}
/** Replace only the overridden time on involved tracks. Other clips, the
 * original launcher and the complete prior revision stay addressable. */
export function captureLaunches(s: Song, history: Cue[], end: number, assets: Project['assets']) {
  const byTrack = new Map<string, Cue[]>()
  for (const cue of history) {
    const list = byTrack.get(cue.trackId) ?? []
    if (cue.frame === list.at(-1)?.frame) list.pop()
    list.push(cue)
    byTrack.set(cue.trackId, list)
  }
  const added: string[] = []
  for (const [key, cues] of byTrack) {
    const t = findTrack(s, key)
    if (!t || t.locked)
      throw Error('Keep the launched tracks available and unlocked to write this performance.')
    for (let i = 0; i < cues.length; i++) {
      const cue = cues[i]
      const range = { start: cue.frame, end: Math.min(end, cues[i + 1]?.frame ?? end) }
      if (cue.release || range.end <= range.start) continue
      const content = occurrences(s, cue, range, assets, true)
      cutHole(t, range, s, assets)
      t.clips.push(...content)
      for (const c of content) added.push(c.id)
    }
  }
  return added
}

export type Destination = { setId: string; sceneId: string; trackId: string; overdub: boolean }
export function recordCell(song: Song, destination: Destination, c: Clip) {
  const { setId, sceneId, trackId, overdub } = destination
  const scene = song.liveSets?.find((s) => s.id === setId)?.scenes.find((s) => s.id === sceneId)
  const t = findTrack(song, trackId)
  if (!scene || !t || t.locked) throw Error('The live slot has changed. Recover the take from Projects.')
  const current = scene.cells.find((v) => v.trackId === trackId)
  const cell = cellFrom(t, c)
  if (current && overdub) {
    if (current.clips.length >= 32) throw Error('Print this cell before adding more than 32 layers.')
    current.clips.push(cell.clips[0])
    return current.id
  }
  setCell(scene, cell)
  return cell.id
}

export type PadTarget = { scene: Scene; cell?: Cell }
export function padMap(set: LiveSet) {
  const mapped = new Map<number, PadTarget | null>()
  const add = (pitch: number | undefined, entry: PadTarget) => {
    if (pitch === undefined) return
    mapped.set(pitch, mapped.has(pitch) ? null : entry)
  }
  for (const scene of set.scenes) {
    add(scene.mapping, { scene })
    for (const cell of scene.cells) add(cell.mapping, { scene, cell })
  }
  return mapped
}
export function assignPad(set: LiveSet, scene: Scene, cell: Cell | undefined, pitch?: number) {
  const target = cell ?? scene
  if (pitch === undefined) {
    delete target.mapping
    return
  }
  if (!Number.isInteger(pitch) || pitch < 0 || pitch > 127)
    throw Error('Choose a MIDI note between 0 and 127.')
  for (const row of set.scenes) {
    if (row.id !== target.id && row.mapping === pitch)
      throw Error('Note ' + pitch + ' already launches ' + row.name + '. Clear that assignment first.')
    if (row.cells.some((item) => item.id !== target.id && item.mapping === pitch))
      throw Error(
        'Note ' + pitch + ' already launches a cell in ' + row.name + '. Clear that assignment first.',
      )
  }
  target.mapping = pitch
}
