import { useEffect, useRef, useState, type RefObject } from 'react'
import { pictures } from '../media/video/items'
import { PictureRenderer } from '../media/video/scene'
import { RATE } from '../model'
import type { Props } from '../ui/common'
import type { AdrClock, AdrLine } from './state'
import { formatCode, toPicture, toSamples } from './timecode'

export type Slate = { current: { until: number } | undefined }
/** At the head of a reel there may be less picture than the requested
 * pre-roll. Complete that part in silence, entirely before audio starts. */
export async function beforeZero(signal: AbortSignal, slate: Slate, start: number, roll: number) {
  signal.throwIfAborted()
  const ms = ((roll - start) * 1000) / RATE
  if (ms <= 0) return
  const state = { until: performance.now() + ms }
  slate.current = state
  await new Promise<void>((resolve) => {
    function done() {
      if (slate.current === state) slate.current = undefined
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal.addEventListener('abort', done, { once: true })
  })
  signal.throwIfAborted()
}

type PromptProps = Props & {
  clock: AdrClock
  line?: AdrLine
  idle: number
  roll?: number
  slate?: RefObject<{ until: number } | undefined>
  running: boolean
  recording?: boolean
}
export function Prompt({ u, clock, line, idle, roll = 0, slate, running, recording }: PromptProps) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const label = useRef<HTMLSpanElement>(null)
  const count = useRef<HTMLSpanElement>(null)
  const streamer = useRef<HTMLDivElement>(null)
  const progress = useRef<HTMLDivElement>(null)
  const [error, setError] = useState('')
  const props = useRef({ clock, line, idle, roll, slate, running, recording })
  useEffect(() => {
    props.current = { clock, line, idle, roll, slate, running, recording }
  }, [clock, line, idle, roll, slate, running, recording])
  useEffect(() => {
    const ctx = canvas.current?.getContext('2d')
    if (!ctx) return
    const back = document.createElement('canvas')
    back.width = ctx.canvas.width
    back.height = ctx.canvas.height
    const buffer = back.getContext('2d')
    const renderer = new PictureRenderer(u.project.assets, u.blobs)
    const items = pictures(u.song)
    let lastIdle: typeof props.current | undefined
    let closed = false,
      raf = 0,
      painted = -1,
      busy = false
    function update() {
      if (closed) return
      raf = requestAnimationFrame(update)
      const { clock, line, idle, roll, slate, running, recording } = props.current
      if (!running && lastIdle === props.current && !busy) return
      lastIdle = !running && !busy ? props.current : undefined
      const state = slate?.current
      const sample =
        running && state
          ? Math.min(0, Math.floor(((performance.now() - state.until) * RATE) / 1000))
          : running && u.transport.playing
            ? u.cursor()
            : idle
      const projectTime = Math.max(0, sample)
      let picture = toPicture(projectTime, clock.rate, clock.origin)
      if (toSamples(picture, clock.rate, clock.origin) > projectTime) picture--
      const frame = toSamples(picture, clock.rate, clock.origin)
      if (label.current) {
        const value = formatCode(picture, clock.rate, clock.drop)
        if (label.current.textContent !== value) label.current.textContent = value
      }
      const elapsed = running && (state || u.transport.playing)
      const ahead = (line?.start ?? 0) - sample
      if (count.current && streamer.current && progress.current) {
        const reading =
          !running || !line
            ? ''
            : !elapsed
              ? 'Preparing'
              : ahead > 0
                ? String(Math.ceil(ahead / RATE))
                : line && sample < line.end
                  ? recording
                    ? 'REC'
                    : 'GO'
                  : 'End'
        if (count.current.textContent !== reading) count.current.textContent = reading
        const show = !!elapsed && ahead > 0 && roll > 0
        streamer.current.hidden = !show
        if (show) streamer.current.style.left = 100 * Math.max(0, 1 - ahead / roll) + '%'
        progress.current.style.transform =
          'scaleX(' +
          (!elapsed || !line ? 0 : Math.min(1, Math.max(0, -ahead / (line.end - line.start)))) +
          ')'
      }
      if (!ctx || !buffer || busy || frame === painted) return
      busy = true
      painted = frame
      void renderer
        .paint(buffer, items, frame)
        .then(() => {
          if (closed) return
          ctx.drawImage(back, 0, 0)
          setError('')
        })
        .catch((e) => {
          if (closed) return
          ctx.clearRect(0, 0, back.width, back.height)
          setError((e as Error).message)
        })
        .finally(() => {
          busy = false
        })
    }
    update()
    return () => {
      closed = true
      cancelAnimationFrame(raf)
      renderer.close()
    }
  }, [u, u.song, u.blobs, u.project.assets])
  return (
    <>
      <div className="adr-screen" data-recording={!!recording}>
        <canvas width={640} height={360} ref={canvas} aria-label="Dialogue picture" />
        <span className="adr-tc" aria-label="Dialogue picture time" ref={label} />
        <div ref={streamer} className="adr-streamer" aria-hidden="true" hidden />
        <span ref={count} className="adr-count" aria-live="off" />
        <div ref={progress} className="adr-progress" aria-hidden="true" />
      </div>
      {error && <p role="alert">{error}</p>}
    </>
  )
}
