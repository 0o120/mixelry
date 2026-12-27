import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { clamp, clock, extent } from '../domain'
import type { Song, Track } from '../model'
import { Btn, canvasContext, Num, useSize, type Props } from './common'
import './versions.css'

const rows = 8
type Pair = { current?: Track; saved?: Track }
function compareTracks(a: Song, b: Song) {
  const pairs = new Map<string, Pair>()
  for (const t of a.tracks) pairs.set(t.id, { current: t })
  for (const t of b.tracks) pairs.set(t.id, { ...pairs.get(t.id), saved: t })
  return [...pairs.values()].filter((p) => p.current?.clips.length || p.saved?.clips.length)
}

export function VersionMap({ u, a, b }: Props & { a: Song; b: Song }) {
  const [page, setPage] = useState(0)
  const timeline = useRef<HTMLCanvasElement>(null)
  const readout = useRef<HTMLInputElement>(null)
  const { ref, w, h } = useSize<HTMLDivElement>()
  const all = useMemo(() => compareTracks(a, b), [a, b])
  const length = useMemo(() => Math.max(1, extent(a), extent(b)), [a, b])
  const offset = clamp(page, 0, Math.ceil(all.length / rows) - 1) * rows
  const tracks = useMemo(() => all.slice(offset, offset + rows), [all, offset])
  useLayoutEffect(() => {
    if (!timeline.current || !tracks.length) return
    const g = canvasContext(timeline.current, w, h)
    const scale = w / length,
      height = h / tracks.length
    g.fillStyle = '#16191e'
    g.fillRect(0, 0, w, h)
    g.fillStyle = '#31353c'
    for (let i = 1; i < 8; i++) g.fillRect(Math.round((i * w) / 8), 0, 1, h)
    for (const [i, { current, saved }] of tracks.entries()) {
      const y = i * height
      g.fillStyle = '#454c58'
      g.fillRect(0, y, w, 1)
      function paint(track: Track | undefined, base: number, color: string) {
        if (!track) return
        g.fillStyle = color
        for (const c of track.clips) {
          g.globalAlpha = track.muted || c.muted ? 0.38 : 1
          const start = scale * c.start,
            wide = Math.max(1, scale * c.length - 0.8)
          g.fillRect(start, base, wide, height / 2 - 5)
          if (c.fadeIn || c.fadeOut) {
            g.fillStyle = '#16191e'
            g.beginPath()
            g.moveTo(start, base + height / 2 - 5)
            g.lineTo(start, base)
            g.lineTo(start + Math.min(wide, c.fadeIn * scale), base)
            g.fill()
            g.beginPath()
            g.moveTo(start + wide, base + height / 2 - 5)
            g.lineTo(start + wide, base)
            g.lineTo(start + wide - Math.min(wide, c.fadeOut * scale), base)
            g.fill()
            g.fillStyle = color
          }
        }
        g.globalAlpha = 1
      }
      paint(current, y + 3, '#b6e588')
      paint(saved, y + height / 2 + 1, '#8bc8ff')
    }
  }, [w, h, tracks, length])
  useEffect(() => {
    let raf = 0,
      previous = -1
    function display() {
      const frame = clamp(u.cursor(), 0, length)
      if (frame !== previous && readout.current) {
        readout.current.value = String(frame)
        readout.current.setAttribute('aria-valuetext', clock(frame) + ' · ' + frame + ' frames')
        ref.current?.style.setProperty('--pos', (frame / length) * 100 + '%')
        previous = frame
      }
      raf = requestAnimationFrame(display)
    }
    display()
    return () => cancelAnimationFrame(raf)
  }, [u, ref, length])
  if (!all.length) return <p>No arranged clips in these versions.</p>
  return (
    <div className="version-map stack">
      <div className="between">
        <span>
          <b>A</b> Current above
        </span>
        <span>
          <b>B</b> Saved below
        </span>
        <small>{clock(length)}</small>
      </div>
      <div className="version-map-rows">
        <div>
          {tracks.map(({ current, saved }) => {
            const name = (current ?? saved)!.name
            return (
              <span title={name} key={(current ?? saved)!.id}>
                {name}
              </span>
            )
          })}
        </div>
        <div ref={ref} className="version-canvas">
          <canvas
            ref={timeline}
            role="img"
            aria-label={tracks
              .map(
                ({ current, saved }) =>
                  (current ?? saved)!.name +
                  ' · ' +
                  (current?.clips.length ?? 0) +
                  ' current, ' +
                  (saved?.clips.length ?? 0) +
                  ' saved clips',
              )
              .join('. ')}
          />
          <i aria-hidden="true" />
          <input
            type="range"
            min={0}
            max={length}
            step={1}
            defaultValue={clamp(u.cursor(), 0, length)}
            aria-label="Comparison cursor"
            ref={readout}
            onChange={(e) => u.seekVisible(+e.currentTarget.value)}
          />
        </div>
      </div>
      <div className="between">
        <label>
          Frame{' '}
          <Num label="Compare from frame" value={u.position} min={0} max={length} onSet={u.seekVisible} />
        </label>
        {all.length > rows && (
          <div className="flex">
            <Btn title="Previous comparison rows" disabled={!offset} onClick={() => setPage(page - 1)}>
              Prev
            </Btn>
            <Btn
              title="Next comparison rows"
              disabled={offset + rows >= all.length}
              onClick={() => setPage(page + 1)}
            >
              Next
            </Btn>
          </div>
        )}
      </div>
    </div>
  )
}
