import { clamp } from '../domain'
import { names } from '../notes'
import type { Asset, Entry, MediaFile, PCM, Project, Song } from '../model'
import { bankIds } from './drum-map'

export type IndexedItem = { asset: Asset; entry: Entry; peaks: Int16Array }
export type LibraryRow = {
  asset: Asset
  entry: Entry
  peaks?: Int16Array
  available: boolean
  collected: boolean
}
export type Filter = {
  text: string
  group: string
  stars: number
  favorites: boolean
  ready: boolean
  bpm?: number
  key?: number
  sort: 'name' | 'rating' | 'duration' | 'tempo'
}
export const audioExtensions =
  '.wav,.wave,.bwf,.bw64,.rf64,.aiff,.aif,.aifc,.flac,.mp3,.m4a,.aac,.ogg,.oga,.opus,.webm,.weba,.mp4,.mka,.mov,.mkv'
const extensions = new Set(audioExtensions.split(','))
export const supportedAudio = (name: string) =>
  extensions.has(name.slice(Math.max(0, name.lastIndexOf('.'))).toLowerCase())
const order = new Intl.Collator('en', { numeric: true, sensitivity: 'base' })
const lower = (v: string) =>
  v
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replaceAll('♯', '#')
    .toLowerCase()
export const columns = 384
export const kitId = bankIds.studio
export const kitRights = 'Original mixelry percussion synthesizer · single generated hit'
const optionalKits = new Set<string>(Object.values(bankIds))
export const isKitAsset = (asset?: Asset) => optionalKits.has(asset?.metadata?.mixelryKit ?? '')

type CatalogSource = { project: Pick<Project, 'assets'>; song: Song }
const cached = new WeakMap<
  CatalogSource,
  { song: Song; assets: Project['assets']; all: Asset[]; visible: Asset[] }
>()

/** Preserve every generated hit still reachable from a clip, source map,
 * effect, playlist, launcher cell, frozen track, reference or collection. */
export function catalogAssets(u: CatalogSource, includeHistory = false): Asset[] {
  const {
    song,
    project: { assets },
  } = u
  const last = cached.get(u)
  if (last?.song === song && last.assets === assets) return includeHistory ? last.all : last.visible
  const all = Object.values(assets).filter((a) => a.channels > 0)
  const hidden = new Set(all.filter(isKitAsset).map((a) => a.id))
  for (const item of song.collection ?? []) hidden.delete(item.assetId)
  function visit(node: unknown) {
    if (!hidden.size || !node) return
    if (typeof node === 'string') {
      hidden.delete(node)
      return
    }
    if (typeof node !== 'object') return
    if (Array.isArray(node)) {
      for (const child of node) visit(child)
      return
    }
    for (const [key, value] of Object.entries(node)) {
      // Large event arrays cannot address sampler files.
      if (key === 'notes' || key === 'controllers' || key === 'points' || key === 'hits' || key === 'warp')
        continue
      visit(value)
    }
  }
  if (hidden.size) visit(song)
  const visible = hidden.size ? all.filter((a) => !hidden.has(a.id)) : all
  cached.set(u, { song, assets, all, visible })
  return includeHistory ? all : visible
}

export function removeKit(song: Song, assets: Project['assets'], id: string = kitId) {
  if (!song.collection) return
  if (!optionalKits.has(id)) throw new Error('Choose a bundled kit to remove.')
  song.collection = song.collection.filter((entry) => assets[entry.assetId]?.metadata?.mixelryKit !== id)
}

/** Consolidated dry peaks for the first stereo pair. Never retain decoded
 * PCM, media tags, handles or subdirectory names in the directory index. */
export function waveform(pcm: PCM) {
  const pairs = new Int16Array(columns * 2)
  const planes = pcm.channels.slice(0, 2)
  const width = pcm.stream ? 2 : 1
  const samples = Math.floor((planes[0]?.length ?? 0) / width)
  if (!samples) return pairs
  for (let k = 0; k < columns; k++) {
    const first = Math.floor((k * samples) / columns) * width
    const end = Math.ceil(((k + 1) * samples) / columns) * width
    let min = 0,
      max = 0
    for (const data of planes)
      for (let i = first; i < end; i++) {
        const x = data[i]
        if (x < min) min = x
        if (x > max) max = x
      }
    pairs[k * 2] = Math.round(clamp(min, -1, 0) * 32767)
    pairs[k * 2 + 1] = Math.round(clamp(max, 0, 1) * 32767)
  }
  return pairs
}
export function baseName(name: string) {
  const raw = name.replaceAll('\\', '/').split('/').at(-1) ?? ''
  return (
    Array.from(raw, (c) => (c.charCodeAt(0) < 32 ? '' : c))
      .join('')
      .slice(0, 255)
      .trim() || 'Audio'
  )
}
export function parseTags(text: string) {
  const seen = new Set<string>()
  const tags: string[] = []
  for (const word of text.split(',')) {
    const tag = word.trim().slice(0, 80)
    const key = lower(tag)
    if (!tag || seen.has(key)) continue
    seen.add(key)
    tags.push(tag)
    if (tags.length >= 48) break
  }
  return tags
}
export function quickTags(rows: LibraryRow[]) {
  const totals = new Map<string, { name: string; uses: number }>()
  for (const row of rows)
    for (const name of row.entry.tags ?? []) {
      const key = lower(name)
      if (name.length > 21) continue
      const seen = totals.get(key)
      if (seen) seen.uses++
      else totals.set(key, { name, uses: 1 })
    }
  for (const name of ['One-shot', 'Loop', 'Percussion', 'Voice', 'Reference'])
    if (!totals.has(lower(name))) totals.set(lower(name), { name, uses: 0 })
  return [...totals.values()]
    .sort((a, b) => b.uses - a.uses)
    .slice(0, 5)
    .map((value) => value.name)
}
export const hasTag = (entry: Entry, name: string) => !!entry.tags?.some((tag) => lower(tag) === lower(name))
export function toggleTag(entry: Entry, name: string) {
  const tags = entry.tags ?? []
  return hasTag(entry, name)
    ? tags.filter((tag) => lower(tag) !== lower(name))
    : parseTags([...tags, name].join(','))
}
export function folderItem(file: MediaFile, group: string): IndexedItem {
  const { asset, pcm } = file
  const { id, rate, frames, channels, size, bits, codec } = asset
  const bpm = Number(asset.metadata?.beatsPerMinute)
  return {
    asset: {
      id,
      rate,
      frames,
      channels,
      size,
      ...(bits ? { bits } : {}),
      codec: codec.slice(0, 128),
      name: baseName(asset.name),
    },
    entry: { assetId: id, collection: group.slice(0, 120), ...(bpm >= 1 && bpm <= 400 ? { bpm } : {}) },
    peaks: waveform(pcm),
  }
}
export function validFolderItem(value: unknown): value is IndexedItem {
  if (!value || typeof value !== 'object') return false
  const { asset: a, entry: e, peaks } = value as IndexedItem
  const int = (n: number, min: number, max = Number.MAX_SAFE_INTEGER) =>
    Number.isSafeInteger(n) && n >= min && n <= max
  const text = (v: unknown, n: number) => typeof v === 'string' && v.length <= n
  const only = (v: unknown, fields: string[]) =>
    !!v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).every((key) => fields.includes(key))
  return !!(
    only(value, ['asset', 'entry', 'peaks']) &&
    only(a, ['id', 'name', 'rate', 'channels', 'frames', 'size', 'bits', 'codec']) &&
    only(e, ['assetId', 'tags', 'collection', 'rating', 'favorite', 'key', 'bpm', 'license']) &&
    text(a.id, 64) &&
    /^[a-f0-9]{64}$/.test(a.id) &&
    e.assetId === a.id &&
    text(a.name, 255) &&
    a.name === baseName(a.name) &&
    int(a.rate, 1000, 768000) &&
    int(a.channels, 1, 32) &&
    int(a.frames, 1) &&
    int(a.size, 1) &&
    text(a.codec, 128) &&
    (!a.bits || int(a.bits, 1, 64)) &&
    peaks instanceof Int16Array &&
    peaks.length === columns * 2 &&
    (e.rating === undefined || int(e.rating, 0, 5)) &&
    (e.key === undefined || int(e.key, 0, 11)) &&
    (e.bpm === undefined || (Number.isFinite(e.bpm) && e.bpm >= 1 && e.bpm <= 400)) &&
    (e.favorite === undefined || typeof e.favorite === 'boolean') &&
    (e.collection === undefined || text(e.collection, 120)) &&
    (e.license === undefined || text(e.license, 512)) &&
    (e.tags === undefined ||
      (Array.isArray(e.tags) && e.tags.length <= 48 && e.tags.every((tag) => text(tag, 80))))
  )
}
export function catalog(song: Song, assetId: string) {
  const list = (song.collection ??= [])
  let item = list.find((e) => e.assetId === assetId)
  if (!item) {
    item = { assetId }
    list.push(item)
  }
  return item
}
export function collect(song: Song, ids: string[], group: string, license?: string) {
  const list = (song.collection ??= [])
  const lookup = new Map(list.map((e) => [e.assetId, e]))
  for (const assetId of ids) {
    let item = lookup.get(assetId)
    if (!item) {
      item = { assetId }
      list.push(item)
      lookup.set(assetId, item)
    }
    if (!item.collection) item.collection = group.trim().slice(0, 120) || 'Local files'
    if (!item.license && license) item.license = license.slice(0, 512)
  }
}
export function search(rows: LibraryRow[], filter: Filter) {
  const words = lower(filter.text).split(/\s+/).filter(Boolean)
  const result = rows.filter(({ asset: a, entry: e, available }) => {
    if (
      (filter.favorites && !e.favorite) ||
      (filter.group && filter.group !== e.collection) ||
      filter.stars > (e.rating ?? 0) ||
      (filter.ready && !available)
    )
      return false
    if (filter.key !== undefined && e.key !== filter.key) return false
    if (filter.bpm !== undefined && (e.bpm === undefined || Math.abs(filter.bpm - e.bpm) > 3)) return false
    if (!words.length) return true
    const haystack = lower(
      [
        a.name,
        a.codec,
        e.collection,
        e.bpm,
        e.key === undefined ? '' : names[e.key],
        e.license,
        ...(e.tags ?? []),
      ].join(' '),
    )
    return words.every((word) => haystack.includes(word))
  })
  return result.sort((a, b) => {
    let diff = 0
    if (filter.sort === 'rating') diff = (b.entry.rating ?? 0) - (a.entry.rating ?? 0)
    if (filter.sort === 'duration') diff = a.asset.frames / a.asset.rate - b.asset.frames / b.asset.rate
    if (filter.sort === 'tempo') diff = (a.entry.bpm ?? 1001) - (b.entry.bpm ?? 1001)
    return diff || order.compare(a.asset.name, b.asset.name) || a.asset.id.localeCompare(b.asset.id)
  })
}
