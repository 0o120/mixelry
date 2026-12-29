import { extent, id } from '../../domain'
import { assetFor, assetSuffix, type GameAsset } from './game'
import { RATE, type Range, type Song, type Sources } from '../../model'
import {
  defaults,
  estimate,
  extension,
  feedsMaster,
  safeName,
  type Plan,
  type Print,
  type Settings,
} from '../delivery'
import type { ExportOptions } from '../types'
import { extraSamples, printSong } from '../window'
import { cellKey, defaultPattern, validMatrices, type Cell, type Matrix, type MatrixEntry } from './state'

export type Row = Range & { key: string; label: string }
export type Output = {
  key: string
  label: string
  point: MatrixEntry['point']
  target?: string
  shared?: boolean
}
export type BatchPlan = Plan & { mode: 'matrix'; zip: true; settings: Settings; warnings: string[] }
export function makeMatrix(song: Song, selection?: Range): Matrix {
  const used = new Set(song.renderSets?.map((m) => m.name))
  let i = 1
  while (used.has('Delivery ' + i)) i++
  return {
    id: id(),
    name: 'Delivery ' + i,
    enabled: true,
    pattern: defaultPattern,
    selection:
      selection && selection.start >= 0 && selection.end > selection.start ? { ...selection } : undefined,
    cells: [{ row: 'song', output: 'mix', rowName: 'Entire project', outputName: 'Full mix' }],
    format: 'wav',
    rate: RATE,
    channels: 2,
    bits: 32,
    dither: false,
    tails: true,
    before: 0,
    after: 0,
  }
}

export function rangeRows(song: Song, selection?: Range) {
  const end = extent(song)
  const result: Row[] = [
    { key: 'song', label: 'Entire project', start: 0, end },
    { key: 'loop', label: 'Loop', ...song.loop },
  ]
  if (selection) result.push({ key: 'selection', label: 'Saved selection', ...selection })
  const markers = [...song.markers].sort((a, b) => a.frame - b.frame)
  if (markers.length && markers[0].frame > 0)
    result.push({ key: 'head', label: 'Before first marker', start: 0, end: markers[0].frame })
  let next = end
  const ranges: Row[] = []
  for (let i = markers.length - 1; i >= 0; i--) {
    const m = markers[i]
    if (i < markers.length - 1 && markers[i + 1].frame !== m.frame) next = markers[i + 1].frame
    const stop = m.end ?? next
    if (stop > m.frame)
      ranges.push({
        key: 'marker:' + m.id,
        label: m.name.trim() || 'Marker ' + (i + 1),
        start: m.frame,
        end: stop,
      })
  }
  return result.concat(ranges.reverse())
}

export function outputColumns(song: Song) {
  const out: Output[] = [{ key: 'mix', label: 'Full mix', point: 'mix' }]
  for (const point of ['input', 'track', 'dry'] as const) {
    for (const t of song.tracks) {
      if (point === 'input' && !feedsMaster(song, t, true)) continue
      if (point === 'dry' && t.kind !== 'audio' && t.kind !== 'instrument') continue
      out.push({
        key: point + ':' + t.id,
        label: t.name.trim() || t.kind,
        point,
        target: t.id,
        shared: t.kind === 'return',
      })
    }
  }
  return out
}
export function pair(r: Row, c: Output): Cell {
  return { row: r.key, output: c.key, rowName: r.label.slice(0, 160), outputName: c.label.slice(0, 160) }
}

export function resolveCells(m: Matrix, rows: Row[], columns: Output[]) {
  const byRow = new Map(rows.map((row, i) => [row.key, { row, i }]))
  const byOutput = new Map(columns.map((col, j) => [col.key, { col, j }]))
  const stale: Cell[] = []
  const ready: { row: Row; col: Output; i: number; j: number }[] = []
  for (const cell of m.cells) {
    const a = byRow.get(cell.row)
    const b = byOutput.get(cell.output)
    if (!a || !b) stale.push(cell)
    else ready.push({ ...a, ...b })
  }
  return { stale, ready: ready.sort((a, b) => a.i - b.i || a.j - b.j) }
}

export function toggleCells(current: Cell[], changes: Cell[], on: boolean) {
  const cells = new Map(current.map((cell) => [cellKey(cell), cell]))
  for (const cell of changes) {
    const key = cellKey(cell)
    if (on) cells.set(key, cell)
    else cells.delete(key)
  }
  return [...cells.values()]
}

export const points = { mix: 'Mix', input: 'Master input', track: 'Track', dry: 'Dry' }
function filename(m: Matrix, song: Song, row: Row, col: Output, i: number, game?: GameAsset) {
  const tokens: Record<string, string> = {
    index: String(i + 1).padStart(2, '0'),
    song: song.name,
    job: m.name,
    range: row.label,
    source: col.label,
    point: points[col.point],
  }
  if (/[{}]/.test(m.pattern.replace(/\{(index|song|job|range|source|point)\}/g, '')))
    throw Error('Unknown naming token. Use {job}, {index}, {song}, {range}, {source} or {point}.')
  const value = m.pattern.replace(/\{(\w+)\}/g, (_, k) => tokens[k])
  // Keep a path component below the 255-byte limit even with non-Latin titles.
  let base = safeName(value)
  const encoder = new TextEncoder()
  const suffix = assetSuffix(game)
  while (encoder.encode(base).length + suffix.length > 240) base = Array.from(base).slice(0, -1).join('')
  return safeName(base) + suffix + '.' + extension(m.format)
}

function settingsOf(m: Matrix): Settings {
  return {
    ...defaults,
    format: m.format,
    rate: m.rate,
    channels: m.channels,
    bits: m.bits,
    bitrate: 320,
    dither: m.dither && m.bits < 32 && m.format !== 'mp3',
    bwf: m.format === 'wav',
  }
}

/** Calculate tails once per signal path and rate, never per matrix cell.
 * Preserve continuous context before the first printed sample. A handle is
 * extra timeline audio. An effects tail is only added at the end of the song. */
export function planBatch(song: Song, matrices: Matrix[], sources?: Sources): BatchPlan {
  const active = matrices.filter((m) => m.enabled)
  if (!active.length) throw Error('Queue at least one matrix.')
  if (active.some((m) => !m.cells.length)) throw Error('Select at least one output per matrix.')
  if (!validMatrices(active)) throw Error('Check matrix names, render settings and file limits.')
  const end = extent(song)
  if (!end) throw Error('Add an audio or instrument clip before rendering.')
  const columns = outputColumns(song)
  const files: Print[] = []
  const names = new Set<string>()
  const gameKeys = new Set<string>()
  const tails = new Map<string, number>()
  const warnings = new Set<string>()
  const masterInputs = columns.filter((c) => c.point === 'input')
  if (song.tracks.some((t) => t.muted || t.solo)) warnings.add('Current mute and solo settings apply.')
  for (const m of active) {
    const config = settingsOf(m)
    const { stale, ready } = resolveCells(m, rangeRows(song, m.selection), columns)
    if (stale.length)
      throw Error(m.name + ' has a missing range or output. Edit the matrix before rendering.')
    const perRow = new Map<string, number>()
    for (const [i, { row, col }] of ready.entries()) {
      const start = Math.max(0, row.start - Math.round((m.before * song.rate) / 1000))
      const stop = row.end + Math.round((m.after * song.rate) / 1000)
      if (stop <= start || stop > 1e12 || row.end <= row.start)
        throw Error('Choose a valid non-empty time range for ' + row.label + '.')
      const game = assetFor(m, row, col.key, start, song.rate)
      if (game) {
        const identity = game.id + '/' + game.platform + '/' + game.variant
        if (gameKeys.has(identity))
          throw Error(
            'The game queue repeats an asset for the same platform and variant. Choose another variant number.',
          )
        gameKeys.add(identity)
      }
      const name = filename(m, song, row, col, i, game)
      const normalized = name.normalize('NFC').toLowerCase()
      if (names.has(normalized))
        throw Error('Duplicate file “' + name + '”. Include {job} and {index} or rename a matrix.')
      names.add(normalized)
      const isInput = col.point === 'input'
      if (isInput) perRow.set(row.key, (perRow.get(row.key) ?? 0) + 1)
      if (col.point === 'track' && col.shared)
        warnings.add('A track tap can include a shared return. Use master inputs to sum the mix once.')
      const options: ExportOptions = {
        format: m.format,
        bits: m.bits,
        rate: m.rate,
        channels: m.channels,
        bitrate: config.bitrate,
        dither: config.dither,
        bwf: config.bwf,
        range: { start, end: stop },
        tail: m.tails && row.end >= end,
        master: col.point === 'mix',
        dry: col.point === 'dry',
        tap: isInput ? undefined : col.target,
        masterInput: isInput ? col.target : undefined,
        title: row.label.slice(0, 160) + ' · ' + col.label.slice(0, 160),
        embedMarkers: !game,
        sampleLoop: m.format === 'wav' ? game?.loop : undefined,
      }
      let frames = Math.round((stop * m.rate) / song.rate) - Math.round((start * m.rate) / song.rate)
      if (frames <= 0) throw Error('A range is shorter than one output sample.')
      if (options.tail) {
        const key = [m.rate, col.point, stop].join('/')
        if (!tails.has(key)) tails.set(key, extraSamples(printSong(song, options), m.rate, stop, sources))
        frames += tails.get(key)!
      }
      const size = estimate(frames, config)
      if (m.format === 'aiff' && size >= 2 ** 32) throw Error('An AIFF file exceeds 4 GiB. Choose WAV.')
      files.push({
        name,
        start,
        end: stop,
        frames,
        estimate: size,
        options,
        matrix: {
          key: JSON.stringify([m.id, row.key, col.key]),
          game,
          job: m.name,
          range: row.label.slice(0, 160),
          source: col.label.slice(0, 160),
          point: col.point,
          requested: { start: row.start, end: row.end },
          settings: options,
        },
      })
    }
    if (perRow.size) {
      if ([...perRow.values()].some((n) => n !== masterInputs.length))
        warnings.add(
          'Only some master inputs are selected. Include all inputs and shared returns to reconstruct the sum.',
        )
      warnings.add('Master inputs bypass the master strip. Summed stems can differ from a processed master.')
    }
  }
  const name = safeName(active.length === 1 ? active[0].name : song.name + ' - Batch') + '.zip'
  return {
    mode: 'matrix',
    zip: true,
    files,
    name,
    bytes: files.reduce((total, f) => total + f.estimate, 0),
    settings: settingsOf(active[0]),
    warnings: [...warnings],
  }
}
