import { toSamples } from '../adr/timecode'
import { assemble, type Edit } from '../arrangements/assembly'
import { id } from '../domain'
import type { Project, Song } from '../model'
import { checkRevision } from '../storage/validate'
import type { Comparison, Resolution } from './edl'

export type Include = { automation: boolean; markers: boolean; picture: boolean }
export function propose(
  current: Song,
  assets: Project['assets'],
  comp: Comparison,
  matches: Resolution,
  options: Include,
) {
  if (matches.missing) throw Error('Resolve every repeated or ambiguous source before previewing the result.')
  const { previous, next, origin } = comp
  const sample = (n: number) => toSamples(n, comp.options.rate, origin)
  const target = { start: sample(Math.min(previous.start, next.start)), end: sample(previous.end) }
  const parts: Edit['parts'] = []
  const additions: { frame: number; end: number; name: string }[] = []
  let rounding = 0
  function append(start: number, n: number, blank = false) {
    if (!n) return
    const last = parts.at(-1)
    if (last && ((blank && last.blank) || (!blank && !last.blank && last.end === start))) last.end += n
    else parts.push({ start, end: start + n, blank })
  }
  for (const row of matches.rows) {
    const frame = sample(row.start),
      end = sample(row.end),
      length = end - frame
    if (!row.chosen) {
      append(0, length, true)
      additions.push({
        frame,
        end,
        name:
          (row.status === 'Gap' ? 'Gap' : 'New shot') + ' · ' + (row.name || row.reel) + ' · ' + row.number,
      })
      continue
    }
    const from = sample(row.chosen.record)
    const available = sample(row.chosen.record + (row.end - row.start)) - from
    const amount = Math.min(length, available)
    append(from, amount)
    // Fractional-rate intervals of equal picture length may differ by
    // one audio frame. Never borrow the next shot's first sample.
    if (amount < length) append(0, length - amount, true)
    rounding += Math.abs(length - available)
  }
  const {
    song,
    arrangement: { inserted },
    shift,
    count,
  } = assemble(
    current,
    current,
    {
      target,
      parts,
      tempo: false,
      automation: options.automation,
      markers: options.markers,
      picture: options.picture,
      linked: false,
      reel: true,
    },
    assets,
  )
  if (inserted.end !== sample(next.end))
    throw Error('The proposed timeline does not match the new picture duration.')
  if (options.markers && additions.length) {
    song.markers = [...song.markers, ...additions.map((m) => ({ ...m, id: id(), color: '#ddb060' }))].sort(
      (a, b) => a.frame - b.frame,
    )
  }
  if (song.adr && options.markers)
    song.adr = { ...song.adr, rate: comp.options.rate, drop: comp.options.drop, origin }
  if (options.picture) song.pictureRate = comp.options.rate
  checkRevision(
    { song, time: 0, branch: 'Picture changes', id: 'review', label: 'Preview', parent: null },
    assets,
  )
  const curves = options.automation
    ? [...song.tracks, song.master].reduce(
        (acc, t) => acc + t.automation.filter((l) => l.points.length).length,
        0,
      ) + (song.vcas ?? []).reduce((acc, v) => acc + v.automation.filter((l) => l.points.length).length, 0)
    : 0
  return { song, count, curves, rounding, shift, inserted, additions }
}
