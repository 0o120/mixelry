import type { Range } from '../../model'
import { validTarget, type GameTarget, type GameAsset } from './game'
import type { ExportOptions } from '../types'

/** Stored beside each encoded member in the delivery report, never as audio
 * or a back-reference inside the editable project. */
export type MatrixEntry = {
  game?: GameAsset
  key: string
  job: string
  range: string
  source: string
  point: 'mix' | 'input' | 'track' | 'dry'
  requested: Range
  settings: ExportOptions
  inputs?: string
}

/** Keep the recipe with the song. Deleted tracks/markers intentionally leave
 * unresolved cells so opening an old job never silently drops a deliverable. */
export type Cell = { row: string; output: string; rowName: string; outputName: string }
export type Matrix = {
  game?: GameTarget
  id: string
  name: string
  pattern: string
  enabled: boolean
  selection?: Range
  cells: Cell[]
  format: 'wav' | 'flac' | 'aiff' | 'mp3'
  rate: number
  channels: 1 | 2
  bits: 16 | 24 | 32
  dither: boolean
  tails: boolean
  before: number
  after: number
}

export const MAX_JOBS = 32
export const MAX_FILES = 4096
export const MAX_HANDLE = 60000
export const defaultPattern = '{job} - {index} - {range} - {source}'
export function cellKey(cell: Pick<Cell, 'row' | 'output'>) {
  return JSON.stringify([cell.row, cell.output])
}

function label(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length <= max && value.trim().length > 0 && !value.includes('\0')
}

function handle(n: number) {
  return Number.isInteger(n) && n >= 0 && n <= MAX_HANDLE
}

export function validMatrices(items: Matrix[]) {
  if (!Array.isArray(items) || items.length > MAX_JOBS) return false
  let count = 0
  const ids = new Set<string>()
  for (const m of items) {
    if (
      !m ||
      (m.game !== undefined && !validTarget(m.game)) ||
      !label(m.id, 256) ||
      ids.has(m.id) ||
      !label(m.name, 80) ||
      !label(m.pattern, 180) ||
      typeof m.enabled !== 'boolean' ||
      !['wav', 'flac', 'aiff', 'mp3'].includes(m.format) ||
      ![44100, 48000, 88200, 96000].includes(m.rate) ||
      (m.format === 'mp3' && m.rate > 48000) ||
      ![1, 2].includes(m.channels) ||
      ![16, 24, 32].includes(m.bits) ||
      (m.bits === 32 && m.format !== 'wav') ||
      typeof m.dither !== 'boolean' ||
      typeof m.tails !== 'boolean' ||
      !handle(m.before) ||
      !handle(m.after) ||
      !Array.isArray(m.cells) ||
      !m.cells.length ||
      (count += m.cells.length) > MAX_FILES
    )
      return false
    ids.add(m.id)
    const range = m.selection
    if (
      range !== undefined &&
      (!range ||
        !Number.isSafeInteger(range.start) ||
        !Number.isSafeInteger(range.end) ||
        range.start < 0 ||
        range.end <= range.start ||
        range.end > 1e12)
    )
      return false
    const pairs = new Set<string>()
    for (const cell of m.cells) {
      if (
        !cell ||
        !label(cell.row, 270) ||
        !label(cell.output, 270) ||
        !label(cell.rowName, 160) ||
        !label(cell.outputName, 160) ||
        !(/^(song|loop|head|selection)$/.test(cell.row) || cell.row.startsWith('marker:')) ||
        !(cell.output === 'mix' || /^(track|input|dry):/.test(cell.output)) ||
        (cell.row === 'selection' && !range)
      )
        return false
      const key = cellKey(cell)
      if (pairs.has(key)) return false
      pairs.add(key)
    }
  }
  return true
}
