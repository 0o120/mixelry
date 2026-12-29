import { useEffect, useRef } from 'react'
import { pitchLabel, toneNames } from './settings'
import type { Props } from '../ui/common'

const width = 152
const line = (value: number) => 38 - Math.max(-34, Math.min(34, value * 0.32))
/** Draw reported pitch, never transport the voice or allocate a second
 * audio analyzer on the main thread. The quiet state has no active RAF. */
export function PitchTrace({
  u,
  input,
  playing,
  id,
  mask,
}: { input: boolean; playing: boolean; id: string; mask: number } & Props) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const hz = useRef<HTMLSpanElement>(null),
    inputNote = useRef<HTMLElement>(null)
  const amount = useRef<HTMLSpanElement>(null),
    target = useRef<HTMLElement>(null)
  const status = useRef<HTMLSpanElement>(null)
  const active = input || playing
  useEffect(() => {
    const c = canvas.current!,
      g = c.getContext('2d')
    if (!g) return
    const trail = new Float32Array(width).fill(NaN)
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const voiceKey = input ? 'vocalInput' : 'vocal:' + id,
      confidenceKey = input ? 'vocalConfidence' : 'voicing:' + id
    let last = -1,
      cursor = 0,
      animation = 0
    const write = (el: HTMLElement | null, text: string) => {
      if (el && el.textContent !== text) el.textContent = text
    }
    function draw(now: number) {
      if (active) animation = requestAnimationFrame(draw)
      if (last >= 0 && now - last < (reduced ? 200 : 40)) return
      last = now
      const levels = u.levels.current
      const [f = 0, cents = 0] = (active && levels[voiceKey]) || []
      const [confidence = 0, allowed = 0] = (active && levels[confidenceKey]) || []
      const voiced = f > 0 && confidence > 0.28
      write(inputNote.current, voiced ? pitchLabel(f) : '—')
      write(hz.current, voiced ? f.toFixed(1) + ' Hz' : 'Input')
      write(target.current, voiced ? pitchLabel(f * 2 ** (cents / 1200)) : '—')
      write(amount.current, voiced ? (cents >= 0.5 ? '+' : '') + Math.round(cents) + ' ct' : 'Tuned')
      write(
        status.current,
        active
          ? (voiced ? 'Voiced ' + Math.round(confidence * 100) + '%' : input ? 'Listening' : 'Preview') +
              (allowed && allowed !== mask
                ? ' · ' + toneNames.filter((_, k) => allowed & (1 << k)).join(' ')
                : '')
          : 'Pitch correction',
      )
      trail[cursor] = voiced ? cents : NaN
      cursor = (cursor + 1) % width
      const ctx = c.getContext('2d')!
      ctx.clearRect(0, 0, c.width, c.height)
      ctx.save()
      ctx.scale(c.width / 312, c.height / 76)
      ctx.lineWidth = 1
      for (const y of [6, 22, 38, 54, 70]) {
        ctx.strokeStyle = y === 38 ? '#505866' : '#2b313a'
        ctx.beginPath()
        ctx.moveTo(0, y)
        ctx.lineTo(312, y)
        ctx.stroke()
      }
      if (!reduced) {
        ctx.lineWidth = 2
        ctx.beginPath()
        ctx.strokeStyle = '#c0f376'
        let linked = false
        for (let i = 0; i < width; i++) {
          const v = trail[(cursor + i) % width]
          if (!Number.isFinite(v)) {
            linked = false
            continue
          }
          if (linked) ctx.lineTo(4 + i * 2, line(v))
          else ctx.moveTo(4 + i * 2, line(v))
          linked = true
        }
        ctx.stroke()
      }
      if (voiced) {
        ctx.fillStyle = '#c0f376'
        ctx.beginPath()
        ctx.arc(306, line(cents), 3, 0, Math.PI * 2)
        ctx.fill()
      }
      ctx.restore()
    }
    draw(0)
    return () => cancelAnimationFrame(animation)
  }, [u, input, active, id, mask])
  return (
    <div className="vt-trace" role="group" aria-label="Pitch correction meter">
      <div>
        <span ref={hz}>Input</span>
        <strong ref={inputNote} data-testid="vocal-hz">
          —
        </strong>
      </div>
      <div className="vt-history">
        <div>
          <span ref={status}>Pitch correction</span>
          <span>±100 ct</span>
        </div>
        <canvas ref={canvas} height={152} width={624} aria-hidden="true" />
      </div>
      <div>
        <span ref={amount}>Tuned</span>
        <strong ref={target} data-testid="vocal-target">
          —
        </strong>
      </div>
    </div>
  )
}
