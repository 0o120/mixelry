import { useLayoutEffect, useRef } from 'react'
import { ChevronRight, ChevronDown, Folder, FolderOpen } from 'lucide-react'
import { RATE } from '../model'
import { toggleFolder, within, type FolderHeader } from '../folders'
import { clock } from '../domain'
import { Btn, canvasContext, color, type Props } from './common'
import './folders.css'

export function FolderRow({
  u,
  folder,
  head,
  width,
}: Props & { folder: FolderHeader; head: number; width: number }) {
  const { path, closed, y, row, members, depth } = folder
  const ref = useRef<HTMLCanvasElement>(null)
  const muted = members.every((t) => t.muted)
  const origin = u.origin,
    ppf = u.pps / RATE
  const locked = members.some((t) => t.locked)
  useLayoutEffect(() => {
    const g = canvasContext(ref.current!, width, row)
    const h = (row - 10) / members.length
    for (const [i, t] of members.entries()) {
      g.fillStyle = t.color
      for (const c of t.clips) {
        if (c.kind === 'audio' && c.take && c.muted) continue
        const left = (c.start - origin) * ppf,
          right = (c.start + c.length - origin) * ppf
        if (left > width || right < 0) continue
        g.globalAlpha = t.muted || c.muted ? 0.16 : 0.7
        g.fillRect(
          Math.max(0, left),
          5 + i * h,
          Math.max(1, Math.min(right, width) - Math.max(0, left)),
          Math.max(1, h - 1),
        )
      }
    }
  }, [members, width, row, origin, ppf])
  function fold() {
    u.edit((closed ? 'Expand ' : 'Collapse ') + path, (s) => toggleFolder(s, path))
  }
  function select() {
    if (closed) fold()
    if (locked) {
      u.alert('Unlock group members to select all their clips.')
      return
    }
    const affected = u.song.tracks.filter((t) => within(t, path) && !t.hidden)
    let start = Infinity,
      end = 0
    const ids: string[] = []
    for (const t of affected)
      for (const c of t.clips) {
        if (c.kind === 'audio' && c.take && c.muted) continue
        start = Math.min(start, c.start)
        end = Math.max(end, c.start + c.length)
        ids.push(c.id)
      }
    if (!ids.length) {
      u.alert('The folder has no arranged clips.')
      return
    }
    u.trackId = affected.find((t) => t.clips.some((c) => c.id === ids[0]))?.id ?? u.trackId
    u.selected = ids
    u.noteSelection = []
    u.range = { start, end }
    u.alert(path + ' · ' + ids.length + ' clips · ' + clock(end - start))
  }
  return (
    <div
      className="folder-row"
      data-folder={path}
      style={{ ...color(members[0].color), top: y, height: row, gridTemplateColumns: head + 'px 1fr' }}
    >
      <div className="folder-heading" style={{ paddingLeft: Math.min(6 + depth * 13, head / 4) }}>
        <button
          type="button"
          className="folder-toggle"
          title={(closed ? 'Expand ' : 'Collapse ') + path}
          aria-expanded={!closed}
          onClick={fold}
        >
          {closed ? <ChevronRight /> : <ChevronDown />}
          {closed ? <Folder /> : <FolderOpen />}
          <strong>{path.split('/').at(-1)}</strong> <small>{members.length}</small>
        </button>
        <Btn
          title={(muted ? 'Unmute all in ' : 'Mute all in ') + path}
          className="mute"
          active={muted}
          onClick={() =>
            u.edit('Folder mute', (s) => {
              for (const t of s.tracks) if (!t.hidden && within(t, path)) t.muted = !muted
            })
          }
        >
          M
        </Btn>
      </div>
      <button
        className="folder-preview"
        type="button"
        aria-label={'Select contents of ' + path}
        title={'Select clips in ' + path}
        onClick={select}
      >
        <canvas ref={ref} aria-hidden="true" />
      </button>
    </div>
  )
}
