import { RATE, type Asset, type AudioClip } from '../../model'
import { checkStretchGeometry } from '../../storage/stretch'

export const maxPhrase = 90 * RATE
export const maxAnchors = 512
export const maxNotes = 4096
export const maxParts = 4
export const scales = [
  'Major',
  'Minor',
  'Dorian',
  'Harmonic minor',
  'Pentatonic',
  'Blues',
  'Minor pentatonic',
  'Mixolydian',
] as const
export type Scale = (typeof scales)[number]
export type Mapping = Pick<
  AudioClip,
  'assetId' | 'length' | 'offset' | 'speed' | 'reverse' | 'warp' | 'channel' | 'channelRight'
>
export type Source = Mapping & { name: string; start: number }
export type Anchor = { lead: number; take: number }
export type Override = { start: number; target: number | null }
export type Placement = { pan: number; gainDb: number; delayMs: number }
export type Singer = Placement & {
  kind: 'harmony' | 'double'
  mode: 'interval' | 'scale' | 'chords'
  interval: number
  degree: number
  root: number
  scale: Scale
  overrides: Override[]
  preserve: boolean
  confidence: number
  breathDb: number
  seed: number
  drift: number
  jitterMs: number
  level: number
  detune: number
}
export type Follower = Placement & {
  kind: 'align'
  anchors: Anchor[]
  strength: number
}
export type Voice = Singer | Follower

/** Only raw source mappings are retained. No recursive clip, arrangement
 * or track IDs. Relative offsets let a copied take follow its new position. */
type SavedSource = Mapping & { name: string; delta: number }
export type BackingPrint = {
  version: 1
  rendered: string
  length: number
  lead: SavedSource
} & ({ voice: Singer; take?: never } | { voice: Follower; take: SavedSource })

export function singer(kind: Singer['kind'], index = 0): Singer {
  return {
    kind,
    mode: 'scale',
    interval: [4, -3, 7, -7][index % 4],
    degree: [2, -2, 4, -4][index % 4],
    root: 0,
    scale: 'Major',
    overrides: [],
    preserve: true,
    confidence: 83,
    breathDb: kind === 'double' ? -5 : -12,
    seed: 17 + index * 13,
    drift: kind === 'double' ? 9 : 0,
    jitterMs: kind === 'double' ? 14 : 0,
    level: kind === 'double' ? 1.1 : 0,
    detune: kind === 'double' ? (index % 2 ? -5 : 5) : 0,
    pan: (index % 2 ? -1 : 1) * ((kind === 'double' ? 58 : 28) + (index >= 2 ? 19 : 0)),
    gainDb: kind === 'double' ? -9 : -12,
    delayMs: kind === 'double' ? 11 : 0,
  }
}
export function follower(): Follower {
  return { kind: 'align', pan: 0, gainDb: 0, delayMs: 0, anchors: [], strength: 100 }
}

function valid(condition: unknown, detail: string): asserts condition {
  if (!condition) throw Error('Invalid backing vocal ' + detail + '.')
}
function finite(value: number, lo: number, hi: number) {
  return Number.isFinite(value) && value >= lo && value <= hi
}
function count(value: number, lo: number, hi: number) {
  return Number.isSafeInteger(value) && finite(value, lo, hi)
}
function digest(value: string) {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
}
export function validateSource(s: Mapping & { name: string }, asset: Asset) {
  valid(s && typeof s.name === 'string' && s.name.length <= 4096 && !s.name.includes('\0'), 'name')
  valid(
    count(s.length, 1, maxPhrase) &&
      (!s.warp || s.warp.length <= 8192) &&
      (s.reverse === undefined || typeof s.reverse === 'boolean'),
    'duration',
  )
  valid(asset && asset.channels > 0 && asset.id === s.assetId, 'source')
  valid(
    (s.channel === undefined || count(s.channel, 0, asset.channels - 1)) &&
      (s.channelRight === undefined ||
        (s.channel !== undefined &&
          s.channelRight !== s.channel &&
          count(s.channelRight, 0, asset.channels - 1))),
    'channel mapping',
  )
  checkStretchGeometry(s, asset)
}
export function validateVoice(voice: Voice, leadLength: number, takeLength?: number) {
  valid(
    voice &&
      finite(voice.gainDb, -60, 12) &&
      finite(voice.pan, -100, 100) &&
      finite(voice.delayMs, -120, 120),
    'placement',
  )
  if (voice.kind === 'align') {
    valid(
      takeLength &&
        Array.isArray(voice.anchors) &&
        voice.anchors.length >= 2 &&
        voice.anchors.length <= maxAnchors &&
        finite(voice.strength, 0, 100),
      'alignment',
    )
    let lead = -1,
      take = -1
    for (const pin of voice.anchors) {
      valid(
        pin &&
          count(pin.lead, 0, leadLength - 1) &&
          count(pin.take, 0, takeLength - 1) &&
          pin.lead > lead &&
          pin.take > take,
        'alignment anchor',
      )
      lead = pin.lead
      take = pin.take
    }
    return
  }
  valid(voice.kind === 'harmony' || voice.kind === 'double', 'mode')
  valid(
    ['interval', 'scale', 'chords'].includes(voice.mode) &&
      count(voice.interval, -12, 12) &&
      count(voice.degree, -7, 7) &&
      count(voice.root, 0, 11) &&
      scales.includes(voice.scale),
    'voicing',
  )
  valid(
    typeof voice.preserve === 'boolean' && finite(voice.confidence, 78, 99) && finite(voice.breathDb, -60, 0),
    'articulation',
  )
  valid(
    count(voice.seed, 1, 999999) &&
      finite(voice.drift, 0, 45) &&
      finite(voice.detune, -50, 50) &&
      finite(voice.jitterMs, 0, 50) &&
      finite(voice.level, 0, 5),
    'variation',
  )
  valid(Array.isArray(voice.overrides) && voice.overrides.length <= maxNotes, 'override count')
  const starts = new Set<number>()
  for (const override of voice.overrides) {
    valid(
      override &&
        count(override.start, 0, leadLength - 1) &&
        !starts.has(override.start) &&
        (override.target === null || count(override.target, 0, 127)),
      'manual pitch',
    )
    starts.add(override.start)
  }
}
export function validateBacking(recipe: BackingPrint, assets: Record<string, Asset>) {
  valid(
    recipe && recipe.version === 1 && digest(recipe.rendered) && count(recipe.length, 1, 2 * maxPhrase),
    'print',
  )
  function source(item: SavedSource) {
    valid(
      item && count(item.delta, -1e12, 1e12) && digest(item.assetId) && Object.hasOwn(assets, item.assetId),
      'source reference',
    )
    validateSource(item, assets[item.assetId])
  }
  source(recipe.lead)
  if (recipe.take !== undefined) source(recipe.take)
  valid(recipe.voice && (recipe.voice.kind === 'align') === (recipe.take !== undefined), 'take mapping')
  validateVoice(recipe.voice, recipe.lead.length, recipe.take?.length)
}
export function fromPrint(saved: SavedSource, start: number): Source {
  const { delta, assetId, length, offset, speed, channel, channelRight, reverse, warp, name } = saved
  const position = start + delta
  if (!count(position, 0, 1e12))
    throw Error('Move this print away from project zero before reopening its original timing.')
  return { assetId, length, offset, speed, channel, channelRight, reverse, warp, name, start: position }
}
export function snapshot(source: Source, start: number): SavedSource {
  const { start: position, ...rest } = source
  return { ...rest, delta: position - start }
}
export function unchangedPrint(clip: AudioClip, print: BackingPrint) {
  return (
    clip.assetId === print.rendered &&
    clip.offset === 0 &&
    !clip.reverse &&
    !clip.warp?.length &&
    clip.channel === undefined &&
    clip.channelRight === undefined &&
    clip.speed === 1 &&
    clip.length === print.length
  )
}
