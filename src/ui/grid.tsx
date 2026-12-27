import { memo, useLayoutEffect, useRef } from 'react'
import type { TempoMap, MeterMap } from '../engine/time'
import { timelineGrid, barGrid, gridBar } from '../timeline-grid'
import { RATE } from '../model'
import { canvasContext } from './common'

type GridProps = {
  w: number
  h: number
  map: TempoMap
  meter: MeterMap
  origin: number
  pps: number
  ruler?: boolean
}
export const Grid = memo(function Grid({ w, h, map, meter, origin, pps, ruler = false }: GridProps) {
  const ref = useRef<HTMLCanvasElement>(null)
  useLayoutEffect(() => {
    const g = canvasContext(ref.current!, w, h)
    const xOf = (f: number) => ((f - origin) * pps) / RATE
    const first = map.frameToTick(origin)
    const grid = timelineGrid(map, meter, origin, pps)
    const { px, stride, frames, subdivisions } = grid
    const position = meter.position(first)
    g.font = '500 11px "IBM Plex Mono",monospace'
    g.textBaseline = 'middle'
    if (frames) {
      for (let f = Math.floor(origin / frames) * frames; f <= origin + (w * RATE) / pps; f += frames) {
        const x = Math.round(xOf(f)),
          major = f % (frames * 8) === 0
        g.fillStyle = major ? '#363b42' : '#262a31'
        g.fillRect(x, ruler ? 14 : 0, 1, h)
        if (ruler && major) {
          g.fillStyle = '#c1c7ce'
          g.fillText(f.toLocaleString('en-US'), x + 4, 24)
        }
      }
      return
    }
    let bar = gridBar(position.bar, stride)
    let lastLabel = -120
    for (let iter = 0; iter < Math.max(1024, w); iter++, bar += stride) {
      const { tick, to, step } = barGrid(meter, bar, grid)
      const x = xOf(map.tickToFrame(tick))
      if (x > w) break

      if (!ruler && bar % 2 === 1 && stride === 1) {
        g.fillStyle = 'rgba(255,255,255,0.011)'
        g.fillRect(x, 0, xOf(map.tickToFrame(to)) - x, h)
      }
      const startAt = stride === 1 ? Math.max(0, Math.floor((first - tick) / step)) : 0
      for (let b = startAt; b === 0 || (stride === 1 && tick + b * step < to - 1e-6); b++) {
        const X = Math.round(xOf(map.tickToFrame(tick + step * b)))
        if (X > w) break
        if (X < 0) continue
        const major = b === 0,
          beat = b % subdivisions === 0
        if (ruler) {
          g.fillStyle = major ? '#686e79' : beat ? '#484d58' : '#383c44'
          const tickH = major ? 15 : beat ? 9 : 4
          g.fillRect(X, h - tickH, 1, tickH)
          if ((major || (beat && px > 95)) && X - lastLabel > 36) {
            g.fillStyle = major ? '#d1d5dc' : '#9298a4'
            g.fillText(String(bar) + (major ? '' : '.' + (1 + b / subdivisions)), X + 5, h - 12)
            lastLabel = X
          }
        } else {
          g.fillStyle = major ? '#343940' : beat ? '#292d34' : '#22262d'
          g.fillRect(X, 0, 1, h)
        }
      }
    }
  }, [w, h, map, meter, origin, pps, ruler])
  return <canvas className="grid-canvas" ref={ref} aria-hidden="true" style={{ width: w, height: h }} />
})
