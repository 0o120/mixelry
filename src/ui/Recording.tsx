import { useEffect, useRef } from 'react'
import { outputChannels } from '../inputs'
import { RATE } from '../model'
import { clock } from '../domain'
import { canvasContext, type Props } from './common'

export function Recording({ u, track, w, h }: Props & { track: string; w: number; h: number }) {
  const ref = useRef<HTMLCanvasElement>(null)
  const peaks = u.capture.peaks
  const route = u.capture.armed.get(track)
  const origin = u.origin,
    pps = u.pps
  useEffect(() => {
    if (!peaks || !ref.current) return
    const g = canvasContext(ref.current, w, h)
    let key = -1
    function draw() {
      if (!peaks || key === peaks.revision) return
      key = peaks.revision
      const { start, end, from } = peaks.bounds
      const left = Math.max(0, ((start - origin) * pps) / RATE)
      const right = Math.min(w, ((end - origin) * pps) / RATE)
      g.clearRect(0, 0, w, h)
      if (right <= left) return
      g.fillStyle = '#632b39dd'
      g.fillRect(left, 1, right - left, h - 3)
      g.strokeStyle = '#ff7c87'
      g.strokeRect(left + 0.5, 1.5, right - left - 1, h - 4)
      g.fillStyle = '#ffc2c8'
      const ports = outputChannels(route, peaks.low.length)
      const channels = ports.length
      const height = (h - 22) / channels
      const ix = (x: number) =>
        (((origin - start + from) * peaks.rate) / RATE + (x * peaks.rate) / pps) / peaks.stride
      for (let c = 0; c < channels; c++) {
        const low = peaks.low[ports[c]],
          high = peaks.high[ports[c]]
        if (!low || !high) continue
        const mid = 18 + (c + 0.5) * height
        for (let x = Math.floor(left) + 1; x < right - 1; x++) {
          const first = Math.max(0, Math.floor(ix(x))),
            last = Math.min(peaks.columns, Math.ceil(ix(x + 1)))
          let a = 0,
            b = 0
          for (let j = first; j < last; j++) {
            a = Math.min(a, low[j])
            b = Math.max(b, high[j])
          }
          g.fillRect(x, mid - b * height * 0.47, 1, Math.max(1, (b - a) * height * 0.47))
        }
      }
      if (right - left > 26) {
        g.save()
        g.beginPath()
        g.rect(left, 0, right - left, h)
        g.clip()
        g.fillStyle = '#ffe5e7'
        g.font = '500 10px "IBM Plex Mono",monospace'
        g.fillText(
          'REC ' +
            clock((peaks.written * RATE) / peaks.rate) +
            (peaks.clipped ? '  CLIP' : '') +
            (peaks.gaps ? '  GAP' : ''),
          left + 6,
          14,
        )
        g.restore()
      }
    }
    draw()
    const timer = window.setInterval(draw, 85)
    return () => window.clearInterval(timer)
  }, [w, h, origin, pps, peaks, route])
  return (
    <canvas
      className="recording-wave"
      aria-label="Live input waveform"
      ref={ref}
      style={{ width: w, height: h }}
    />
  )
}
