import { RATE, type Job } from '../model'
import { check, LIMIT, phase } from './common'
import { Compound } from './compound'
import { leaf, mediaFor } from './media'
import { kind, Objects, type RecordNode } from './objects'
import { gainLane, readCurve, type GainCurve } from './gain'
import type { AafClock, AafIssue, AafMedia, AafRegion, AafSequence, AafTrack } from './types'

const sound = new Set(['01030202-0200-0000-060e-2b3404010101', '78e1ebe1-6cef-11d2-807d-006008143e6f'])
const tc = new Set(['01030201-0100-0000-060e-2b3404010101', '7f275e81-77e5-11d2-807f-006008143e6f'])
const gainOps = new Set(['9d2ea894-0968-11d3-8a38-0050040ef7d2', '9d2ea895-0968-11d3-8a38-0050040ef7d2'])
const gainParameters = new Set([
  'e4962321-2267-11d3-8a4c-0050040ef7d2',
  'e4962320-2267-11d3-8a4c-0050040ef7d2',
])
const dissolve = new Set(['0c3bea41-fc05-11d2-8a29-0050040ef7d2', '0c3bea42-fc05-11d2-8a29-0050040ef7d2'])
const top = '0d010102-0101-0700-060e-2b3404010101'

function frame(seconds: number) {
  const result = Math.round(seconds * RATE)
  check(
    Number.isSafeInteger(result) && Math.abs(result) <= LIMIT.time,
    'AAF position exceeds the project timeline.',
  )
  return result
}
export function timecode(start: number, fps: number, rate: number, drop: boolean): AafClock {
  check(
    Number.isSafeInteger(start) &&
      start >= 0 &&
      Number.isInteger(fps) &&
      fps >= 1 &&
      fps <= 120 &&
      (Math.abs(rate - fps) < 1e-5 || Math.abs(rate - (fps * 1000) / 1001) < 0.001),
    'Invalid or unsupported AAF timecode rate.',
  )
  check(
    !drop || ((fps === 30 || fps === 60) && Math.abs(rate - (fps * 1000) / 1001) < 0.001),
    'Unsupported drop-frame timecode rate.',
  )
  let display = start
  if (drop) {
    const skipped = fps / 15,
      ten = fps * 600 - 9 * skipped,
      minute = fps * 60 - skipped
    display +=
      9 * skipped * Math.floor(start / ten) +
      skipped * Math.max(0, Math.floor(((start % ten) - skipped) / minute))
  }
  const pad = (n: number) => String(Math.floor(n)).padStart(2, '0')
  const label =
    [pad(display / fps / 3600), pad((display / fps / 60) % 60), pad((display / fps) % 60)].join(':') +
    (drop ? ';' : ':') +
    pad(display % fps)
  return { start, fps, rate, drop, label, origin: frame(start / rate) }
}

type Slot = { mob: RecordNode; slot: RecordNode; rate: number; origin: number }
type SoundSlot = { id: number; rate: number; frames: number }
type Fade = { start: number; end: number; power: boolean }
type Effects = { db: number; fadeIn?: Fade; fadeOut?: Fade; channel?: number; curve?: GainCurve }
function duration(node: RecordNode) {
  const units = node.int(0x202)
  check(units >= 0, 'Negative or unknown AAF segment duration.')
  return units
}

async function primaryClock(segment: RecordNode, slot: Slot) {
  let code = segment,
    delay = 0
  if (segment.type === kind.sequence) {
    for (const item of await segment.many(0x1001)) {
      if (item.type === kind.timecode) {
        code = item
        break
      }
      delay += duration(item)
    }
  }
  if (code.type !== kind.timecode) return
  return timecode(code.int(0x1501) + slot.origin - delay, code.int(0x1502), slot.rate, !!code.int(0x1503))
}

class Timeline {
  readonly media = new Map<string, AafMedia>()
  readonly issues: AafIssue[] = []
  readonly tracks: AafTrack[] = []
  clock?: AafClock
  private retrievals = 0
  private regions = 0
  private active = new Set<number>()
  private known = new Map<string, Slot>()
  private soundSlots = new Map<number, SoundSlot[]>()
  private essence = new Map<string, RecordNode>()
  private track!: AafTrack
  constructor(private job: Job) {}
  private step(n = 1) {
    this.job.signal?.throwIfAborted()
    check((this.retrievals += n) <= LIMIT.steps, 'AAF references exceed the processing budget.')
  }
  private notice(track: string, seconds: number, reason: string) {
    check(
      this.issues.length < LIMIT.issues,
      'Too many unsupported timeline items. Export a smaller sequence.',
    )
    this.issues.push({ track, frame: frame(seconds), reason })
  }
  private warn(seconds: number, reason: string) {
    this.notice(this.track.name, seconds, reason)
  }

  async read(header: RecordNode): Promise<AafSequence> {
    check(
      header.type === kind.header && header.int(0x3b01) === 0x4949,
      'Unsupported AAF header or byte order.',
    )
    const container = await header.one(0x3b03)
    check(container.type === kind.content, 'Missing AAF content storage.')
    const mobs = new Map<string, RecordNode>()
    const candidates: RecordNode[] = []
    for (const mob of await container.many(0x1901)) {
      this.step()
      const key = mob.mob(0x4401)
      check(!mobs.has(key), 'Conflicting AAF package identifiers.')
      mobs.set(key, mob)
      if (mob.type === kind.composition) candidates.push(mob)
      const slots = await mob.many(0x4403)
      const lanes: SoundSlot[] = []
      for (const slot of slots) {
        this.step()
        if (slot.type !== kind.timeline) continue
        const id = key + '-' + slot.int(0x4801)
        check(!this.known.has(id), 'Duplicate AAF slot number.')
        const entry = { mob, slot, rate: slot.rate(0x4b01), origin: slot.int(0x4b02, 0) }
        this.known.set(id, entry)
        if (mob.type === kind.source || mob.type === kind.master) {
          const segment = await slot.one(0x4803)
          if (sound.has(segment.uid(0x201)))
            lanes.push({ id: slot.int(0x4801), rate: entry.rate, frames: segment.int(0x202, 0) })
        }
      }
      if (lanes.length) this.soundSlots.set(mob.directory.id, lanes)
    }
    for (const data of await container.many(0x1902)) {
      const key = data.mob(0x2701)
      check(data.type === kind.essence && !this.essence.has(key), 'Inconsistent AAF essence set.')
      this.essence.set(key, data)
    }
    const primary = header.has(0x3b08) ? mobs.get(header.mob(0x3b08)) : undefined
    const selected =
      primary?.type === kind.composition
        ? [primary]
        : candidates.length === 1
          ? candidates
          : candidates.filter((c) => c.uid(0x4408) === top)
    check(selected.length === 1, 'Export a single top-level AAF composition with editable audio.')
    const composition = selected[0]
    const name = leaf(composition.text(0x4402)) || 'Imported AAF'
    const timeline = await composition.many(0x4403)
    check(timeline.length <= LIMIT.slots, 'Too many AAF composition slots.')
    if (composition.has(0x4501))
      this.notice(
        'Sequence',
        0,
        'Composition default fades are omitted. Explicit clip fades and dissolves are read.',
      )
    for (const [i, node] of timeline.entries()) {
      this.step()
      this.job.progress?.(i / timeline.length)
      const number = node.int(0x4801)
      const slot = this.known.get(composition.mob(0x4401) + '-' + number)
      const label = leaf(node.text(0x4802)) || 'Slot ' + number
      if (!slot) {
        this.notice(label, 0, 'Static or event slot omitted.')
        continue
      }
      const segment = await slot.slot.one(0x4803)
      const type = segment.uid(0x201)
      if (tc.has(type)) {
        const code = await primaryClock(segment, slot)
        if (!this.clock && code) this.clock = code
        else this.notice(label, 0, 'Additional or nonstandard timecode was omitted.')
        continue
      }
      if (!sound.has(type)) {
        this.notice(label, 0, 'Non-audio slot omitted.')
        continue
      }
      this.track = { slot: number, name: label, rate: slot.rate, regions: [] }
      await this.visit(segment, slot.rate, -slot.origin / slot.rate, -Infinity, Infinity, { db: 0 })
      if (this.track.regions.length) this.tracks.push(this.track)
      else this.warn(0, 'The slot contained no playable audio.')
    }
    check(this.regions > 0, 'No supported audio clips were found. Ask for a PCM AAF or aligned WAV exports.')
    this.panSplitPairs()
    let lead = 0
    for (const track of this.tracks) for (const r of track.regions) lead = Math.max(lead, -r.start)
    if (lead) {
      for (const track of this.tracks) for (const r of track.regions) r.start += lead
      for (const issue of this.issues) issue.frame += lead
      this.notice(
        'Sequence',
        0,
        'Pre-roll before sequence zero was retained. The original zero is marked ' + lead + ' samples later.',
      )
    }
    this.job.signal?.throwIfAborted()
    this.job.progress?.(1)
    return {
      name,
      lead,
      clock: this.clock,
      tracks: this.tracks,
      issues: this.issues,
      media: [...this.media.values()],
    }
  }

  // An interleaved stereo original may be represented as two independent
  // mono slots. Pan only when the labels, source channels AND edits agree.
  private panSplitPairs() {
    for (let i = 1; i < this.tracks.length; i++) {
      const left = this.tracks[i - 1],
        right = this.tracks[i]
      if (
        !/[ ._-]L$/i.test(left.name) ||
        !/R$/i.test(right.name) ||
        left.name.slice(0, -1) !== right.name.slice(0, -1) ||
        left.regions.length !== right.regions.length
      )
        continue
      if (
        left.regions.every((a, index) => {
          const b = right.regions[index]
          return (
            a.channel === 0 &&
            b.channel === 1 &&
            a.source === b.source &&
            this.media.get(a.source)?.channels === 2 &&
            a.start === b.start &&
            a.length === b.length &&
            Math.abs(a.offsetSeconds - b.offsetSeconds) < 1e-9
          )
        })
      ) {
        left.pan = -1
        right.pan = 1
        this.notice(
          left.name,
          left.regions[0].start / RATE,
          'Matched stereo edits on ' +
            left.name +
            ' and ' +
            right.name +
            ' were panned left and right. Verify the image.',
        )
      }
    }
  }

  private async sequence(
    node: RecordNode,
    rate: number,
    origin: number,
    left: number,
    right: number,
    fx: Effects,
  ) {
    const parts = await node.many(0x1001)
    this.step(parts.length)
    let unit = 0
    for (const [i, item] of parts.entries()) {
      const size = duration(item)
      const before = parts[i - 1],
        after = parts[i + 1]
      if (item.type === kind.transition) {
        check(
          before &&
            after &&
            before.type !== kind.transition &&
            after.type !== kind.transition &&
            size <= duration(before) &&
            size <= duration(after) &&
            item.int(0x1802) >= 0 &&
            item.int(0x1802) <= size,
          'Invalid AAF transition handles.',
        )
        unit -= size
        const op = await item.one(0x1801)
        const key = op.uid(0xb01)
        if (!dissolve.has(key) || op.has(0xb03))
          this.warn(
            origin + unit / rate,
            'Transition ' + (key || 'without an operation ID') + ' approximated by a linear crossfade.',
          )
        continue
      }
      const start = origin + unit / rate
      const end = origin + (unit + size) / rate
      const effects = { ...fx }
      if (before?.type === kind.transition)
        effects.fadeIn = { start, end: start + duration(before) / rate, power: false }
      if (after?.type === kind.transition)
        effects.fadeOut = { start: end - duration(after) / rate, end, power: false }
      if (end > left && start < right) await this.visit(item, rate, start, left, right, effects)
      unit += size
    }
    if (unit !== duration(node))
      this.warn(
        origin,
        'Sequence component lengths differ from the declared duration. Verify the cut points.',
      )
  }

  private async visit(
    node: RecordNode,
    rate: number,
    origin: number,
    begin: number,
    stop: number,
    fx: Effects,
  ): Promise<void> {
    this.step()
    check(
      !this.active.has(node.directory.id) && this.active.size < LIMIT.depth,
      'Circular or excessively nested AAF source references.',
    )
    this.active.add(node.directory.id)
    try {
      const units = duration(node)
      const last = origin + units / rate
      const start = Math.max(begin, origin),
        end = Math.min(stop, units || node.type !== kind.sequence ? last : Infinity)
      if (end <= start) return
      if (node.type === kind.sequence) return await this.sequence(node, rate, origin, start, end, fx)
      if (node.type === kind.filler) return
      if (node.type === kind.selector) {
        this.warn(start, 'Only the selected alternative was imported.')
        return await this.visit(await node.one(0xf01), rate, origin, start, end, fx)
      }
      if (node.type === kind.group) {
        const inputs = await node.many(0xb02)
        const operation = node.uid(0xb01)
        if (inputs.length !== 1) {
          if (node.has(0xb05)) {
            this.warn(start, 'The supplied operation render replaces its original inputs.')
            return await this.visit(await node.one(0xb05), rate, origin, start, end, fx)
          }
          this.warn(
            start,
            'Multi-input or empty operation ' + operation + ' omitted. Its timeline position is retained.',
          )
          return
        }
        let db = fx.db
        let curve = fx.curve
        if (gainOps.has(operation)) {
          const parameters = await node.many(0xb03)
          const parameter = parameters.find((n) => gainParameters.has(n.uid(0x4c01)))
          const value = parameter?.type === kind.constant ? parameter.indirect(0x4d01) : undefined
          if (parameter?.type === kind.varying && !curve) {
            curve = await readCurve(parameter, origin, last)
            if (curve)
              this.warn(
                start,
                'Gain automation converted to editable dB points. Interpolation is approximate.',
              )
            else this.warn(start, 'Unsupported gain automation was bypassed. Request a rendered track.')
          } else if (value === undefined || value < 0)
            this.warn(start, 'Unsupported gain automation was bypassed. Request a rendered track.')
          else db += value === 0 ? -120 : 20 * Math.log10(value)
        } else
          this.warn(
            start,
            'Operation ' + (operation || 'without an ID') + ' was bypassed. Its dry input was retained.',
          )
        check(Number.isFinite(db) && db <= 48, 'AAF clip gain exceeds the supported headroom.')
        return await this.visit(inputs[0], rate, origin, start, end, { ...fx, db: Math.max(-120, db), curve })
      }
      if (node.type !== kind.sourceClip) {
        this.warn(
          start,
          'Unsupported audio segment ' +
            node.directory.classId +
            ' omitted. Verify the gap against an aligned print.',
        )
        return
      }
      const key = node.mob(0x1101)
      const target = this.known.get(key + '-' + node.int(0x1102))
      check(target, 'Missing AAF source package or timeline slot. Export with complete source references.')
      const sourceZero = origin - node.int(0x1201) / rate - target.origin / target.rate
      const next = { ...fx }
      for (const side of ['fadeIn', 'fadeOut'] as const) {
        const code = side === 'fadeIn' ? 0x1202 : 0x1204
        const duration = node.int(code, 0)
        const shape = node.int(code + 1, duration ? 1 : 0)
        check(duration >= 0 && duration <= units, 'Invalid AAF fade length.')
        if (duration && shape) {
          if (shape !== 1 && shape !== 2) this.warn(start, 'Unknown clip fade shape approximated as linear.')
          if (shape === 2) this.warn(start, 'A linear power fade uses the studio’s equal-power curve.')
          if (next[side]) {
            this.warn(start, 'A transition takes priority over an overlapping clip fade.')
            continue
          }
          next[side] =
            side === 'fadeIn'
              ? { start: origin, end: origin + duration / rate, power: shape === 2 }
              : { start: last - duration / rate, end: last, power: shape === 2 }
        }
      }
      const channels = node.ids(0x1103)
      if (channels.length || node.has(0x1104))
        this.warn(start, 'Explicit channel arrays are unsupported. Verify channel order before use.')
      const lanes = this.soundSlots.get(target.mob.directory.id) ?? []
      const physical = target.slot.int(0x4804, 0)
      if (target.mob.type !== kind.source) {
        if (target.mob.type === kind.master && lanes.length > 1 && physical) next.channel = physical - 1
        const segment = await target.slot.one(0x4803)
        const span = duration(segment)
        check(
          start >= sourceZero - 1e-8 && (!span || end <= sourceZero + span / target.rate + 1e-8),
          'AAF reference extends past the available edit handles.',
        )
        return await this.visit(segment, target.rate, sourceZero, start, end, next)
      }
      const slotId = target.slot.int(0x4801)
      const rootDescriptor = await target.mob.one(0x4701)
      const multiple = rootDescriptor.type === kind.multiple
      const reference = multiple ? key + '-' + slotId : key
      let source = this.media.get(reference)
      if (!source) {
        check(this.media.size < LIMIT.sources, 'Too many referenced AAF sources.')
        let descriptor = rootDescriptor
        if (multiple) {
          const options = await descriptor.many(0x3f01)
          const candidates = options.filter((d) => d.int(0x3006, 0) === slotId)
          check(candidates.length === 1, 'Ambiguous AAF multistream source. Supply separate WAV tracks.')
          descriptor = candidates[0]
        }
        source = await mediaFor(
          reference,
          target.mob,
          descriptor,
          this.essence.get(key),
          'Source ' + (this.media.size + 1),
          (msg) => this.warn(start, msg),
        )
        if (descriptor.type === kind.importDescriptor && !multiple) {
          // ImportDescriptor may have only a locator. Consistent per-sample
          // physical sound slots carry the full media shape in this profile.
          const first = lanes[0]
          if (
            first &&
            first.frames > 0 &&
            first.rate >= 1000 &&
            Number.isInteger(first.rate) &&
            lanes.every((lane) => lane.frames === first.frames && lane.rate === first.rate)
          ) {
            source.rate ??= first.rate
            source.frames ??= first.frames
            if (lanes.length > 1 || physical || next.channel !== undefined) source.channels ??= lanes.length
          }
        }
        this.media.set(reference, source)
      }
      if (multiple || source.channels === 1) delete next.channel
      else if (lanes.length > 1) {
        check(lanes.length <= 32, 'Too many physical audio slots for a single AAF source.')
        if (physical) next.channel = physical - 1
        check(
          next.channel !== undefined && next.channel >= 0 && next.channel < (source.channels ?? lanes.length),
          'Ambiguous split-channel AAF source. Request separate WAV tracks with explicit channel numbers.',
        )
      }
      if ((source.channels ?? 0) > 2 && next.channel === undefined)
        this.warn(start, 'Multichannel source uses the first pair. Verify the speaker assignment.')
      this.add(source, start, end, sourceZero, next)
    } finally {
      this.active.delete(node.directory.id)
    }
  }

  private add(source: AafMedia, start: number, end: number, zero: number, fx: Effects) {
    const from = frame(start),
      length = frame(end) - from
    check(length >= 1 && start - zero >= -1e-8, 'Invalid AAF audio source range.')
    check(++this.regions <= LIMIT.clips, 'Too many AAF audio clips.')
    const fadeIn = fx.fadeIn ? Math.min(length, Math.max(0, frame(fx.fadeIn.end) - from)) : 0
    const fadeOut = fx.fadeOut ? Math.min(length, Math.max(0, from + length - frame(fx.fadeOut.start))) : 0
    if (fadeIn && fadeOut && fx.fadeIn?.power !== fx.fadeOut?.power)
      this.warn(start, 'Different fade curves on one clip were approximated as linear.')
    const region: AafRegion = {
      source: source.key,
      start: from,
      length,
      offsetSeconds: Math.max(0, start - zero),
      gainDb: fx.db,
      fadeIn,
      fadeOut,
      power: !!((!fadeIn || fx.fadeIn?.power) && (!fadeOut || fx.fadeOut?.power) && (fadeIn || fadeOut)),
    }
    if (fx.channel !== undefined) region.channel = fx.channel
    if (fx.curve) {
      region.gainPoints = gainLane(fx.curve, from, length, fx.db)
      this.step(region.gainPoints.length)
    }
    const phase = (fade: Fade, t: number) =>
      Math.min(1, Math.max(0, (t - fade.start) / (fade.end - fade.start)))
    if (
      (fx.fadeIn && fadeIn && (start > fx.fadeIn.start || end < fx.fadeIn.end)) ||
      (fx.fadeOut && fadeOut && (end < fx.fadeOut.end || start > fx.fadeOut.start))
    ) {
      region.fadeRange = {
        inStart: fx.fadeIn ? phase(fx.fadeIn, start) : 0,
        inEnd: fx.fadeIn ? phase(fx.fadeIn, end) : 1,
        outStart: fx.fadeOut ? 1 - phase(fx.fadeOut, start) : 1,
        outEnd: fx.fadeOut ? 1 - phase(fx.fadeOut, end) : 0,
      }
    }
    this.track.regions.push(region)
  }
}

export async function inspectLocal(file: Blob, job: Job = {}) {
  const compound = await Compound.open(file, phase(job, 0, 0.28))
  const objects = new Objects(compound)
  const root = await objects.open(compound.root)
  const header = await root.one(2)
  return new Timeline(phase(job, 0.28, 1)).read(header)
}
