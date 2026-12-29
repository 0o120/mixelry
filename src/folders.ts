import type { Marker, Song, Track, Clip } from './model'

export const pathParts = (name: string) =>
  name
    .split('/')
    .map((n) => n.trim())
    .filter(Boolean)
export const folderPath = (name: string) => pathParts(name).join('/')
export const within = (track: Track, path: string) =>
  track.folder === path || !!track.folder?.startsWith(path + '/')
export function folders(song: Song) {
  const list = new Set<string>()
  for (const t of song.tracks)
    if (t.folder) {
      let folder = ''
      for (const node of pathParts(t.folder)) {
        folder = (folder ? folder + '/' : '') + node
        list.add(folder)
      }
    }
  return [...list]
}
/** An alternate pass is addressable through Takes, never through a
 * gesture on the visible arrangement above it. Muted ordinary clips stay. */
export const visibleClip = (clip: Clip) => !(clip.kind === 'audio' && clip.take && clip.muted)
export const visibleTrack = (s: Song, t: Track) => !t.hidden && !s.collapsedFolders?.some((f) => within(t, f))
export function toggleFolder(song: Song, path: string) {
  const current = song.collapsedFolders ?? []
  if (current.includes(path)) song.collapsedFolders = current.filter((p) => p !== path)
  else song.collapsedFolders = [...current, path]
}
export function members(s: Song, track: Track) {
  return track.group ? s.tracks.filter((t) => t.group === track.group) : [track]
}
/** The parent is the smallest enclosing range with a compatible scope.
 * Identical spans are peers. A local region may nest inside a global one. */
export function regions(s: Song) {
  const rows = s.markers
    .filter((m): m is Marker & { end: number } => m.end !== undefined && m.end > m.frame)
    .slice()
    .sort((a, b) => a.frame - b.frame || b.end - a.end)
  const active: { marker: Marker & { end: number }; depth: number }[] = []
  return rows.map((marker) => {
    while (active.length && active.at(-1)!.marker.end <= marker.frame) active.pop()
    let depth = 0,
      parent: string | undefined
    for (let i = active.length - 1; i >= 0; i--) {
      const candidate = active[i].marker
      if (candidate.end < marker.end || (candidate.frame === marker.frame && candidate.end === marker.end))
        continue
      if (candidate.trackIds && !marker.trackIds?.every((k) => candidate.trackIds!.includes(k))) continue
      depth = active[i].depth + 1
      parent = candidate.id
      break
    }
    active.push({ marker, depth })
    return { marker, depth, parent }
  })
}

/** Take stacks can have several passes at the same time. Only link the
 * visible pass to avoid accidentally comping hidden alternatives. */
export function matchedClips(s: Song, track: Track, clipId: string) {
  const ids = [clipId]
  const source = track.clips.find((c) => c.id === clipId)
  if (!source) return ids
  const take = source.kind === 'audio' && visibleClip(source) ? source.take : undefined
  if (!track.group && !take) return ids
  for (const t of s.tracks) {
    if (t.id === track.id) continue
    const grouped = !!track.group && t.group === track.group
    if (!grouped && (!take || t.kind !== 'audio' || !visibleTrack(s, t))) continue
    const matches = t.clips.filter(
      (c) =>
        c.start === source.start &&
        c.length === source.length &&
        visibleClip(c) &&
        (grouped ||
          (take &&
            c.kind === 'audio' &&
            c.take?.group === take.group &&
            c.take.index === take.index &&
            (take.index !== 0 || !take.pass || !c.take.pass || c.take.pass === take.pass))),
    )
    if (matches.length === 1) ids.push(matches[0].id)
  }
  return ids
}

export type FolderHeader = {
  path: string
  depth: number
  members: Track[]
  closed: boolean
  y: number
  row: number
}
export type TrackPlacement = { t: Track; y: number; row: number; index: number }
type TreeNode = { path: string; depth: number; members: Track[]; entries: (TreeNode | TrackPlacement)[] }
/** Group the view without reordering audio and controller channel IDs.
 * The first appearance decides a folder position. A hidden individual
 * track remains hidden when the parent is expanded. */
export function arrangeRows(s: Song, height: number) {
  let y = 0
  const items: TrackPlacement[] = [],
    groups: FolderHeader[] = []
  const root: TreeNode = { path: '', depth: -1, members: [], entries: [] }
  const nodes = new Map<string, TreeNode>()
  const closed = new Set(s.collapsedFolders)
  for (const [index, t] of s.tracks.entries()) {
    if (t.hidden) continue
    let branch = root
    if (t.folder)
      for (const name of pathParts(t.folder)) {
        const path = branch.path ? branch.path + '/' + name : name
        let next = nodes.get(path)
        if (!next) {
          next = { path, depth: branch.depth + 1, members: [], entries: [] }
          nodes.set(path, next)
          branch.entries.push(next)
        }
        next.members.push(t)
        branch = next
      }
    branch.entries.push({ t, index, y: 0, row: t.height ?? height })
  }
  const stack = [...root.entries].reverse()
  while (stack.length) {
    const v = stack.pop()!
    if ('t' in v) {
      v.y = y
      items.push(v)
      y += v.row
    } else {
      const collapsed = closed.has(v.path)
      groups.push({ path: v.path, depth: v.depth, members: v.members, closed: collapsed, y, row: 34 })
      y += 34
      if (!collapsed) for (let i = v.entries.length - 1; i >= 0; i--) stack.push(v.entries[i])
    }
  }
  return { items, groups, height: y }
}
