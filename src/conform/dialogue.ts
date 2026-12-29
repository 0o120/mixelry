import { id } from '../domain'
import type { AdrLink, AdrSheet } from '../adr/state'
import { MAX_LINES, MAX_SPOTS } from '../adr/state'

type Part = {
  sheet?: AdrSheet
  start: number
  end: number
  at: number
  ids?: Map<string, string>
  copy?: boolean
}

/** A repeated shot gets independent line and take IDs. Partially cut lines
 * retain their recorded takes, but require a fresh approval for the new cut. */
export function assembleDialogue(clock: AdrSheet, parts: Part[]) {
  const lines: AdrSheet['lines'] = []
  const spots: NonNullable<AdrSheet['spots']> = []
  const ids = new Set<string>()
  let work = 0
  for (const part of parts) {
    const { sheet, start, end, at, copy } = part
    if (!sheet || end <= start) continue
    if ((work += sheet.lines.length + (sheet.spots?.length ?? 0)) > 10_000_000)
      throw Error('Divide this edit into shorter reels for dialogue review.')
    const delta = at - start
    const identity = (key: string) => {
      const result = copy || ids.has(key) ? id() : key
      ids.add(result)
      return result
    }
    const link = <T extends AdrLink>(item: T): T => ({
      ...item,
      id: identity(item.id),
      clipId: part.ids?.get(item.clipId) ?? (copy ? id() : item.clipId),
    })
    for (const line of sheet.lines) {
      if (line.end <= start || line.start >= end) continue
      if (lines.length >= MAX_LINES) throw Error('There are too many dialogue lines after the edit.')
      const takes = line.takes.map((t) => link(t))
      const selected = line.takes.findIndex((t) => t.id === line.approved)
      const approved =
        line.start >= start &&
        line.end <= end &&
        selected >= 0 &&
        (!copy || part.ids?.has(line.takes[selected].clipId))
          ? takes[selected].id
          : undefined
      lines.push({
        ...line,
        id: identity(line.id),
        start: Math.max(start, line.start) + delta,
        end: Math.min(end, line.end) + delta,
        takes,
        approved,
      })
    }
    for (const spot of sheet.spots ?? [])
      if (spot.frame >= start && spot.frame < end) {
        if (spots.length >= MAX_SPOTS) throw Error('There are too many effects sync points after the edit.')
        spots.push({ ...link(spot), frame: spot.frame + delta })
      }
  }
  lines.sort((a, b) => a.start - b.start)
  spots.sort((a, b) => a.frame - b.frame)
  return { ...clock, lines, spots }
}
