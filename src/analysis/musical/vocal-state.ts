import type { AudioClip, Project } from '../../model'
import { checkStretchGeometry } from '../../storage/stretch'
import type { PitchNote } from '../music'
import type { TuningSettings } from './tuning'

/** Input and output boundaries are local timeline samples. The original
 * note coordinates never drift while handles or pitch targets move. */
export type VocalBlock = PitchNote & {
  outStart: number
  outEnd: number
  target?: number
  protect?: boolean
  vibrato?: number
  formant?: number
  automatic?: boolean
}

export type VocalPlan = {
  notes: VocalBlock[]
  settings: TuningSettings
  root: number
  scale: string
  confidence: number
  range: number
  useChords?: boolean
  custom?: number
}

export type Geometry = Pick<
  AudioClip,
  'length' | 'offset' | 'speed' | 'reverse' | 'warp' | 'channel' | 'channelRight'
>
export type VocalEdit = VocalPlan & {
  version: 1
  sourceId: string
  renderedId: string
  /** First native frame retained from the dry asset, including margin. */
  nativeBase: number
  originalHits?: number[]
  geometry: Geometry
  reference: number
}

export const MAX_BLOCKS = 2304
const number = (v: number, min: number, max: number) => Number.isFinite(v) && v >= min && v <= max
const whole = (v: number, min: number, max: number) => Number.isSafeInteger(v) && v >= min && v <= max
function check(value: unknown, reason: string): asserts value {
  if (!value) throw Error('Invalid vocal edit (' + reason + ').')
}

export function checkNotes(notes: VocalBlock[], start: number, end: number) {
  check(Array.isArray(notes) && notes.length > 0 && notes.length <= MAX_BLOCKS, 'note count')
  let left = start,
    prior = start
  function interval(original: number, printed: number) {
    check(whole(original, left, end) && whole(printed, prior, end), 'note order')
    const a = original - left,
      b = printed - prior
    check(a === 0 ? b === 0 : b >= a / 4 && b <= 4 * a, 'timing ratio')
    left = original
    prior = printed
  }
  for (const n of notes) {
    check(
      n &&
        typeof n === 'object' &&
        !Array.isArray(n) &&
        whole(n.start, start, end) &&
        whole(n.outStart, start, end) &&
        whole(n.end, n.start + 1920, end) &&
        whole(n.outEnd, n.outStart + 1920, end),
      'note interval',
    )
    interval(n.start, n.outStart)
    interval(n.end, n.outEnd)
    check(
      whole(n.midi, 0, 127) &&
        number(n.cents, -50.0001, 50.0001) &&
        whole(n.velocity, 1, 127) &&
        number(n.confidence, 0, 1),
      'measured note',
    )
    check(
      (n.target === undefined || (number(n.target, 0, 127) && Math.abs(n.target - n.midi) <= 23.00001)) &&
        (n.formant === undefined || number(n.formant, -12, 12)) &&
        (n.vibrato === undefined || number(n.vibrato, 0, 200)) &&
        (n.protect === undefined || typeof n.protect === 'boolean') &&
        (n.automatic === undefined || typeof n.automatic === 'boolean'),
      'note settings',
    )
    check(
      !n.protect ||
        (n.start === n.outStart &&
          n.end === n.outEnd &&
          n.target === undefined &&
          n.formant === undefined &&
          n.vibrato === undefined),
      'protected timing',
    )
  }
  interval(end, end)
}

/** Compact, passive recipe. Ignore it at runtime after an unrelated trim,
 * remap or render. Neither loading nor validation initiates audio work. */
export function validateVocalEdit(edit: VocalEdit, assets: Project['assets']): void {
  check(edit && typeof edit === 'object' && !Array.isArray(edit) && edit.version === 1, 'version')
  for (const key of [edit.sourceId, edit.renderedId])
    check(typeof key === 'string' && /^[a-f0-9]{64}$/.test(key) && Object.hasOwn(assets, key), 'media')
  const source = assets[edit.sourceId],
    rendered = assets[edit.renderedId]
  check(
    whole(source.channels, 1, 8) &&
      source.channels === rendered.channels &&
      source.rate === rendered.rate &&
      whole(edit.nativeBase, 0, source.frames - rendered.frames),
    'native window',
  )
  const g = edit.geometry
  check(
    g &&
      typeof g === 'object' &&
      whole(g.length, 1, 48000 * 90) &&
      number(g.offset, 0, rendered.frames) &&
      number(g.speed, 0, 1024) &&
      g.speed > 0 &&
      (g.reverse === undefined || typeof g.reverse === 'boolean'),
    'geometry',
  )
  check(
    (g.channel === undefined || whole(g.channel, 0, source.channels - 1)) &&
      (g.channelRight === undefined ||
        (g.channel !== undefined &&
          g.channel !== g.channelRight &&
          whole(g.channelRight, 0, source.channels - 1))),
    'channel assignment',
  )
  const left = g.channel ?? 0,
    right = g.channel === undefined ? Math.min(1, source.channels - 1) : (g.channelRight ?? left)
  check(edit.reference === left || edit.reference === right, 'analysis channel')
  check(
    g.warp === undefined || (Array.isArray(g.warp) && g.warp.length >= 2 && g.warp.length <= 16384),
    'time map',
  )
  try {
    checkStretchGeometry(g, rendered)
  } catch (cause) {
    throw Error('Invalid vocal edit (source mapping).', { cause })
  }
  const s = edit.settings
  check(
    s &&
      number(s.strength, 0, 100) &&
      number(s.flatten, 0, 100) &&
      number(s.transitionMs, 2, 150) &&
      typeof s.formants === 'boolean',
    'correction',
  )
  check(
    whole(edit.root, 0, 11) &&
      whole(edit.range, 0, 3) &&
      number(edit.confidence, 0, 100) &&
      typeof edit.scale === 'string' &&
      edit.scale.length <= 64 &&
      (edit.custom === undefined || whole(edit.custom, 1, 4095)) &&
      (edit.useChords === undefined || typeof edit.useChords === 'boolean'),
    'scale',
  )
  checkNotes(edit.notes, 0, g.length)
  if (edit.originalHits !== undefined) {
    const hits = edit.originalHits
    check(
      Array.isArray(hits) && hits.every((n, i) => whole(n, 0, g.length) && (!i || n >= hits[i - 1])),
      'snap points',
    )
  }
}
