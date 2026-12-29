import { useEffect, useMemo, useRef } from 'react'
import { clock, sourceFrame } from '../domain'
import { TempoMap } from '../engine/time'
import type { Range, Song, Sources } from '../model'
import { extrema, pyramid } from '../wave'

/** Project-frame overview. Both versions share a horizontal scale. The
 * shaded range shows material being replaced and its new duration. */
export function Diagram({
  song,
  sources,
  bounds,
  region,
  focus,
  label,
  seams = [],
}: {
  song: Song
  sources: Sources
  bounds: Range
  region: Range
  focus?: string[]
  label: string
  seams?: number[]
}) {
  const view = useRef<HTMLCanvasElement>(null)
  const map = useMemo(() => new TempoMap(song.tempo), [song])
  const tracks = useMemo(
    () => song.tracks.filter((t) => (!focus || focus.includes(t.id)) && t.clips.length),
    [song.tracks, focus],
  )
  const height = Math.min(7, Math.max(1, tracks.length)) * 23 + 20
  useEffect(() => {
    const canvas = view.current
    if (!canvas) return
    const draw = () => {
      const width = canvas.getBoundingClientRect().width
      if (!width) return
      const ratio = Math.min(3, window.devicePixelRatio || 1)
      canvas.width = Math.ceil(width * ratio)
      canvas.height = Math.ceil(height * ratio)
      const g = canvas.getContext('2d')
      if (!g) return
      g.scale(ratio, ratio)
      const left = Math.min(94, Math.floor(width * 0.25))
      const scale = (width - left) / Math.max(1, bounds.end - bounds.start)
      const x = (f: number) => left + (f - bounds.start) * scale
      g.fillStyle = '#14171b'
      g.fillRect(0, 0, width, height)
      g.fillStyle = '#b6f77912'
      g.fillRect(x(region.start), 0, (region.end - region.start) * scale, height)
      g.font = '11px Inter, sans-serif'
      g.fillStyle = '#c0c7d0'
      g.fillText(clock(region.start), x(region.start) + 4, 13)
      for (const [row, t] of tracks.slice(0, 7).entries()) {
        const y = 20 + 23 * row
        g.save()
        g.beginPath()
        g.rect(0, y, left - 6, 22)
        g.clip()
        g.fillStyle = '#d5dae4'
        g.fillText(t.name, 7, y + 14)
        g.restore()
        g.save()
        g.beginPath()
        g.rect(left, y, width - left, 22)
        g.clip()
        g.fillStyle = '#ffffff0b'
        g.fillRect(left, y, width - left, 21)
        for (const c of t.clips) {
          if (c.muted || c.start >= bounds.end || c.start + c.length <= bounds.start) continue
          const a = Math.max(left, x(c.start)),
            b = Math.min(width, x(c.start + c.length))
          g.fillStyle = c.color ?? t.color
          g.globalAlpha = 0.36
          g.fillRect(a, y, Math.max(1, b - a - 0.5), 21)
          g.globalAlpha = 1
          if (c.kind === 'audio') {
            const pcm = sources[c.assetId],
              data = pcm?.channels[c.channel ?? 0]
            if (!data) continue
            const levels = pyramid(data),
              stride = pcm.stream?.previewStride
            const sample = (p: number) =>
              sourceFrame(c, pcm.rate, Math.min(c.length - 1, Math.max(0, (p - x(c.start)) / scale)))
            const peaks = [0, 0]
            for (let p = a; p < b; p++) {
              const s0 = sample(p),
                s1 = sample(p + 1)
              const low = Math.min(s0, s1),
                high = Math.max(s0, s1)
              if (stride)
                extrema(data, 2 * Math.floor(low / stride), 2 * Math.ceil((high + 1) / stride), levels, peaks)
              else extrema(data, low, high + 1, levels, peaks)
              const lo = Math.max(-1, peaks[0]),
                hi = Math.min(1, peaks[1])
              g.fillRect(p, y + 10.5 - 10 * hi, 1, Math.max(1, (hi - lo) * 10))
            }
          } else
            for (const n of c.notes) {
              const l = x(map.exactFrame(c.startTick + n.tick)),
                r = x(map.exactFrame(c.startTick + n.tick + n.duration))
              if (l < b && r > a)
                g.fillRect(
                  Math.max(l, a),
                  y + 1 + (127 - n.pitch) * 0.14,
                  Math.max(1, Math.min(r, b) - Math.max(l, a)),
                  1.5,
                )
            }
        }
        g.restore()
      }
      g.fillStyle = '#b6f779'
      for (const f of [region.start, ...seams, region.end])
        g.fillRect(Math.min(width - 1, x(f)), 0, 1, height)
    }
    const observer = new ResizeObserver(draw)
    observer.observe(canvas)
    draw()
    return () => observer.disconnect()
  }, [tracks, sources, bounds, region, seams, map, height])
  return (
    <div className="arrange-overview">
      <div>
        <b>{label}</b>
        <small>
          {clock(region.end - region.start)} · {(region.end - region.start).toLocaleString('en-US')} frames
        </small>
      </div>
      <canvas
        ref={view}
        style={{ height }}
        role="img"
        aria-label={
          label + ' · ' + clock(region.start) + ' to ' + clock(region.end) + ' · ' + tracks.length + ' tracks'
        }
      />
      {tracks.length > 7 && <small>First 7 of {tracks.length} source tracks shown</small>}
    </div>
  )
}
