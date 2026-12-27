import { useState } from 'react'
import { clamp, clock } from '../../domain'
import type { Probe, Alignment } from './types'

export function TimingPlot({ checks }: { checks: Probe[] }) {
  const accepted = checks.filter((p) => p.accepted)
  const range = Math.max(0.05, ...accepted.map((p) => Math.abs(p.residual)))
  const first = checks[0].at,
    last = checks.at(-1)!.at
  const makeX = (at: number) => 12 + (576 * (at - first)) / Math.max(1, last - first)
  return (
    <svg
      className="timing-chart"
      viewBox="0 0 600 84"
      preserveAspectRatio="none"
      role="img"
      aria-label={
        'Measured timing error in frames, range ±' +
        range.toFixed(3) +
        '. ' +
        accepted.map((p) => p.residual.toFixed(3)).join(', ')
      }
    >
      {[10, 42, 74].map((y) => (
        <line key={y} x1="0" y1={y} x2="600" y2={y} stroke={y === 42 ? '#646f80' : '#272e38'} />
      ))}
      {checks.map((p, i) => {
        const x = makeX(p.at),
          y = 42 - 32 * clamp(p.residual / range, -1, 1)
        return p.accepted ? (
          <g key={i}>
            <line x1={x} x2={x} y1={42} y2={y} stroke="#85c9bf" strokeWidth={2} />
            <circle cx={x} cy={y} r={3.2} fill="#c0f376">
              <title>
                {clock(p.at)} · r {p.score.toFixed(3)} · lag {p.lag.toFixed(3)} · error{' '}
                {p.residual.toFixed(3)} frames
              </title>
            </circle>
          </g>
        ) : (
          <path key={i} d={'M' + (x - 3) + ' 38 l6 8 m0 -8 l-6 8'} stroke="#ffae79">
            <title>
              {clock(p.at)} · {p.reason}
            </title>
          </path>
        )
      })}
    </svg>
  )
}

export function Overlay({
  sample,
  gain,
  span,
}: {
  sample: NonNullable<Alignment['samples']>[number]
  gain: number
  span: number
}) {
  const [index, setIndex] = useState<number>()
  const { left, right } = sample
  const size = Math.min(left.length, span)
  const start = Math.floor((left.length - size) / 2)
  let peak = 1e-6
  for (let i = start; i < start + size; i++)
    peak = Math.max(peak, Math.abs(left[i]), Math.abs(right[i] * gain), Math.abs(left[i] - gain * right[i]))
  const a: string[] = [],
    b: string[] = [],
    delta: string[] = []
  for (let i = 0; i < size; i++) {
    const x = ((i * 600) / (size - 1)).toFixed(1) + ','
    const one = (left[start + i] * 35) / peak,
      two = (right[start + i] * gain * 35) / peak
    a.push(x + (42 - one).toFixed(2))
    b.push(x + (42 - two).toFixed(2))
    delta.push(x + (42 - one + two).toFixed(2))
  }
  const focused = index !== undefined && index >= 0 && index < size
  const x = focused ? (index * 600) / (size - 1) : 0
  return (
    <div className="align-overlay">
      <svg
        viewBox="0 0 600 84"
        preserveAspectRatio="none"
        role="img"
        className="timing-chart"
        tabIndex={0}
        aria-label={
          'Aligned reference, target and difference. ' +
          size +
          ' samples around ' +
          clock(sample.at) +
          '. Arrow keys inspect samples.'
        }
        onPointerLeave={() => setIndex(undefined)}
        onPointerMove={(event) => {
          const rect = event.currentTarget.getBoundingClientRect()
          setIndex(clamp(Math.round(((event.clientX - rect.left) * (size - 1)) / rect.width), 0, size - 1))
        }}
        onKeyDown={(event) => {
          if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return
          event.preventDefault()
          event.stopPropagation()
          setIndex(
            clamp((index ?? Math.floor(size / 2)) + (event.key === 'ArrowRight' ? 1 : -1), 0, size - 1),
          )
        }}
      >
        <line x1={0} x2={600} y1={42} y2={42} stroke="#505967" />
        <polyline stroke="#92baff" points={a.join(' ')} fill="none" />
        <polyline stroke="#ffbd76" points={b.join(' ')} fill="none" strokeDasharray="4 2" />
        <polyline stroke="#c0f376" points={delta.join(' ')} fill="none" />
        {focused && <line x1={x} x2={x} y1={0} y2={84} stroke="#fff" />}
      </svg>
      <small className="align-trace">
        <span>A{focused ? ' ' + left[start + index].toFixed(4) : ' reference'}</span>
        <span>B{focused ? ' ' + (right[start + index] * gain).toFixed(4) : ' target'}</span>
        <span>
          A−B{focused ? ' ' + (left[start + index] - right[start + index] * gain).toFixed(4) : ' difference'}
        </span>
      </small>
    </div>
  )
}
