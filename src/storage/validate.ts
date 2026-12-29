import {
  RATE,
  type Asset,
  type Clip,
  type Controller,
  type Instrument,
  type MidiHidden,
  type MidiWindow,
  type Note,
  type Pattern,
  type Project,
  type Revision,
  type Song,
  type StretchSource,
  type Track,
} from '../model'
import { validatePictures } from '../media/video/types'
import { validMatrices } from '../media/batch/state'
import { validatePatchSettings } from '../patch/state'
import { validRelease } from '../release/state'
import { validShow } from '../show/state'
import { validateVocalEdit } from '../analysis/musical/vocal-state'
import { validateBacking } from '../vocal/backing/state'
import { validateWebClap } from '../webclap/state'
import { validateSpatial } from '../spatial/model'
import { validateAdr } from '../adr/state'
import { validArrangement } from '../arrangements/state'
import { validSnapshots } from '../snapshots/state'
import { validateGrooves } from '../groove/state'
import { validateHarmony } from '../harmony/state'
import { validateArticulations } from '../articulations/state'
import { validateMidiRoutes } from '../engine/midi-route'
import { checkStretchGeometry } from './stretch'

/** These limits bound parsing work. They are independent of the DSP's ability
 * to play a given session on the available hardware. */
export const MAX_METADATA = 64 * 1024 ** 2
export const MAX_PAYLOAD = 2 * 1024 ** 4
const MAX_FRAME = 1e12
const RESERVED = new Set(['__proto__', 'constructor', 'prototype'])

export function check(condition: unknown, field: string): asserts condition {
  if (!condition) throw new Error('Invalid mixelry project (' + field + ').')
}

export function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function list<T>(values: T[], field: string): T[] {
  check(Array.isArray(values), field)
  return values
}

export function finite(n: unknown, low = 0, high = MAX_FRAME): n is number {
  return typeof n === 'number' && Number.isFinite(n) && n >= low && n <= high
}

export function integer(n: unknown, low = 0, high = MAX_FRAME): n is number {
  return Number.isSafeInteger(n) && finite(n, low, high)
}

function text(v: unknown, max = 4096): v is string {
  return typeof v === 'string' && v.length <= max && !v.includes('\0')
}

function color(v: unknown) {
  return (
    text(v, 128) &&
    /^(?:#[a-f\d]{3,4}|#[a-f\d]{6}(?:[a-f\d]{2})?|[a-z]+|(?:hsla?|rgba?|oklch)\([0-9.,/ %+-]+\))$/i.test(v)
  )
}

export function safeId(v: unknown): v is string {
  return (
    text(v, 256) &&
    v.trim().length > 0 &&
    v !== '.' &&
    v !== '..' &&
    !RESERVED.has(v) &&
    !/[\\/]/.test(v) &&
    Array.from(v).every((c) => c.charCodeAt(0) >= 32)
  )
}

export function digestId(v: unknown): v is string {
  return typeof v === 'string' && /^[a-f0-9]{64}$/.test(v)
}

function optional<T>(v: T | undefined, valid: (value: T) => boolean) {
  return v === undefined || valid(v)
}

function bool(v: unknown) {
  return typeof v === 'boolean'
}

function db(n: unknown) {
  return finite(n, -240, 120)
}

function unique(seen: Set<string>, id: unknown, field: string) {
  check(safeId(id) && !seen.has(id), field + ' ID')
  seen.add(id)
}

/** Unknown JSON members are kept for future parameters and plug-in state.
 * Reject unsafe dictionary keys, cycles, nonfinite numbers and deep trees. */
export function checkJSON(value: unknown, assetIds?: Set<string>, maxDepth = 48) {
  const path = new Set<object>()
  const limit = Math.min(104, maxDepth)
  let nodes = 0
  function visit(v: unknown, depth: number): void {
    check(depth <= limit && ++nodes <= 10_000_000, 'metadata size')
    if (v == null || bool(v)) return
    if (typeof v === 'string') {
      check(v.length <= 2 ** 22, 'text length')
      if (assetIds && digestId(v)) assetIds.add(v)
      return
    }
    if (typeof v === 'number') {
      check(Number.isFinite(v), 'nonfinite number')
      return
    }
    check(typeof v === 'object' && !path.has(v), 'metadata cycle or invalid type')
    path.add(v)
    if (Array.isArray(v)) {
      for (const item of v) {
        check(item !== undefined, 'empty array element')
        visit(item, depth + 1)
      }
    } else {
      const prototype = Object.getPrototypeOf(v)
      check(prototype === null || prototype === Object.prototype, 'metadata object')
      for (const [key, item] of Object.entries(v)) {
        check(!RESERVED.has(key) && text(key, 1024), 'metadata key')
        visit(item, depth + 1)
      }
    }
    path.delete(v)
  }
  visit(value, 0)
}

export function checkAssets(assets: Project['assets']) {
  check(record(assets), 'assets')
  let bytes = 0
  for (const [id, asset] of Object.entries(assets)) {
    check(digestId(id) && record(asset) && id === asset.id, 'media ID')
    check(
      text(asset.name) && asset.name !== '.' && asset.name !== '..' && !/[\\/]/.test(asset.name),
      'media name',
    )
    check(integer(asset.size, 1, MAX_PAYLOAD), 'media byte length')
    const visual = asset.rate === RATE && ['still', 'video'].includes(asset.metadata?.pictureKind ?? '')
    check(integer(asset.frames, 1) && integer(asset.channels, visual ? 0 : 1, 256), 'media shape')
    check(integer(asset.rate, 1, 1_536_000) && text(asset.codec, 128), 'media format')
    check(
      optional(asset.bits, (n) => integer(n, 0, 128)) && optional(asset.incomplete, bool),
      'media details',
    )
    if (asset.metadata) {
      check(
        record(asset.metadata) && Object.values(asset.metadata).every((v) => text(v, 2 ** 22)),
        'media tags',
      )
    }
    bytes += asset.size
    check(bytes <= MAX_PAYLOAD, 'media size')
  }
  return bytes
}

function params(values: unknown) {
  check(record(values) && Object.values(values).every((n) => finite(n, -MAX_FRAME)), 'processor parameters')
}

function media(assets: Project['assets'], id: string): Asset {
  check(digestId(id) && Object.hasOwn(assets, id), 'missing asset reference')
  check(assets[id].channels > 0, 'source has no audio channels')
  return assets[id]
}

/** The retained mapping belongs to a specific full render. The current clip
 * may have been trimmed since printing, so check the full file's frame
 * count rather than the timeline selection. A byte-identical output can
 * legitimately share a digest with the root. */
function checkStretch(source: StretchSource, render: Asset, assets: Project['assets']) {
  check(record(source) && source.rendered === render.id, 'stale stretch render')
  if (source.pitch !== undefined) {
    const p = source.pitch
    check(
      record(p) && finite(p.semitones, -24, 24) && optional(p.formant, (n) => finite(n, -24, 24)),
      'stretch pitch',
    )
    if (p.points !== undefined) {
      check(Array.isArray(p.points) && p.points.length > 0 && p.points.length <= 65536, 'stretch pitch curve')
      let last = -1
      for (const point of p.points) {
        check(
          record(point) && finite(point.at, 0, 1) && point.at > last && finite(point.semitones, -24, 24),
          'stretch pitch point',
        )
        last = point.at
      }
    }
  }
  const original = media(assets, source.assetId)
  check(
    optional(source.renderOffset, (phase) => finite(phase, 0, 1) && phase < 1),
    'stretch render offset',
  )
  check(
    integer(source.renderedLength, 1) &&
      original.channels === render.channels &&
      original.rate === render.rate &&
      Math.max(1, Math.round((source.renderOffset ?? 0) + (source.renderedLength * render.rate) / RATE)) ===
        render.frames,
    'stretch render shape',
  )
  try {
    checkStretchGeometry(source, original)
  } catch (cause) {
    throw new Error('Invalid mixelry project (stretch source geometry).', { cause })
  }
}

function checkClip(clip: Clip, assets: Project['assets'], clipIds: Set<string>) {
  check(record(clip), 'clip')
  unique(clipIds, clip.id, 'clip')
  if (clip.automation !== undefined) checkLanes(clip.automation)
  if (clip.fadeRange !== undefined) {
    const r = clip.fadeRange
    check(
      record(r) &&
        finite(r.inStart, 0, 1) &&
        finite(r.inEnd, 0, 1) &&
        finite(r.outStart, 0, 1) &&
        finite(r.outEnd, 0, 1),
      'fade phase',
    )
  }
  check(text(clip.name) && optional(clip.color, color), 'clip name or color')
  check(integer(clip.start) && integer(clip.length, 1), 'clip range')
  check(finite(clip.fadeIn) && finite(clip.fadeOut) && db(clip.gainDb), 'clip level or fades')
  check(optional(clip.muted, bool) && optional(clip.group, safeId), 'clip settings')
  check(
    optional(clip.fadeShape, (shape) => ['linear', 'power', 'smooth'].includes(shape)),
    'clip fade shape',
  )
  check(
    optional(clip.startTick, finite) && optional(clip.lengthTicks, (n) => finite(n) && n > 0),
    'clip ticks',
  )
  if (clip.kind === 'audio') {
    const asset = media(assets, clip.assetId)
    if (clip.stretchSource !== undefined) checkStretch(clip.stretchSource, asset, assets)
    check(
      optional(clip.linkedStretch, (v) => finite(v, 1 / 1024, 1024)),
      'linked stretch ratio',
    )
    if (clip.vocalEdit !== undefined) validateVocalEdit(clip.vocalEdit, assets)
    if (clip.backing !== undefined) validateBacking(clip.backing, assets)
    if (clip.webclap !== undefined) validateWebClap(clip.webclap)
    if (clip.vstPrint !== undefined) {
      check(clip.webclap === undefined, 'one processor print')
      validateWebClap(clip.vstPrint)
    }
    check(
      finite(clip.offset, 0, asset.frames) && finite(clip.speed, 0, 1024) && clip.speed > 0,
      'audio source bounds',
    )
    check(
      optional(clip.channel, (n) => integer(n, 0, asset.channels - 1)) &&
        optional(
          clip.channelRight,
          (n) => clip.channel !== undefined && clip.channel !== n && integer(n, 0, asset.channels - 1),
        ) &&
        optional(clip.reverse, bool),
      'audio mapping',
    )
    if (clip.take !== undefined) {
      check(
        record(clip.take) &&
          safeId(clip.take.group) &&
          integer(clip.take.index) &&
          optional(clip.take.pass, (v) => integer(v, 1)) &&
          finite(clip.take.rating, 0, 5),
        'take info',
      )
    }
    if (clip.hits !== undefined)
      check(
        list(clip.hits, 'transients').every(
          (n, i) => integer(n, 0, clip.length) && (!i || n >= clip.hits![i - 1]),
        ),
        'transient order',
      )
    if (clip.warp !== undefined) {
      let previous = -1
      for (const pin of list(clip.warp, 'warp anchors')) {
        check(record(pin) && finite(pin.frame) && pin.frame > previous && finite(pin.source), 'warp mapping')
        previous = pin.frame
      }
    }
    return
  }
  check(
    clip.kind === 'midi' && finite(clip.startTick) && finite(clip.lengthTicks) && clip.lengthTicks > 0,
    'MIDI bounds',
  )
  check(optional(clip.patternName, text), 'pattern name')
  const window = clip.midiWindow
  if (window !== undefined)
    check(
      record(window) &&
        finite(window.before) &&
        finite(window.after) &&
        window.before + window.after > 0 &&
        finite(window.before + clip.lengthTicks + window.after),
      'MIDI window',
    )
  checkNotes(clip, clip.lengthTicks, window, window?.active)
  if (clip.variations !== undefined) {
    for (const pattern of list(clip.variations, 'pattern variations')) {
      check(record(pattern) && text(pattern.name), 'pattern variation')
      checkNotes(pattern, clip.lengthTicks, window, pattern.midiHidden)
    }
  }
}

export function validMidiDivision(value: unknown): value is number {
  return (
    integer(value, 1, 0xffff) &&
    (value < 0x8000 || ([24, 25, 29, 30].includes(256 - (value >> 8)) && (value & 255) > 0))
  )
}

export function validMidiOffset(value: unknown): value is number[] {
  if (!Array.isArray(value) || value.length !== 5) return false
  const [hour, minute, second, frame, subframe] = value
  if (
    !integer(hour, 0, 127) ||
    (hour & 31) > 23 ||
    !integer(minute, 0, 59) ||
    !integer(second, 0, 59) ||
    !integer(subframe, 0, 99)
  )
    return false
  const format = hour >> 5
  if (!integer(frame, 0, [23, 24, 29, 29][format])) return false
  return format !== 2 || minute % 10 === 0 || second !== 0 || frame >= 2
}
const midiOrder = (v: unknown) => integer(v, 0, 2_000_000)

function checkNote(note: Note, ids: Set<string>) {
  check(record(note), 'note')
  unique(ids, note.id, 'note')
  check(finite(note.tick) && finite(note.duration) && note.duration > 0, 'note time')
  check(integer(note.pitch, 0, 127) && finite(note.velocity, 1, 127), 'note pitch or velocity')
  check(
    optional(note.releaseVelocity, (value) => integer(value, 0, 127)),
    'note release velocity',
  )
  check(
    optional(note.smfOn, midiOrder) &&
      optional(note.smfOff, midiOrder) &&
      optional(note.smfOffAsOn, bool) &&
      optional(note.smfZero, (v) => finite(v) && v > 0),
    'SMF note timing',
  )
  check(
    optional(note.channel, (c) => integer(c, 0, 16)) && optional(note.probability, (p) => finite(p, 0, 1)),
    'note options',
  )
}
function checkController(event: Controller) {
  check(record(event) && finite(event.tick) && integer(event.channel, 0, 16), 'controller time or channel')
  check(integer(event.cc, -128, 16_383) && finite(event.value, -16_384, 16_383), 'controller value')
  check(optional(event.smfOrder, midiOrder), 'SMF controller order')
}

function checkNotes(
  clip: Pick<Pattern, 'notes' | 'controllers'>,
  length: number,
  window?: MidiWindow,
  hidden?: MidiHidden,
) {
  const ids = new Set<string>()
  for (const note of list(clip.notes, 'MIDI notes')) checkNote(note, ids)
  for (const event of list(clip.controllers, 'MIDI controllers')) checkController(event)
  if (hidden === undefined) return
  check(window && record(hidden), 'MIDI hidden events')
  const start = window.before,
    end = start + length,
    total = end + window.after
  const tolerance = Math.max(1e-7, total * Number.EPSILON * 16)
  const cuts = new Set<string>()
  if (hidden.cuts !== undefined)
    for (const cut of list(hidden.cuts, 'MIDI cut notes')) {
      check(
        record(cut) &&
          finite(cut.tick, 0, end + tolerance) &&
          finite(cut.duration) &&
          cut.duration > 0 &&
          cut.tick + cut.duration >= start - tolerance,
        'MIDI cut note timing',
      )
      // An erased note can leave an inert timing record until the next trim.
      // It contains no payload with which to recreate the removed note.
      unique(cuts, cut.id, 'MIDI cut note')
    }
  let previous = -1
  if (hidden.notes !== undefined)
    for (const item of list(hidden.notes, 'MIDI hidden notes')) {
      check(record(item) && integer(item.index, previous + 1, 10_000_000), 'MIDI hidden note order')
      previous = item.index
      checkNote(item.note, ids)
      const n = item.note
      check(
        !cuts.has(n.id) &&
          ((window.before > 0 && n.tick < start && n.tick + n.duration <= start + tolerance) ||
            (window.after > 0 && n.tick >= end - tolerance && n.tick < total)),
        'MIDI hidden note placement',
      )
    }
  previous = -1
  if (hidden.controllers !== undefined)
    for (const item of list(hidden.controllers, 'MIDI hidden controllers')) {
      check(record(item) && integer(item.index, previous + 1, 10_000_000), 'MIDI hidden controller order')
      previous = item.index
      checkController(item.event)
      const t = item.event.tick
      check(
        (window.before > 0 && t < start) ||
          (window.after > 0 && t >= end - tolerance && t <= total + tolerance),
        'MIDI hidden controller placement',
      )
    }
}

function checkInstrument(instrument: Instrument, assets: Project['assets'], depth = 0) {
  check(depth <= 8, 'instrument layer depth')
  check(record(instrument) && safeId(instrument.type), 'instrument')
  params(instrument.params)
  check(
    optional(instrument.stateVersion, (n) => integer(n, 0, 0xffffffff)),
    'instrument state version',
  )
  if (instrument.assetId !== undefined)
    check(media(assets, instrument.assetId).channels > 0, 'sampler audio source')
  if (instrument.outputs !== undefined) {
    check(record(instrument.outputs), 'instrument outputs')
    for (const [pitch, target] of Object.entries(instrument.outputs)) {
      check(integer(+pitch, 0, 127) && String(+pitch) === pitch && safeId(target), 'drum output')
    }
  }
  if (instrument.zones !== undefined) {
    for (const zone of list(instrument.zones, 'instrument zones')) {
      check(record(zone), 'sample zone')
      const source = media(assets, zone.assetId)
      check(source.channels > 0, 'zone audio source')
      check(
        optional(zone.channel, (n) => integer(n, 0, source.channels - 1)) &&
          optional(
            zone.channelRight,
            (n) => zone.channel !== undefined && zone.channel !== n && integer(n, 0, source.channels - 1),
          ),
        'sample channels',
      )
      check(
        integer(zone.root, 0, 127) && integer(zone.low, 0, 127) && integer(zone.high, zone.low, 127),
        'zone pitch',
      )
      check(
        integer(zone.minVelocity ?? 0, 0, 127) &&
          integer(zone.maxVelocity ?? 127, zone.minVelocity ?? 0, 127),
        'zone velocity',
      )
      const start = zone.offset ?? 0,
        end = zone.end ?? source.frames
      check(
        finite(start, 0, source.frames) && finite(end, start, source.frames) && end > start,
        'zone bounds',
      )
      if (zone.loopStart !== undefined || zone.loopEnd !== undefined) {
        check(
          finite(zone.loopStart, start, end) &&
            finite(zone.loopEnd, zone.loopStart, end) &&
            zone.loopEnd > zone.loopStart,
          'zone loop',
        )
      }
      check(
        optional(zone.tune, (value) => finite(value, -12000, 12000)) &&
          optional(zone.pan, (value) => finite(value, -1, 1)) &&
          optional(zone.gainDb, db) &&
          optional(zone.group, integer) &&
          optional(zone.roundRobin, integer),
        'zone settings',
      )
    }
  }
  if (instrument.layers !== undefined) {
    for (const layer of list(instrument.layers, 'instrument layers'))
      checkInstrument(layer, assets, depth + 1)
  }
}

function checkTrack(track: Track, assets: Project['assets'], clipIds: Set<string>) {
  validatePatchSettings(track)
  check(text(track.name) && color(track.color) && text(track.output, 256), 'track name, color or output')
  check(db(track.gainDb) && optional(track.trimDb, db) && finite(track.pan, -1, 1), 'track gain or pan')
  check(
    optional(track.panMode, (mode) => ['balance', 'dual', 'mono'].includes(mode)) &&
      optional(track.panRight, (value) => finite(value, -1, 1)) &&
      optional(track.panLaw, (value) => [0, -3, -4.5, -6].includes(value)),
    'pan settings',
  )
  check(
    bool(track.muted) && bool(track.solo) && optional(track.polarity, bool) && optional(track.soloSafe, bool),
    'track switches',
  )
  check(optional(track.locked, bool) && optional(track.hidden, bool), 'track options')
  check(
    optional(track.faderGroup, text) &&
      optional(track.group, text) &&
      optional(track.folder, text) &&
      optional(track.icon, (value) => text(value, 128)),
    'track labels',
  )
  check(
    optional(track.width, (n) => finite(n, -100, 100)) && optional(track.height, (n) => finite(n, 1, 4096)),
    'track dimensions',
  )
  if (track.instrument !== undefined) {
    checkInstrument(track.instrument, assets)
  }
  if (track.midiInput !== undefined) {
    const m = track.midiInput
    check(
      record(m) &&
        safeId(m.trackId) &&
        integer(m.transpose, -127, 127) &&
        finite(m.velocity, 0, 2) &&
        optional(m.channel, (n) => integer(n, 0, 15)),
      'linked MIDI source',
    )
  }
  for (const clip of list(track.clips, 'clips')) checkClip(clip, assets, clipIds)
  check(optional(track.playlistName, text) && optional(track.playlistId, safeId), 'active playlist')
  if (track.playlists !== undefined) {
    check(track.kind === 'instrument' || track.kind === 'audio', 'playlists on a source track')
    const ids = new Set<string>()
    if (track.playlistId) ids.add(track.playlistId)
    for (const entry of list(track.playlists, 'playlists')) {
      check(record(entry) && text(entry.name), 'playlist')
      unique(ids, entry.id, 'playlist')
      for (const clip of list(entry.clips, 'playlist clips')) checkClip(clip, assets, clipIds)
    }
  }
  const fxIds = new Set<string>()
  for (const effect of list(track.effects, 'effects')) {
    check(record(effect) && safeId(effect.type) && bool(effect.enabled), 'effect')
    unique(fxIds, effect.id, 'effect')
    params(effect.params)
    check(
      optional(effect.stateVersion, (n) => integer(n, 0, 0xffffffff)),
      'effect state version',
    )
    check(
      optional(effect.wet, (n) => finite(n, 0, 1)),
      'effect mix',
    )
    check(
      optional(effect.parallel, safeId) && optional(effect.safeBypass, bool) && optional(effect.locked, bool),
      'parallel chain or bypass',
    )
    if (effect.assetId !== undefined) media(assets, effect.assetId)
  }
  for (const send of list(track.sends, 'sends')) {
    check(record(send) && safeId(send.to) && db(send.db) && bool(send.pre), 'send')
  }
  if (track.macros !== undefined) {
    const ids = new Set<string>()
    for (const macro of list(track.macros, 'macros')) {
      check(record(macro) && text(macro.name) && finite(macro.value, 0, 1), 'macro value')
      unique(ids, macro.id, 'macro')
      for (const target of list(macro.targets, 'macro targets'))
        check(
          record(target) &&
            text(target.param) &&
            !target.param.startsWith('macro:') &&
            finite(target.amount, -MAX_FRAME),
          'macro target',
        )
    }
  }
  checkLanes(track.automation)
}
function checkLanes(lanes: Track['automation']) {
  for (const lane of list(lanes, 'automation lanes')) {
    check(record(lane) && text(lane.param, 512) && optional(lane.disabled, bool), 'automation target')
    if (lane.mod !== undefined) {
      const m = lane.mod
      check(
        record(m) &&
          ['follower', 'cc', 'notes'].includes(m.source) &&
          safeId(m.trackId) &&
          finite(m.depth, -MAX_FRAME) &&
          optional(m.channel, (n) => integer(n, 0, 15)) &&
          optional(m.cc, (n) => integer(n, 0, 127)) &&
          optional(m.bipolar, bool) &&
          optional(m.attack, finite) &&
          optional(m.release, finite),
        'modulator',
      )
    }
    if (lane.lfo !== undefined) {
      const lfo = lane.lfo
      check(
        record(lfo) &&
          ['sine', 'triangle', 'square', 'saw'].includes(lfo.shape) &&
          finite(lfo.depth, -MAX_FRAME) &&
          finite(lfo.periodTicks) &&
          lfo.periodTicks > 0 &&
          optional(lfo.phase, (phase) => finite(phase, -MAX_FRAME)),
        'automation LFO',
      )
    }
    let last = -1
    for (const point of list(lane.points, 'automation points')) {
      check(record(point) && finite(point.frame) && point.frame >= last, 'automation order')
      check(finite(point.value, -MAX_FRAME) && finite(point.curve, -1, 1), 'automation value')
      check(
        optional(point.phaseStart, (n) => finite(n, 0, 1)) &&
          optional(point.phaseEnd, (n) => finite(n, 0, 1)) &&
          (point.phaseStart ?? 0) < (point.phaseEnd ?? 1),
        'automation curve interval',
      )
      last = point.frame
    }
  }
}

function originalTrack(track: Track, assets: Project['assets'], ids: Set<string>) {
  const source = track.frozen
  check(
    track.kind === 'audio' && record(source) && (source.kind === 'audio' || source.kind === 'instrument'),
    'frozen source',
  )
  const original: Track = {
    ...track,
    kind: source.kind,
    clips: source.clips,
    effects: source.effects,
    automation: source.automation,
    trimDb: source.trimDb,
    polarity: source.polarity,
    instrument: source.instrument,
    frozen: undefined,
    playlists: undefined,
  }
  checkTrack(original, assets, ids)
  check(!source.effects.some((effect) => effect.sidechain !== undefined), 'frozen sidechain')
  function singleOutput(instrument: Instrument) {
    check(!Object.keys(instrument.outputs ?? {}).length, 'frozen instrument outputs')
    for (const layer of instrument.layers ?? []) singleOutput(layer)
  }
  if (source.instrument) singleOutput(source.instrument)
  return original
}

/** Check the complete dependency graph, including sends and sidechains.
 * Kahn's algorithm keeps a deeply nested session off the JS call stack. */
function checkGraph(tracks: Track[]) {
  const nodes = new Map(tracks.map((track) => [track.id, { id: track.id, inputs: 0, next: [] as string[] }]))
  function connect(source: string, dest: string) {
    const from = nodes.get(source),
      to = nodes.get(dest)
    check(from && to, 'unknown routing target')
    from.next.push(dest)
    to.inputs++
  }
  function connectInstrument(source: string, instrument: Instrument) {
    for (const target of Object.values(instrument.outputs ?? {})) connect(source, target)
    for (const layer of instrument.layers ?? []) connectInstrument(source, layer)
  }
  for (const track of tracks) {
    if (track.kind !== 'master') connect(track.id, track.output)
    if (track.instrument) connectInstrument(track.id, track.instrument)
    for (const send of track.sends) connect(track.id, send.to)
    for (const effect of track.effects) {
      if (effect.sidechain !== undefined) connect(effect.sidechain, track.id)
    }
    for (const l of track.automation)
      if (l.mod) {
        check(nodes.has(l.mod.trackId), 'modulation source')
        if (l.mod.source === 'follower') connect(l.mod.trackId, track.id)
      }
  }
  const queue = [...nodes.values()].filter((node) => node.inputs === 0)
  for (const node of queue) {
    for (const id of node.next) {
      const next = nodes.get(id)!
      if (--next.inputs === 0) queue.push(next)
    }
  }
  check(queue.length === nodes.size, 'routing feedback cycle')
}

function validFollow(action: unknown) {
  return (
    record(action) &&
    (action.kind === 'next' || action.kind === 'stop' || (action.kind === 'scene' && safeId(action.sceneId)))
  )
}

function checkSong(song: Song, assets: Project['assets']) {
  check(record(song) && song.rate === RATE && text(song.name) && text(song.notes, 2 ** 22), 'song properties')
  check(optional(song.renderSets, validMatrices), 'batch export recipes')
  check(
    optional(song.show, (s) => validShow(s, assets)),
    'live show',
  )
  check(
    optional(song.release, (value) => validRelease(value, assets)),
    'release masters',
  )
  check(optional(song.mixerSnapshots, validSnapshots), 'mixer snapshots')
  if (song.smf !== undefined)
    check(
      record(song.smf) &&
        validMidiDivision(song.smf.division) &&
        optional(song.smf.offset, validMidiOffset) &&
        optional(song.smf.endTick, (v) => finite(v)),
      'SMF timebase',
    )
  if (song.clickSettings) {
    const click = song.clickSettings
    check(
      record(click) &&
        finite(click.accent, -120, 0) &&
        finite(click.level, -120, 0) &&
        integer(click.subdivisions, 1, 8) &&
        finite(click.highHz, 20, 20000) &&
        finite(click.lowHz, 20, 20000),
      'click settings',
    )
  }
  check(
    optional(song.loopFade, (n) => integer(n, 0, RATE)),
    'loop edge fade',
  )
  check(
    record(song.loop) &&
      bool(song.loopEnabled) &&
      integer(song.loop.start) &&
      integer(song.loop.end, song.loop.start + 1),
    'loop',
  )
  for (const map of [song.tempo, song.meters]) {
    check(Array.isArray(map) && map[0]?.tick === 0, 'initial tempo or meter')
    let last = -1
    for (const node of map) {
      check(record(node) && finite(node.tick) && node.tick > last, 'tempo or meter order')
      last = node.tick
    }
  }
  for (const node of song.tempo)
    check(
      finite(node.bpm, 1, 1000) &&
        optional(node.ramp, bool) &&
        optional(node.endBpm, (v) => finite(v, 1, 1000)),
      'tempo',
    )
  if (song.keys !== undefined) {
    let previous = -1
    for (const key of list(song.keys, 'keys')) {
      check(
        record(key) &&
          finite(key.tick) &&
          key.tick >= previous &&
          integer(key.fifths, -7, 7) &&
          bool(key.minor),
        'key signature',
      )
      previous = key.tick
    }
  }
  for (const meter of song.meters) {
    check(integer(meter.beats, 1, 256) && integer(meter.unit, 1, 1024), 'meter')
    check(
      optional(meter.smfClocks, (v) => integer(v, 0, 255)) &&
        optional(meter.smfThirtySeconds, (v) => integer(v, 0, 255)),
      'SMF meter',
    )
  }
  const markers = new Set<string>()
  for (const marker of list(song.markers, 'markers')) {
    check(
      record(marker) && text(marker.name) && integer(marker.frame) && optional(marker.color, color),
      'marker',
    )
    check(
      optional(marker.end, (n) => integer(n, marker.frame)),
      'marker end',
    )
    unique(markers, marker.id, 'marker')
    check(optional(marker.smfCue, bool), 'SMF cue')
  }
  const tracks = new Set<string>(['master']),
    clips = new Set<string>()
  check(record(song.master) && song.master.kind === 'master' && song.master.id === 'master', 'master')
  check(song.master.frozen === undefined, 'frozen master')
  checkTrack(song.master, assets, clips)
  for (const track of list(song.tracks, 'tracks')) {
    check(record(track) && ['audio', 'instrument', 'bus', 'return'].includes(track.kind), 'track type')
    unique(tracks, track.id, 'track')
    checkTrack(track, assets, clips)
  }
  for (const marker of song.markers)
    if (marker.trackIds !== undefined) {
      const ids = new Set<string>()
      const scoped = list(marker.trackIds, 'region groups')
      check(marker.end !== undefined && scoped.length > 0, 'region group scope')
      for (const key of scoped) {
        check(key !== 'master' && tracks.has(key), 'region group track')
        unique(ids, key, 'region group track')
      }
    }
  if (song.collapsedFolders !== undefined)
    check(
      list(song.collapsedFolders, 'folded folders').every((v) => text(v)),
      'folder list',
    )
  checkGraph([...song.tracks, song.master])
  validateMidiRoutes(song)
  if (song.references !== undefined) {
    const refs = new Set<string>()
    for (const ref of list(song.references, 'references')) {
      check(record(ref) && integer(ref.start) && integer(ref.offset) && db(ref.gainDb), 'reference settings')
      unique(refs, ref.id, 'reference')
      const asset = media(assets, ref.assetId)
      check(asset.channels > 0 && ref.offset < asset.frames, 'reference audio')
    }
  }
  if (song.collection !== undefined) {
    const ids = new Set<string>()
    for (const item of list(song.collection, 'audio collection')) {
      check(
        record(item) && digestId(item.assetId) && media(assets, item.assetId).channels > 0,
        'library asset',
      )
      unique(ids, item.assetId, 'library entry')
      check(
        optional(item.favorite, bool) &&
          optional(item.rating, (v) => integer(v, 0, 5)) &&
          optional(item.tags, (v) => Array.isArray(v) && v.every((x) => text(x, 256))) &&
          optional(item.collection, text) &&
          optional(item.bpm, (v) => finite(v, 1, 1000)) &&
          optional(item.key, (v) => integer(v, 0, 11)) &&
          optional(item.license, text),
        'asset properties',
      )
    }
  }
  for (const c of [song.cue, song.cueB]) {
    if (c === undefined) continue
    check(
      record(c) &&
        optional(c.name, (v) => text(v, 128)) &&
        record(c.tracks) &&
        db(c.gainDb) &&
        optional(c.click, bool),
      'monitor mix',
    )
    for (const [key, send] of Object.entries(c.tracks)) {
      check(tracks.has(key) && record(send) && db(send.db) && bool(send.pre), 'cue route')
    }
  }
  if (song.vcas !== undefined) {
    const ids = new Set<string>()
    for (const group of list(song.vcas, 'VCA groups')) {
      check(record(group) && text(group.name) && db(group.gainDb) && optional(group.muted, bool), 'VCA')
      unique(ids, group.id, 'VCA')
      const members = new Set<string>()
      for (const key of list(group.members, 'VCA members')) {
        check(tracks.has(key) && key !== 'master', 'VCA target')
        unique(members, key, 'VCA member')
      }
      checkLanes(group.automation)
    }
  }
  if (song.liveSets !== undefined) {
    const ids = new Set<string>()
    const channels = new Map(song.tracks.map((t) => [t.id, t]))
    for (const set of list(song.liveSets, 'live sets')) {
      check(record(set) && text(set.name), 'live set')
      unique(ids, set.id, 'set')
      for (const scene of list(set.scenes, 'scenes')) {
        check(
          record(scene) && text(scene.name) && optional(scene.mapping, (n) => integer(n, 0, 127)),
          'scene',
        )
        unique(ids, scene.id, 'scene')
        const included = new Set<string>()
        for (const cell of list(scene.cells, 'cells')) {
          check(record(cell) && safeId(cell.trackId) && channels.has(cell.trackId), 'cell track')
          unique(ids, cell.id, 'cell')
          unique(included, cell.trackId, 'scene track')
          check(
            ['once', 'gate', 'toggle'].includes(cell.mode) &&
              bool(cell.loop) &&
              db(cell.gainDb) &&
              integer(cell.cycles, 1, 128) &&
              optional(cell.mapping, (n) => integer(n, 0, 127)) &&
              optional(cell.follow, (v) => v === 'next' || v === 'stop') &&
              optional(
                cell.followRule,
                (rule) =>
                  cell.follow === undefined &&
                  record(rule) &&
                  validFollow(rule.a) &&
                  optional(rule.b, validFollow) &&
                  integer(rule.weight, 0, 100),
              ),
            'cell configuration',
          )
          const content = list(cell.clips, 'cell clips')
          check(content.length > 0, 'empty slot data')
          for (const clip of content) checkClip(clip, assets, clips)
        }
      }
    }
  }
  validatePictures(song, assets)
  if (song.tracks.some((track) => track.frozen !== undefined)) {
    const unfrozen = song.tracks.map((track) =>
      track.frozen === undefined ? track : originalTrack(track, assets, clips),
    )
    validatePictures({ ...song, tracks: unfrozen }, assets)
  }
  validateGrooves(song)
  validateHarmony(song)
  validateArticulations(song)
  validateSpatial(song)
  validateAdr(song, assets)
}

export type RevisionLink = Pick<Revision, 'id' | 'parent'>

export function checkRevisions(head: string, revisions: RevisionLink[]) {
  const parents = new Map<string, string | null>()
  for (const link of list(revisions, 'history')) {
    check(record(link) && safeId(link.id) && !parents.has(link.id), 'duplicate or invalid revision')
    check(link.parent === null || safeId(link.parent), 'revision parent')
    parents.set(link.id, link.parent)
  }
  check(parents.has(head), 'revision head')
  const visited = new Set<string>()
  for (const id of parents.keys()) {
    const path = new Set<string>()
    let next: string | null = id
    while (next !== null && !visited.has(next)) {
      check(parents.has(next), 'missing revision parent')
      check(!path.has(next), 'revision cycle')
      path.add(next)
      next = parents.get(next)!
    }
    for (const entry of path) visited.add(entry)
  }
}

export function checkRevision(revision: Revision, assets: Project['assets']) {
  check(record(revision) && text(revision.label) && text(revision.branch), 'revision label or branch')
  check(finite(revision.time, 0, Number.MAX_SAFE_INTEGER), 'revision timestamp')
  check(optional(revision.snapshot, text) && optional(revision.note, (v) => text(v, 2 ** 22)), 'snapshot')
  if (revision.tags !== undefined)
    check(
      list(revision.tags, 'revision tags').every((v) => text(v)),
      'tags',
    )
  check(optional(revision.arrangement, validArrangement), 'arrangement range')
  checkSong(revision.song, assets)
}

export function checkProjectShape(project: Omit<Project, 'revisions'>) {
  check(record(project) && safeId(project.id) && safeId(project.head), 'project or revision ID')
  if (project.schema !== 1)
    throw new Error(
      'This project uses an unsupported schema. Keep the original file and try a newer version of mixelry.',
    )
  checkAssets(project.assets)
}

export function validateProject(input: unknown): asserts input is Project {
  checkJSON(input)
  const project = input as Project
  checkProjectShape(project)
  checkRevisions(project.head, project.revisions)
  for (const revision of project.revisions) checkRevision(revision, project.assets)
}
