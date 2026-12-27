import type { Song, Track } from './model'
import { arrangeRows, folderPath, visibleTrack, within } from './folders'

export type Destination =
  { kind: 'before' | 'after'; track: string } | { kind: 'inside'; path: string } | { kind: 'end' | 'up' }
export type DropLine = { destination: Destination; line: number; description: string }

export function targetAt(view: ReturnType<typeof arrangeRows>, y: number): DropLine | undefined {
  const group = view.groups.find((g) => y >= g.y && y < g.y + g.row)
  if (group)
    return {
      destination: { kind: 'inside', path: group.path },
      line: group.y + group.row,
      description: 'Into ' + group.path,
    }
  const item = view.items.find((r) => y >= r.y && y < r.y + r.row)
  if (item) {
    const before = y < item.y + item.row / 2
    return {
      destination: { kind: before ? 'before' : 'after', track: item.t.id },
      line: item.y + (before ? 0 : item.row),
      description:
        (before ? 'Before ' : 'After ') +
        item.t.name +
        (item.t.folder ? ' · ' + item.t.folder : ' · Top level'),
    }
  }
  if (y >= view.height)
    return { destination: { kind: 'end' }, line: view.height, description: 'Last track · Top level' }
}

export function adjacentTrack(s: Song, t: Track, direction: -1 | 1): Destination | undefined {
  const index = s.tracks.indexOf(t)
  if (index < 0) return
  for (let i = index + direction; i >= 0 && i < s.tracks.length; i += direction) {
    const other = s.tracks[i]
    if (visibleTrack(s, other) && (t.folder || '') === (other.folder || ''))
      return { kind: direction < 0 ? 'before' : 'after', track: other.id }
  }
}
/** Reorder the same track object. All routes, source identities, live cells,
 * automation and cue sends still refer to their original track IDs. */
export function placeTrack(s: Song, track: string, destination: Destination) {
  const from = s.tracks.findIndex((t) => t.id === track)
  if (from < 0) throw Error('The source track is no longer available.')
  const t = s.tracks[from]
  if (t.locked) throw Error('Unlock ' + t.name + ' before moving it.')
  let insertion = s.tracks.length,
    path = ''
  switch (destination.kind) {
    case 'before':
    case 'after': {
      const target = s.tracks.findIndex((o) => o.id === destination.track)
      if (target < 0) throw Error('The destination is no longer available.')
      if (from === target) return
      insertion = target + (destination.kind === 'after' ? 1 : 0)
      path = s.tracks[target].folder ?? ''
      break
    }
    case 'inside': {
      path = folderPath(destination.path)
      const end = s.tracks.findLastIndex((o) => within(o, path))
      if (!path || end < 0) throw Error('The destination folder is unavailable.')
      insertion = end + 1
      break
    }
    case 'up': {
      if (!t.folder) return
      const parent = t.folder
      path = parent.split('/').slice(0, -1).join('/')
      insertion = s.tracks.findLastIndex((o) => within(o, parent)) + 1
      break
    }
  }
  if (insertion > from) insertion--
  if (insertion !== from) {
    const [row] = s.tracks.splice(from, 1)
    s.tracks.splice(insertion, 0, row)
  }
  if (path !== (t.folder ?? '')) {
    if (path) t.folder = path
    else delete t.folder
  }
  if (s.collapsedFolders?.some((name) => within(t, name))) {
    s.collapsedFolders = s.collapsedFolders.filter((name) => !within(t, name))
  }
}
