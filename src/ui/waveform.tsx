import { memo, useLayoutEffect, useRef, useState } from 'react'
import { nativeChannel, stereoClip } from '../channels'
import { clamp, sourceFrame, mapSource } from '../domain'
import { clipFade, envelope, gain } from '../engine/math'
import type { TempoMap } from '../engine/time'
import { RATE, type Clip, type PCM } from '../model'
import { extrema, pyramid } from '../wave'
import { canvasContext } from './common'

interface WaveProps {
  c: Clip
  pcm?: PCM
  map: TempoMap
  offset: number
  pps: number
  w: number
  h: number
  tint: string
}

export const Waveform = memo(function Waveform({ c, pcm, map, offset, pps, w, h, tint }: WaveProps) {
  const ref = useRef<HTMLCanvasElement>(null)
  const [window, setWindow] = useState<{ pcm: PCM; start: number; end: number; channels: Float32Array[] }>()
  useLayoutEffect(() => {
    if (c.kind !== 'audio' || !pcm?.stream) {
      setWindow(undefined)
      return
    }
    const stream = pcm.stream
    const a = sourceFrame(c, pcm.rate, offset),
      b = sourceFrame(c, pcm.rate, offset + (w * RATE) / pps)
    if (Math.abs(a - b) / w >= stream.previewStride) {
      setWindow(undefined)
      return
    }
    const start = clamp(Math.floor(Math.min(a, b)) - 2, 0, stream.frames)
    const end = clamp(Math.ceil(Math.max(a, b)) + 3, start, stream.frames)
    if (!end || end <= start || (end - start) * stream.channels > 4194304) {
      setWindow(undefined)
      return
    }
    if (window?.pcm === pcm && window.start <= start && window.end >= end) return
    if (window && window.pcm !== pcm) setWindow(undefined)
    let canceled = false
    const timer = globalThis.setTimeout(() => {
      void import('../media/stream')
        .then(async ({ readWindow }) => {
          const channels = await readWindow(stream, start, end)
          if (!canceled) setWindow({ pcm, start, end, channels })
        })
        .catch(() => {
          if (!canceled && ref.current)
            ref.current.title = 'Detailed samples could not be read. Showing peak overview.'
        })
    }, 30)
    return () => {
      canceled = true
      clearTimeout(timer)
    }
  }, [c, pcm, offset, pps, w])
  useLayoutEffect(() => {
    if (!ref.current || h < 1 || w < 1) return
    const g = canvasContext(ref.current, w, h)
    g.fillStyle = g.strokeStyle = tint
    const scale = RATE / pps
    if (c.kind === 'audio' && pcm) {
      const a = sourceFrame(c, pcm.rate, offset),
        b = sourceFrame(c, pcm.rate, offset + w * scale)
      const detail =
        window?.pcm === pcm && window.start <= Math.min(a, b) && window.end >= Math.max(a, b) - 1
          ? window
          : null
      const channels = detail?.channels ?? pcm.channels
      const stride = detail ? 0 : (pcm.stream?.previewStride ?? 0)
      const count = pcm.stream?.channels ?? channels.length
      const display = Array.from(
        { length: stereoClip(c, count) ? 2 : 1 },
        (_, i) => channels[nativeChannel(c, i, count)],
      )
      const height = h / display.length
      const bounds = [0, 0]
      const amp = gain(c.gainDb)
      const env = c.automation && envelope(c.automation, 'gainDb', map, c.gainDb, c.start)
      const source = (x: number) => sourceFrame(c, pcm.rate, x * scale + offset) - (detail?.start ?? 0)
      for (let i = 0; i < display.length; i++) {
        const data = display[i]
        if (!data) continue
        const mid = height * (i + 0.5),
          mul = height * 0.47
        const y = (a: number, t: number) =>
          mid - clamp(a * (env?.amplitude(t) ?? amp) * clipFade(c, t), -1, 1) * mul
        g.globalAlpha = 0.28
        g.fillRect(0, Math.round(mid), w, 1)
        g.globalAlpha = 0.92
        if (!stride && Math.abs(source(1) - source(0)) <= 1 && !c.warp) {
          const step = source(1) - source(0)
          const a = source(0)
          const first = Math.max(0, Math.floor(Math.min(a, source(w))) - 1)
          const last = Math.min(data.length - 1, Math.ceil(Math.max(a, source(w))) + 1)
          g.beginPath()
          g.lineWidth = 1.25
          for (let j = first; j <= last; j++) {
            const x = (j - a) / step
            const line = y(data[j], x * scale + offset)
            g.lineTo(x, line)
            if (Math.abs(step) <= 0.2) g.fillRect(x - 1.7, line - 1.7, 3.4, 3.4)
          }
          g.stroke()
        } else {
          const levels = pyramid(data)
          for (let x = 0; x < w; x++) {
            const t = x * scale + offset
            // A pixel covers a half-open range of sample boundaries. The
            // first stored sample in a reversed clip lies just below its end.
            const s0 = c.reverse ? mapSource(c, pcm.rate, c.length - t) - (detail?.start ?? 0) : source(x)
            const s1 = c.reverse
              ? mapSource(c, pcm.rate, Math.max(0, c.length - (t + scale))) - (detail?.start ?? 0)
              : source(x + 1)
            if (stride)
              extrema(
                data,
                2 * Math.floor(Math.min(s0, s1) / stride),
                2 * Math.ceil(Math.max(s0, s1) / stride),
                levels,
                bounds,
              )
            else extrema(data, s0, s1, levels, bounds)
            const top = y(bounds[1], t),
              bottom = y(bounds[0], t)
            g.fillRect(x, top, 1, Math.max(1, bottom - top))
          }
        }
      }
    } else if (c.kind === 'midi') {
      let lowest = 60,
        highest = 71
      for (const n of c.notes) {
        lowest = Math.min(lowest, n.pitch)
        highest = Math.max(highest, n.pitch)
      }
      for (const n of c.notes) {
        const start = map.tickToFrame(c.startTick + n.tick) - c.start
        const end = map.tickToFrame(c.startTick + n.tick + n.duration) - c.start
        g.globalAlpha = 0.42 + (0.58 * n.velocity) / 127
        const nh = (h - 4) / (highest - lowest + 1)
        g.fillRect(
          (start - offset) / scale,
          2 + (highest - n.pitch) * nh,
          Math.max(2, (end - start) / scale - 1),
          Math.max(2, Math.min(6, nh - 0.5)),
        )
      }
    }
    if (c.fadeIn || c.fadeOut) {
      g.strokeStyle = '#fff'
      g.globalAlpha = 0.85
      g.lineWidth = 1.25
      g.beginPath()
      for (let x = 0; x <= Math.ceil(w); x++) {
        const f = clipFade(c, offset + x * scale)
        g.lineTo(x, 1 + (1 - f) * (h - 2))
      }
      g.stroke()
    }
  }, [c, pcm, map, offset, pps, w, h, tint, window])
  return <canvas ref={ref} style={{ width: w, height: h }} aria-hidden="true" />
})
