import { memo, useLayoutEffect, useMemo, useRef } from 'react'
import type { Clip, Track, Sources } from '../model'
import { nativeChannel, stereoClip } from '../channels'
import { audioLayers, overviewClips } from '../overview'
import { beginClipDrag, focusVisibleClip } from './clip-pointer'
import { timeMenu } from './time-pointer'
import { clamp, clock, mapSource } from '../domain'
import { clipFade, envelope, gain } from '../engine/math'
import type { TempoMap } from '../engine/time'
import { extrema, pyramid } from '../wave'
import { canvasContext, menuKey, type Props } from './common'

type Dense = Props & {
  t: Track
  visible: Clip[]
  w: number
  h: number
  ppf: number
  origin: number
  map: TempoMap
  sources: Sources
  selection: Set<string>
}
/** One canvas per dense row uses envelope-weighted extrema. The normal
 * clip controls return as the user zooms in. */
export const DenseClips = memo(
  function DenseClips({ u, t, visible, w, h, ppf, origin, map, sources, selection }: Dense) {
    const ref = useRef<HTMLCanvasElement>(null)
    const sorted = useMemo(() => visible.slice().sort((a, b) => a.start - b.start), [visible])
    const primary = selection.values().next().value
    const index = primary ? sorted.findIndex((c) => c.id === primary) : -1
    const selected = index < 0 && selection.size ? sorted.findIndex((c) => selection.has(c.id)) : index
    useLayoutEffect(() => {
      const g = canvasContext(ref.current!, w, h)
      const ink = overviewClips(visible, sources, ppf, selection)
      const front = audioLayers(ink, origin, ppf, w)
      const highlights: number[] = []
      const peaks = [0, 0]
      const body = h - 26
      let lastLabel = -Infinity
      for (let index = 0; index < ink.length; index++) {
        const c = ink[index]
        const left = (c.start - origin) * ppf,
          end = left + c.length * ppf
        const lo = Math.max(0, Math.floor(left)),
          hi = Math.min(w, Math.ceil(end))
        if (hi <= lo) continue
        const active = selection.has(c.id),
          color = c.color ?? t.color
        const alpha = c.muted ? 0.2 : 1
        if (active) highlights.push(lo, hi)
        g.fillStyle = color
        g.globalAlpha = (active ? 0.28 : 0.085) * alpha
        g.fillRect(lo, 0, Math.max(1, hi - lo), h)
        g.globalAlpha = (active ? 0.86 : 0.36) * alpha
        g.fillRect(lo, 0, Math.max(1, hi - lo - 1), 13)
        if (left >= lastLabel + 64 || (active && end - left > 30)) {
          g.globalAlpha = 0.9
          g.fillStyle = active ? '#162026' : '#f1f4fb'
          g.font = '10px Inter, sans-serif'
          if (end - left > 45) g.fillText(c.name.slice(0, 22), lo + 3, 10, hi - lo - 6)
          lastLabel = left
        }
        g.fillStyle = color
        g.globalAlpha = 0.84 * alpha
        if (c.kind === 'midi') {
          for (const note of c.notes) {
            const x = (map.tickToFrame(c.startTick + note.tick) - origin) * ppf
            const b = (map.tickToFrame(c.startTick + note.tick + note.duration) - origin) * ppf
            if (b < lo || x > hi) continue
            g.fillRect(
              Math.max(lo, x),
              16 + body * (1 - note.pitch / 127),
              Math.max(1, Math.min(hi, b) - Math.max(lo, x)),
              2,
            )
          }
        } else {
          const pcm = sources[c.assetId]
          if (!pcm) {
            g.fillStyle = '#e28989'
            g.fillRect(lo, h / 2, hi - lo, 2)
            continue
          }
          const count = pcm.stream?.channels ?? pcm.channels.length
          const n = stereoClip(c, count) ? 2 : 1
          const stride = pcm.stream?.previewStride ?? 0
          const line = c.automation && envelope(c.automation, 'gainDb', map, c.gainDb, c.start)
          const base = gain(c.gainDb)
          const step = body / n,
            half = step * 0.48
          const channelL = pcm.channels[nativeChannel(c, 0, count)]
          const channelR = n === 2 ? pcm.channels[nativeChannel(c, 1, count)] : undefined
          const treeL = channelL && pyramid(channelL),
            treeR = channelR && pyramid(channelR)
          for (let i = lo; i < hi; i++) {
            if (index < front[i]) continue
            const from = clamp((i - left) / ppf, 0, c.length),
              to = clamp((i + 1 - left) / ppf, 0, c.length)
            const a = mapSource(c, pcm.rate, c.reverse ? c.length - to : from)
            const b = mapSource(c, pcm.rate, c.reverse ? c.length - from : to)
            const tick = (from + to) * 0.5,
              amp = clipFade(c, tick) * (line?.amplitude(tick) ?? base)
            for (let side = 0; side < n; side++) {
              const ch = side ? channelR : channelL,
                tree = side ? treeR : treeL
              if (!ch || !tree) continue
              const mid = 16 + step * (side + 0.5)
              if (stride) extrema(ch, 2 * Math.floor(a / stride), 2 * Math.ceil(b / stride), tree, peaks)
              else extrema(ch, a, b, tree, peaks)
              const top = mid - clamp(peaks[1] * amp, -1, 1) * half
              const bottom = mid - clamp(peaks[0] * amp, -1, 1) * half
              g.fillRect(i, top, 1, Math.max(1, bottom - top))
            }
          }
        }
      }
      g.globalAlpha = 1
      g.fillStyle = '#e3fff4'
      for (let i = 0; i < highlights.length; i += 2) {
        const left = highlights[i],
          span = highlights[i + 1] - left
        g.fillRect(left, 0, span, 1)
        g.fillRect(left, h - 1, span, 1)
      }
    }, [w, h, visible, origin, ppf, sources, map, selection, t.color])
    function hit(clientX: number) {
      const frame = origin + (clientX - ref.current!.getBoundingClientRect().left) / ppf
      for (let i = visible.length - 1; i >= 0; i--) {
        const c = visible[i]
        if (frame >= c.start && frame < c.start + c.length) return c
      }
    }
    function select(c: Clip, extend = false) {
      u.clearEditRange()
      u.select(t.id, c.id, extend)
      if (!extend) u.seek(c.start)
    }
    function zoom(c: Clip) {
      select(c)
      u.fit({ start: c.start, end: c.start + c.length })
      focusVisibleClip(t.id, c.id)
    }
    const current = sorted[Math.max(0, selected)]
    return (
      <canvas
        className="dense-clips"
        ref={ref}
        role="slider"
        aria-keyshortcuts="Shift+F10"
        aria-label={t.name + ' · ' + visible.length + ' visible clips'}
        tabIndex={0}
        aria-valuemin={1}
        aria-valuemax={visible.length}
        aria-valuenow={Math.max(1, selected + 1)}
        aria-valuetext={
          current.name +
          ' at ' +
          clock(current.start) +
          ' · ' +
          current.start +
          ' to ' +
          (current.start + current.length) +
          ' frames · arrows select, Enter zooms'
        }
        style={{ width: w, height: h }}
        title="Drag a title to move a clip · Click below to seek or drag to select time · Double-click to zoom"
        onPointerMove={(e) => {
          if (e.buttons) return
          const rect = e.currentTarget.getBoundingClientRect()
          const title = e.clientY - rect.top < 13
          const c = title || e.ctrlKey || e.metaKey ? hit(e.clientX) : undefined
          e.currentTarget.style.cursor = c && title ? 'grab' : 'text'
        }}
        onPointerDown={(e) => {
          const item = hit(e.clientX)
          if (!item || e.button !== 0) return
          e.stopPropagation()
          beginClipDrag(e, u, t, item, w, true)
        }}
        onDoubleClick={(e) => {
          const c = hit(e.clientX)
          if (c) zoom(c)
        }}
        onContextMenu={(e) => {
          const c = hit(e.clientX)
          if (!c) return
          e.preventDefault()
          e.stopPropagation()
          if (
            e.clientY - e.currentTarget.getBoundingClientRect().top >= 13 &&
            timeMenu(u, e.clientX, e.clientY, t.id)
          )
            return
          u.clearEditRange()
          if (!selection.has(c.id)) select(c)
          u.contextMenu = { kind: 'clip', x: e.clientX, y: e.clientY }
          u.notify()
        }}
        onKeyDown={(e) => {
          if (
            menuKey(e, u, 'clip', () => {
              if (!selection.has(current.id)) select(current)
            })
          )
            return
          if (!['ArrowRight', 'ArrowLeft', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'Enter'].includes(e.key))
            return
          e.preventDefault()
          e.stopPropagation()
          if (e.key === 'Enter') {
            zoom(current)
            return
          }
          const next =
            e.key === 'Home'
              ? 0
              : e.key === 'End'
                ? sorted.length - 1
                : selected + (e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -1 : 1)
          select(sorted[clamp(next, 0, sorted.length - 1)], e.shiftKey)
        }}
      />
    )
  },
  (a, b) =>
    a.t === b.t &&
    a.visible === b.visible &&
    a.w === b.w &&
    a.h === b.h &&
    a.origin === b.origin &&
    a.ppf === b.ppf &&
    a.sources === b.sources &&
    a.map === b.map &&
    a.selection === b.selection,
)
