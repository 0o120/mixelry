import { MeterMap } from '../engine/time'
import { PPQ, type Meter, type MidiClip, type Note, type Song } from '../model'
import {
  clefs,
  keyAlteration,
  plainKey,
  signatureAt,
  spell,
  stepY,
  type Clef,
  type Key,
  type Spelling,
  type StaffMode,
} from './signature'

export const GRIDS = [
  [480, '1/8'],
  [320, '1/8T'],
  [240, '1/16'],
  [160, '1/16T'],
  [120, '1/32'],
  [60, '1/64'],
] as const
const EPS = 1e-6
const barTime = (meter: Meter) => ((4 * PPQ) / meter.unit) * meter.beats
const denominators = [1, 2, 4, 8, 16, 32, 64]

export type Rhythm = { denominator: number; dotted: boolean; triplet: boolean; length: number }
export type Head = Spelling & { id: string; pitch: number; accidental?: number; unisons?: string[] }
type Chord = { start: number; end: number; heads: Head[] }
export type Symbol = Rhythm & Chord & { rest: boolean; centered?: boolean; from: boolean; to: boolean }
export type Voice = { events: Symbol[]; number: number }
export type Staff = { clef: Clef; top: number; annotationY?: number }
export type KeyChange = Key & { previous: number }
export type Measure = {
  number: number
  start: number
  end: number
  meter: Meter
  key: Key
  keyChanges: KeyChange[]
  meterChange: boolean
  voices: Voice[][]
  clefs: Clef[]
  continuation?: boolean
  continues?: boolean
  group: number
}

function changesBetween(keys: Key[], start: number, end: number) {
  let lo = 0,
    hi = keys.length
  while (lo < hi) {
    const i = Math.floor((lo + hi) / 2)
    if (keys[i].tick < start) lo = i + 1
    else hi = i
  }
  const result: KeyChange[] = []
  for (let i = lo; i < keys.length && keys[i].tick < end; i++) {
    if (keys[i + 1]?.tick === keys[i].tick) continue
    const previous = keys[i - 1]?.fifths ?? 0
    if (keys[i].fifths !== previous) result.push({ ...keys[i], previous })
  }
  return result
}

const standard = denominators.flatMap((denominator) =>
  [true, false].map((dotted) => ({
    length: ((PPQ * 4) / denominator) * (dotted ? 1.5 : 1),
    denominator,
    dotted,
    triplet: false,
  })),
)
const tuplets = [2, 4, 8, 16, 32, 64].map((denominator) => ({
  length: (((PPQ * 4) / denominator) * 2) / 3,
  denominator,
  dotted: false,
  triplet: true,
}))

function rhythmChoices(grid: number) {
  if (grid !== 320 && grid !== 160) return standard
  return [
    ...standard.filter((d) => d.length % grid === 0),
    ...tuplets.filter((d) => d.length % grid === 0),
  ].sort((a, b) => b.length - a.length)
}

type Limits = Pick<Measure, 'start' | 'end' | 'group'>
function symbols(chord: Chord, timing: Limits, choices: Rhythm[], rest: boolean) {
  const result: Symbol[] = []
  const stop = Math.min(timing.end, chord.end)
  let at = Math.max(chord.start, timing.start)
  while (at < stop - EPS) {
    const phase = (at - timing.start) % timing.group
    let available = stop - at
    if (phase > EPS && phase < timing.group - EPS) available = Math.min(available, timing.group - phase)
    const choice = choices.find((d) => d.length <= available + EPS)
    // A meter change partway through a subdivision can leave a partial unit.
    // Only its visual symbol rounds. The source performance stays untouched.
    const value = choice ?? choices[choices.length - 1]
    const end = Math.min(stop, at + (choice?.length ?? available))
    if (end <= at) break
    result.push({
      ...value,
      start: at,
      end,
      length: end - at,
      rest,
      heads: chord.heads.map((head) => ({ ...head })),
      from: !rest && at > chord.start + EPS,
      to: !rest && end < chord.end - EPS,
    })
    at = end
  }
  return result
}

function intervalStart(lane: Chord[], start: number) {
  let lo = 0,
    hi = lane.length
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2)
    if (lane[mid].end <= start + EPS) lo = mid + 1
    else hi = mid
  }
  return lo
}

function lanesForBar(lanes: Chord[][], bar: Limits, choices: Rhythm[]): Voice[] {
  const voices: Voice[] = []
  for (let i = 0; i < lanes.length; i++) {
    const lane = lanes[i]
    const events: Symbol[] = []
    let at = bar.start
    const restUntil = (end: number) => {
      if (end > at + EPS) events.push(...symbols({ start: at, end, heads: [] }, bar, choices, true))
    }
    for (let j = intervalStart(lane, bar.start); j < lane.length && lane[j].start < bar.end - EPS; j++) {
      const chord = lane[j]
      restUntil(chord.start)
      events.push(...symbols(chord, bar, choices, false))
      at = Math.min(bar.end, chord.end)
    }
    if (!events.length) continue
    restUntil(bar.end)
    voices.push({ number: i, events })
  }
  if (!voices.length) {
    const rest: Symbol = {
      start: bar.start,
      end: bar.end,
      length: bar.end - bar.start,
      heads: [],
      rest: true,
      centered: true,
      dotted: false,
      triplet: false,
      denominator: 1,
      from: false,
      to: false,
    }
    voices.push({ number: 0, events: [rest] })
  }
  return voices
}

function applyAccidentals(voices: Voice[], bar: Measure) {
  const symbols = voices
    .flatMap((part) => part.events)
    .filter((sym) => !sym.rest)
    .sort((a, b) => a.start - b.start)
  const accidentalState = new Map<number, number>()
  let current = bar.key
  for (let i = 0; i < symbols.length;) {
    const item = symbols[i]
    let end = i + 1
    while (end < symbols.length && symbols[end].start === item.start) end++
    const key = signatureAt(bar.keyChanges, item.start) ?? bar.key
    if (key !== current) {
      accidentalState.clear()
      current = key
    }
    // Simultaneous chromatic unisons require both signs. The next note
    // on that line also gets a reminder, independent of voice order.
    const simultaneous = new Map<number, Map<number, Head>>()
    for (let j = i; j < end; j++) {
      if (symbols[j].from) continue
      for (const note of symbols[j].heads) {
        const variants = simultaneous.get(note.step) ?? new Map<number, Head>()
        if (!variants.has(note.alter)) variants.set(note.alter, note)
        simultaneous.set(note.step, variants)
      }
    }
    for (const [step, variants] of simultaneous) {
      const previous = accidentalState.get(step) ?? keyAlteration(step, current.fifths)
      for (const note of variants.values()) {
        if (variants.size > 1 || previous !== note.alter) note.accidental = note.alter
        accidentalState.set(step, variants.size > 1 ? Number.NaN : note.alter)
      }
    }
    i = end
  }
}

/** Busy lanes are ordered by release. Among available lanes prefer the
 * lowest existing number, so a single line returns to its original voice. */
function heap(less: (a: number, b: number) => boolean) {
  const data: number[] = []
  return {
    first: () => data[0],
    push(value: number) {
      let i = data.length
      while (i) {
        const parent = (i - 1) >> 1
        if (!less(value, data[parent])) break
        data[i] = data[parent]
        i = parent
      }
      data[i] = value
    },
    take(): number | undefined {
      const first = data[0],
        value = data.pop()
      if (!data.length || value === undefined) return first
      let i = 0
      while (2 * i + 1 < data.length) {
        let child = 2 * i + 1
        if (child + 1 < data.length && less(data[child + 1], data[child])) child++
        if (!less(data[child], value)) break
        data[i] = data[child]
        i = child
      }
      data[i] = value
      return first
    },
  }
}

function organize(notes: Chord[], unisons: Map<string, string[]>) {
  notes.sort((a, b) => a.start - b.start || a.end - b.end || a.heads[0].pitch - b.heads[0].pitch)
  const parts: Chord[][] = []
  const end = (i: number) => parts[i].at(-1)!.end
  const busy = heap((a, b) => end(a) < end(b))
  const free = heap((a, b) => a < b)
  let previous: Chord | undefined
  for (const chord of notes) {
    if (previous && chord.start === previous.start && chord.end === previous.end) {
      const earlier = previous.heads.at(-1)!,
        added = chord.heads[0]
      if (earlier.pitch === added.pitch) {
        const ids = (earlier.unisons ??= [earlier.id])
        ids.push(added.id)
        unisons.set(earlier.id, ids)
        unisons.set(added.id, ids)
      } else previous.heads.push(added)
    } else {
      while (busy.first() !== undefined && end(busy.first()) <= chord.start + EPS) free.push(busy.take()!)
      const lane = free.take() ?? parts.length
      if (lane === parts.length) parts.push([])
      parts[lane].push(chord)
      busy.push(lane)
      previous = chord
    }
  }
  return parts
}

export function pulse(meter: Meter) {
  const beat = (PPQ * 4) / meter.unit
  return meter.unit >= 8 && meter.beats > 3 && meter.beats % 3 === 0 ? beat * 3 : beat
}

const CACHE_LIMIT = 32
/** Only displayed bars are decomposed into glyphs. Each rhythmic voice
 * is nonoverlapping, so binary search finds ties from the preceding bar. */
export class Score {
  readonly map: MeterMap
  readonly first: number
  readonly last: number
  readonly staves: Staff[]
  readonly height: number
  readonly ordered: Note[]
  readonly indices = new Map<string, number>()
  readonly unisons = new Map<string, string[]>()
  readonly maxSlots: number
  private readonly lanes: Chord[][][]
  private readonly cache = new Map<number, Measure>()
  private readonly choices: Rhythm[]

  constructor(
    readonly clip: MidiClip,
    readonly meters: Meter[],
    readonly keys: NonNullable<Song['keys']>,
    readonly grid = 240,
    mode: StaffMode = 'auto',
  ) {
    this.map = new MeterMap(meters)
    this.choices = rhythmChoices(grid)
    this.first = this.map.position(clip.startTick).bar
    const end = clip.startTick + clip.lengthTicks
    const last = this.map.position(end).bar
    this.last = Math.max(this.first, this.map.tickAt(last) >= end - EPS ? last - 1 : last)
    this.maxSlots = meters.reduce((slots, meter) => Math.max(slots, Math.ceil(barTime(meter) / grid)), 1)
    const low = clip.notes.reduce((lo, note) => Math.min(lo, note.pitch), 127)
    const high = clip.notes.reduce((hi, note) => Math.max(hi, note.pitch), 0)
    const clef = clefs(mode, low, clip.notes.length ? high : 60)
    const noteLists: Chord[][] = clef.map(() => [])
    this.ordered = clip.notes.slice().sort((a, b) => a.tick - b.tick || a.pitch - b.pitch)
    const mins = clef.map(() => 0),
      maxes = clef.map(() => 40)
    const marked = clef.map(() => false)
    const stop = this.map.tickAt(this.last + 1)
    for (let index = 0; index < this.ordered.length; index++) {
      const note = this.ordered[index]
      this.indices.set(note.id, index)
      if (note.tick >= clip.lengthTicks) continue
      const pos = clip.startTick + note.tick
      const bar = Math.min(this.last, this.map.position(pos).bar)
      const left = this.map.tickAt(bar),
        right = this.map.tickAt(bar + 1)
      // Quantize within the attack measure. Rounding into the next measure
      // can otherwise hide a tie or put the head in the wrong key.
      const lastSlot = left + Math.max(0, Math.ceil((right - left - EPS) / grid) - 1) * grid
      const start = Math.min(lastSlot, this.round(pos))
      const release = Math.min(end, pos + note.duration)
      let finish = Math.min(stop, Math.max(Math.min(right, start + grid), this.round(release)))
      if (release > right + EPS) {
        const tail = this.map.position(release).bar
        const boundary = this.map.tickAt(tail)
        if (release > boundary + EPS && finish <= boundary + EPS)
          finish = Math.min(stop, this.map.tickAt(tail + 1), boundary + grid)
      }
      const staff = clef.length === 1 || note.pitch >= 60 ? 0 : 1
      if (note.technique) marked[staff] = true
      const key = this.key(start)
      const detail = spell(note.pitch, key.fifths)
      const y = stepY(clef[staff], detail.step)
      mins[staff] = Math.min(mins[staff], y)
      maxes[staff] = Math.max(maxes[staff], y)
      noteLists[staff].push({
        start,
        end: finish,
        heads: [{ ...detail, id: note.id, pitch: note.pitch }],
      })
    }
    this.lanes = noteLists.map((notes) => organize(notes, this.unisons))
    const polyphonic = this.lanes.some((lanes) => lanes.length > 1)
    const triplet = grid === 320 || grid === 160
    let y = polyphonic || triplet ? 68 : 51
    this.staves = clef.map((name, i) => {
      const annotationY = marked[i] ? (i ? y - 15 : 31) : undefined
      if (marked[i]) y += 28
      const top = y - mins[i]
      y = top + maxes[i] + (polyphonic ? (triplet ? 121 : 95) : triplet ? 84 : 61)
      return { top, clef: name, ...(annotationY !== undefined ? { annotationY } : {}) }
    })
    this.height = y - 14
  }

  key(tick: number) {
    return signatureAt(this.keys, tick) ?? plainKey
  }

  note(id: string) {
    const index = this.indices.get(id)
    return index === undefined ? undefined : this.ordered[index]
  }

  round(tick: number) {
    const bar = this.map.position(tick).bar
    const start = this.map.tickAt(bar),
      end = this.map.tickAt(bar + 1)
    return Math.min(end, start + Math.round((tick - start) / this.grid) * this.grid)
  }

  get(number: number) {
    const cached = this.cache.get(number)
    if (cached) return cached
    const start = this.map.tickAt(number),
      end = this.map.tickAt(number + 1)
    const bar = this.engrave(number, start, end)
    if (this.cache.size >= CACHE_LIMIT) this.cache.delete(this.cache.keys().next().value!)
    this.cache.set(number, bar)
    return bar
  }

  /** Oversized print measures may break at a beat. Re-engrave rather
   * than cutting a rendered glyph, so sounding notes receive both ties. */
  segment(number: number, start: number, end: number) {
    const full = this.get(number)
    if (start === full.start && end === full.end) return full
    if (start < full.start || end > full.end || end <= start) throw Error('Invalid printed measure interval.')
    return this.engrave(number, start, end, start > full.start, end < full.end)
  }

  private engrave(number: number, start: number, end: number, continuation = false, continues = false) {
    const meter = signatureAt(this.meters, start)!
    const bar: Measure = {
      number,
      start,
      end,
      meter,
      key: this.key(start),
      keyChanges: changesBetween(this.keys, start, end),
      meterChange: meter.tick === start && number !== this.first,
      group: pulse(meter),
      voices: [],
      clefs: this.staves.map((staff) => staff.clef),
      continuation,
      continues,
    }
    for (const lanes of this.lanes) {
      const voices = lanesForBar(lanes, bar, this.choices)
      if ((continuation || continues) && voices.length === 1 && voices[0].events[0].centered)
        voices[0].events = symbols({ start, end, heads: [] }, bar, this.choices, true)
      applyAccidentals(voices, bar)
      bar.voices.push(voices)
    }
    return bar
  }
}
