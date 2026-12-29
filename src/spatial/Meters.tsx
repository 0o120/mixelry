import { Headphones } from 'lucide-react'
import type { Level } from './mix'
import { layouts, speakers, type Layout, type Speaker } from './model'
import type { SpatialReport } from './render'

const locations: Record<Speaker, [number, number]> = {
  FL: [18, 12],
  FC: [50, 12],
  FR: [82, 12],
  SL: [10, 50],
  SR: [90, 50],
  BL: [18, 88],
  BR: [82, 88],
  LFE: [50, 88],
  TFL: [34, 34],
  TFR: [66, 34],
  TBL: [34, 66],
  TBR: [66, 66],
}
function db(amp: number) {
  return amp > 0 ? (20 * Math.log10(amp)).toFixed(1) : '−∞'
}
function percentage(amp: number) {
  return (amp > 0 ? Math.max(0, Math.min(100, 100 + (20 * Math.log10(amp) * 100) / 60)) : 0) + '%'
}
export function MeterLine({ label, meter }: { label: string; meter?: Level }) {
  return (
    <div className={'sp-reading' + (meter && meter.truePeak > 1 ? ' sp-over' : '')}>
      <b>{label}</b>
      <span className="sp-channel">
        {meter && (
          <>
            <span style={{ width: percentage(meter.truePeak) }} />
            <i style={{ width: percentage(meter.rms) }} />
          </>
        )}
      </span>
      <span>{meter ? db(meter.peak) : '—'}</span>
      <span>{meter ? db(meter.truePeak) : '—'}</span>
      <span>{meter ? db(meter.rms) : '—'}</span>
    </div>
  )
}
type MeterProps = { layout: Layout; speaker: Speaker; select: (key: Speaker) => void; result?: SpatialReport }
export function Meters({ layout, speaker, select, result }: MeterProps) {
  const order = layouts[layout]
  return (
    <div className="sp-meters">
      <div className="sp-room" role="group" aria-label="Select destination speaker">
        <div className="sp-ring" />
        <Headphones aria-hidden="true" />
        {order.map((key, i) => {
          const [x, y] = locations[key]
          const label = speakers[key][1]
          return (
            <button
              type="button"
              key={key}
              className={key[0] === 'T' ? 'sp-height' : ''}
              aria-label={key + ' · ' + label}
              title={i + 1 + ' · ' + label}
              aria-pressed={speaker === key}
              style={{ left: x + '%', top: y + '%' }}
              onClick={() => select(key)}
            >
              {key}
            </button>
          )
        })}
      </div>
      <div className="sp-meter-list">
        <div className="sp-reading sp-scale">
          <b>Order</b>
          <span>dBFS</span>
          <span>Peak</span>
          <span title="Estimated true peak with 4× interpolation">dBTP</span>
          <span>RMS</span>
        </div>
        {order.map((key, i) => {
          const m = result?.levels[i]
          const title =
            speakers[key][1] +
            (result && m?.peak
              ? ' · Peak at ' +
                ((m.peakAt + result.start) / result.rate).toFixed(4) +
                ' s · ' +
                m.over +
                ' over full scale'
              : '')
          return (
            <button
              type="button"
              key={key}
              className="sp-meter"
              title={title}
              aria-pressed={key === speaker}
              onClick={() => select(key)}
            >
              <MeterLine label={i + 1 + ' ' + key} meter={m} />
            </button>
          )
        })}
        <hr />
        <MeterLine label="Fold L" meter={result?.fold[0]} />
        <MeterLine label="Fold R" meter={result?.fold[1]} />
      </div>
    </div>
  )
}
