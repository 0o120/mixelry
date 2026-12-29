import { formatCode, parseCode, timebase, toSamples } from '../adr/timecode'

export type Settings = { rate: number; drop: boolean }
export type Shot = {
  number: string
  reel: string
  name: string
  from: number
  to: number
  start: number
  end: number
  black: boolean
}
export type Reel = { title: string; shots: Shot[]; start: number; end: number; ignored: number }
export const MAX_EDL = 2 * 1024 * 1024
export const MAX_SHOTS = 2048
const MAX_CHANGES = 4096
const MAX_MATCHES = 2000000

/** Single-picture track, constant speed, cut-only CMX 3600. Work in edit
 * units until final absolute conversion, never accumulate rounded durations. */
export function parseEdl(text: string, settings: Settings): Reel {
  const { rate, drop } = settings
  if (!timebase(rate).canDrop && drop) throw Error('Drop-frame timecode requires 29.97 or 59.94 fps.')
  if (text.length > MAX_EDL || text.includes('\0')) throw Error('Choose a plain-text EDL of 2 MiB or less.')
  const shots: Shot[] = []
  let title = '',
    ignored = 0,
    last: Shot | undefined
  const lines = text.replace(/^\uFEFF/, '').split(/\r\n|\n|\r/)
  for (const [n, raw] of lines.entries()) {
    if (raw.length > 4096) throw Error('Line ' + (n + 1) + ' is too long for a CMX event.')
    const line = raw.trim()
    if (!line) continue
    if (/^TITLE\s*:/i.test(line)) {
      title = line
        .slice(line.indexOf(':') + 1)
        .trim()
        .slice(0, 160)
      continue
    }
    if (/^FCM\s*:/i.test(line)) {
      const mode = line
        .slice(line.indexOf(':') + 1)
        .replace(/[\s-]/g, '')
        .toLowerCase()
      if (!['dropframe', 'nondropframe'].includes(mode))
        throw Error('Unknown timecode mode on line ' + (n + 1) + '.')
      if ((mode === 'dropframe') !== drop)
        throw Error('The FCM header and selected timecode mode differ. Check both lists.')
      continue
    }
    if (line.startsWith('*')) {
      const named = /^\*\s*(?:FROM CLIP NAME|SOURCE FILE)\s*:\s*(.+)$/i.exec(line)
      // Comments are display/matching hints. Never follow a source path.
      if (named && last && !last.name) last.name = named[1].split(/[\\/]/).pop()!.trim().slice(0, 200)
      continue
    }
    if (/^M2\b|^SPLIT\b/i.test(line))
      throw Error('Retime and split edits require a flattened picture EDL. Check line ' + (n + 1) + '.')
    const tokens = line.split(/\s+/)
    const [number, reel, kind, transition] = tokens
    if (!/^\d{1,8}$/.test(number) || !reel || !kind || !transition)
      throw Error('Unrecognized EDL instruction on line ' + (n + 1) + '.')
    if (/^(?:A+|A\d+|A\d+\/A\d+)$/i.test(kind)) {
      last = undefined
      ignored++
      continue
    }
    if (!/^(V|V1|AA?\/V|V\/AA?|B)$/i.test(kind))
      throw Error('Use a single picture track. Check line ' + (n + 1) + '.')
    if (transition.toUpperCase() !== 'C' || tokens.length !== 8)
      throw Error('Only straight cuts are supported. Flatten the transition at event ' + number + '.')
    if (reel.length > 128) throw Error('The reel name at event ' + number + ' is too long.')
    const [from, to, start, end] = tokens.slice(4).map((t) => {
      try {
        return parseCode(t, rate, drop)
      } catch (e) {
        throw Error('Check event ' + number + '. ' + (e instanceof Error ? e.message : 'Invalid timecode.'), {
          cause: e,
        })
      }
    })
    const upper = reel.toUpperCase()
    const black = upper === 'BL' || upper === 'BLACK'
    if (end <= start || (!black && to - from !== end - start))
      throw Error('Check speed or timecode duration at event ' + number + '.')
    if (shots.length && start < shots[shots.length - 1].end)
      throw Error('Overlapping or out-of-order picture cuts at event ' + number + '.')
    if (shots.length >= MAX_SHOTS)
      throw Error('Divide this edit list into reels of up to ' + MAX_SHOTS + ' picture cuts.')
    last = { number, reel: upper, name: '', from, to, start, end, black }
    shots.push(last)
  }
  if (!shots.length) throw Error('Choose an EDL with at least one picture cut.')
  return { title, shots, start: shots[0].start, end: shots.at(-1)!.end, ignored }
}

export type Status = 'Same' | 'Moved' | 'Repeated' | 'Inserted' | 'Ambiguous' | 'Gap'
export type Choice = { index: number; record: number; head: number; tail: number }
export type Piece = {
  key: string
  reel: string
  name: string
  number: string
  start: number
  end: number
  from: number
  choices: Choice[]
  uncertain: boolean
}
export type Matched = Piece & { status: Status; chosen?: Choice }
export type Deleted = { shot: Shot; start: number; end: number }
export type Comparison = { previous: Reel; next: Reel; pieces: Piece[]; origin: number; options: Settings }
export type Resolution = { rows: Matched[]; deleted: Deleted[]; missing: number; changes: number }

export function compareLists(
  previous: Reel,
  next: Reel,
  options: Settings,
  origin = Math.min(previous.start, next.start),
): Comparison {
  if (!Number.isSafeInteger(origin) || origin < 0 || origin > Math.min(previous.start, next.start))
    throw Error('The timeline origin must be at or before both first events.')
  if (toSamples(Math.max(previous.end, next.end), options.rate, origin) > 1e12)
    throw Error('The edit list is outside the project time range.')
  const pieces: Piece[] = []
  const sources = new Map<string, number[]>()
  for (const [i, shot] of previous.shots.entries()) {
    const ids = sources.get(shot.reel) ?? []
    ids.push(i)
    sources.set(shot.reel, ids)
  }
  const push = (piece: Omit<Piece, 'key'>) => {
    if (pieces.length >= MAX_CHANGES)
      throw Error('There are too many overlapping matches. Split the picture reel.')
    pieces.push({ ...piece, key: String(pieces.length) })
  }
  let cursor = Math.min(previous.start, next.start),
    visits = 0,
    choicesTotal = 0
  for (const edit of next.shots) {
    if (edit.start > cursor)
      push({
        reel: 'BL',
        name: 'Gap',
        number: '—',
        start: cursor,
        end: edit.start,
        from: 0,
        choices: [],
        uncertain: false,
      })
    cursor = edit.end
    if (edit.black) {
      push({ ...edit, choices: [], uncertain: false })
      continue
    }
    const generic = ['AX', 'UNKNOWN', 'NONE', '-'].includes(edit.reel)
    const ids = sources.get(edit.reel) ?? []
    if ((visits += ids.length) > MAX_MATCHES)
      throw Error('Too many identical reels. Supply clip names or split the edit list.')
    const candidates = ids.filter((i) => {
      const old = previous.shots[i]
      if (old.to <= edit.from || old.from >= edit.to) return false
      return !(generic && old.name && edit.name && old.name.toLowerCase() !== edit.name.toLowerCase())
    })
    const boundaries = new Set([edit.from, edit.to])
    for (const i of candidates) {
      const old = previous.shots[i]
      boundaries.add(Math.max(old.from, edit.from))
      boundaries.add(Math.min(old.to, edit.to))
    }
    const ordered = [...boundaries].sort((a, b) => a - b)
    if ((visits += ordered.length * candidates.length) > MAX_MATCHES)
      throw Error('Too many overlapping events to review in one pass. Choose a shorter reel.')
    for (let j = 0; j < ordered.length - 1; j++) {
      const from = ordered[j],
        to = ordered[j + 1]
      const choices: Choice[] = []
      let uncertain = false
      for (const i of candidates) {
        const old = previous.shots[i]
        if (old.from > from || old.to < to) continue
        if (++choicesTotal > 50000) throw Error('There are too many old-cut choices. Split the edit list.')
        if (generic && (!edit.name || !old.name)) uncertain = true
        if (old.name && edit.name && old.name.toLowerCase() !== edit.name.toLowerCase()) uncertain = true
        choices.push({
          index: i,
          record: old.start + from - old.from,
          head: from - old.from,
          tail: old.to - to,
        })
      }
      push({
        reel: edit.reel,
        name: edit.name,
        number: edit.number,
        start: edit.start + (from - edit.from),
        end: edit.start + (to - edit.from),
        from,
        choices,
        uncertain: uncertain || choices.length > 1,
      })
    }
  }
  return { previous, next, pieces, origin, options }
}

export function resolveMatches(comparison: Comparison, choices: Map<string, number>): Resolution {
  const { previous, pieces } = comparison
  const used = new Map<number, { start: number; end: number }[]>()
  let missing = 0,
    changes = 0
  const rows = pieces.map((p): Matched => {
    const selected = choices.get(p.key)
    const chosen =
      selected === undefined && !p.uncertain ? p.choices[0] : p.choices.find((v) => v.index === selected)
    if (!chosen) {
      if (p.choices.length && selected !== -1) {
        missing++
        return { ...p, status: 'Ambiguous' }
      }
      changes++
      return { ...p, status: p.reel === 'BL' || p.reel === 'BLACK' ? 'Gap' : 'Inserted' }
    }
    const prior = used.get(chosen.index) ?? []
    const end = chosen.record + p.end - p.start
    const repeated = prior.some((v) => v.start < end && v.end > chosen.record)
    prior.push({ start: chosen.record, end })
    used.set(chosen.index, prior)
    const status = repeated ? 'Repeated' : chosen.record === p.start ? 'Same' : 'Moved'
    if (status !== 'Same') changes++
    return { ...p, status, chosen }
  })
  const deleted: Deleted[] = []
  for (const [i, shot] of previous.shots.entries()) {
    let cursor = shot.start
    for (const piece of (used.get(i) ?? []).sort((a, b) => a.start - b.start)) {
      if (piece.start > cursor) deleted.push({ shot, start: cursor, end: piece.start })
      cursor = Math.max(cursor, piece.end)
    }
    if (cursor < shot.end) deleted.push({ shot, start: cursor, end: shot.end })
  }
  return { rows, deleted, missing, changes }
}

export function reviewReport(comp: Comparison, match: Resolution) {
  const { rate, drop } = comp.options
  const stamp = (frame: number) => formatCode(frame, rate, drop)
  return {
    format: 'mixelry.cut-review',
    version: 1,
    rate,
    drop,
    origin: stamp(comp.origin),
    previous: comp.previous.title,
    next: comp.next.title,
    unresolved: match.missing,
    edits: match.rows.map((r) => ({
      event: r.number,
      reel: r.reel,
      name: r.name,
      status: r.status,
      in: stamp(r.start),
      out: stamp(r.end),
      old: r.chosen && stamp(r.chosen.record),
      headFrames: r.chosen?.head,
      tailFrames: r.chosen?.tail,
    })),
    deleted: match.deleted.map((v) => ({
      event: v.shot.number,
      reel: v.shot.reel,
      in: stamp(v.start),
      out: stamp(v.end),
    })),
  }
}
