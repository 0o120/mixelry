import { id } from '../domain'
import { type AdrClock, type AdrSheet, MAX_LINES, validateAdr, validateClock } from './state'
import { formatCode, parseCode, toPicture, toSamples } from './timecode'

export const MAX_TABLE_BYTES = 4 * 1024 * 1024

function parseRecords(input: string) {
  if (input.length > MAX_TABLE_BYTES || input.includes('\0'))
    throw Error('Use a UTF-8 table up to 4 MiB without null characters.')
  const text = input.replace(/^\ufeff/, '').replace(/\r\n?/g, '\n')
  const first = text.split('\n', 1)[0]
  const delimiter = first.includes('\t') ? '\t' : ','
  const records: string[][] = []
  let quoted = false,
    closed = false,
    row: string[] = [],
    value = ''
  function field() {
    if (row.length >= 64) throw Error('Use at most 64 columns.')
    row.push(value)
    value = ''
    closed = false
  }
  function finish() {
    field()
    if (row.some((v) => v.trim())) records.push(row)
    if (records.length > MAX_LINES + 1) throw Error('Import up to ' + MAX_LINES + ' lines at a time.')
    row = []
  }
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quoted) {
      if (c !== '"') value += c
      else if (text[i + 1] === '"') {
        value += '"'
        i++
      } else {
        quoted = false
        closed = true
      }
    } else if (c === delimiter) field()
    else if (c === '\n') finish()
    else if (closed) {
      if (c !== ' ')
        throw Error('Unexpected text after a closing quote in record ' + (records.length + 1) + '.')
    } else if (c === '"' && !value) {
      quoted = true
    } else if (c === '"') throw Error('Enclose a field containing quotes in double quotes.')
    else value += c
    if (value.length > 8192) throw Error('A table cell exceeds 8,192 characters.')
  }
  if (quoted) throw Error('An opening quote has no matching closing quote.')
  finish()
  return records
}

const aliases = {
  code: ['lineid', 'id', 'code', 'linecode', 'cueid', 'cuenumber', 'linenumber'],
  actor: ['actor', 'performer', 'talent'],
  character: ['character', 'role'],
  text: ['text', 'script', 'dialogue', 'dialog', 'linetext', 'line'],
  start: ['in', 'start', 'timecodein', 'intimecode', 'tcin', 'intc', 'starttc'],
  end: ['out', 'end', 'timecodeout', 'outtimecode', 'tcout', 'outtc', 'endtc'],
}

export function frameAt(label: string, clock: AdrClock) {
  const n = toSamples(parseCode(label, clock.rate, clock.drop), clock.rate, clock.origin)
  if (n < 0 || n > 1e12) throw Error('A cue falls outside the project. Check the timecode origin.')
  return n
}
export function labelAt(frame: number, clock: AdrClock) {
  return formatCode(toPicture(frame, clock.rate, clock.origin), clock.rate, clock.drop)
}

/** Parse the entire table before the caller commits one history revision. */
export function readSheet(table: string, clock: AdrClock): AdrSheet {
  validateClock(clock)
  const [header, ...records] = parseRecords(table)
  if (!header || !records.length) throw Error('Add column headings and at least one dialogue line.')
  const names = header.map((s) =>
    s
      .trim()
      .toLowerCase()
      .replace(/[^a-z]/g, ''),
  )
  function index(key: keyof typeof aliases) {
    const list = names.flatMap((v, i) => (aliases[key].includes(v) ? [i] : []))
    if (list.length > 1) throw Error('Multiple columns match ' + key + '.')
    if (!list.length && key !== 'actor')
      throw Error('Missing ' + key + ' column. Include ID, character, text, in and out.')
    return list[0] ?? -1
  }
  const code = index('code'),
    actor = index('actor'),
    role = index('character'),
    text = index('text'),
    start = index('start'),
    end = index('end')
  const used = new Set<string>()
  const lines = records.map((row, i) => {
    try {
      if (row.length !== header.length) throw Error('Column count differs from the header.')
      const name = row[code].trim(),
        character = row[role].trim()
      if (!name || !character) throw Error('Include both a line ID and character.')
      if (used.has(name)) throw Error('Repeated line ID ' + name + '.')
      used.add(name)
      const a = frameAt(row[start], clock),
        b = frameAt(row[end], clock)
      if (a >= b) throw Error('Out must follow in.')
      return {
        id: id(),
        code: name,
        actor: row[actor]?.trim() || character,
        character,
        text: row[text],
        start: a,
        end: b,
        takes: [],
      }
    } catch (e) {
      throw Error('Record ' + (i + 2) + ' · ' + (e as Error).message, { cause: e })
    }
  })
  const result: AdrSheet = { rate: clock.rate, drop: clock.drop, origin: clock.origin, lines }
  validateAdr({ adr: result }, {})
  return result
}

export function appendLines(sheet: AdrSheet, addition: AdrSheet) {
  if (sheet.rate !== addition.rate || sheet.drop !== addition.drop || sheet.origin !== addition.origin)
    throw Error('Use the existing picture clock to append lines.')
  if (sheet.lines.length + addition.lines.length > MAX_LINES)
    throw Error('Keep the sheet within ' + MAX_LINES + ' lines.')
  const previous = new Set(sheet.lines.map((l) => l.code))
  const repeat = addition.lines.find((l) => previous.has(l.code))
  if (repeat)
    throw Error('Line ' + repeat.code + ' already exists. Choose another line ID or edit that line.')
  return { ...sheet, lines: [...sheet.lines, ...addition.lines] }
}

/** For spreadsheet hand-off. Keep this a report, never a shortcut to
 * approving a take or re-linking a recording from a foreign table. */
function quoted(text: string) {
  const v = /^\s*[=+\-@]/.test(text) || /^[\t\r\n]/.test(text) ? "'" + text : text
  return '"' + v.replaceAll('"', '""') + '"'
}
export function sheetReport(sheet: AdrSheet, labels: ReadonlyMap<string, string>) {
  const header = [
    'ID',
    'Actor',
    'Character',
    'Text',
    'In',
    'Out',
    'Rate',
    'Drop',
    'Origin',
    'Takes',
    'Approved ID',
    'Rating',
    'State',
  ]
  const rows = sheet.lines.map((line) => {
    const chosen = line.takes.find((t) => t.id === line.approved)
    return [
      line.code,
      line.actor,
      line.character,
      line.text,
      labelAt(line.start, sheet),
      labelAt(line.end, sheet),
      String(sheet.rate),
      sheet.drop ? 'DF' : 'NDF',
      labelAt(0, sheet),
      String(line.takes.length),
      chosen?.id ?? '',
      chosen ? String(chosen.rating) : '',
      labels.get(line.id) ?? 'Review',
    ]
  })
  return [header, ...rows].map((row) => row.map(quoted).join(',')).join('\r\n') + '\r\n'
}
