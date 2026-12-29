import type { CSSProperties } from 'react'
import { ArrowUpRight, RotateCcw } from 'lucide-react'
import { Btn, Num } from '../ui/common'
import type { Controls as Values } from '../webclap/device'
import { display, limits, type LabelControl, type LabInfo } from './packets'

type Props = {
  info: LabInfo
  values: Values
  ramp: Values
  set: (start: Values, end: Values) => void
}
export function defaults(info: LabInfo) {
  return Object.fromEntries(info.params.map((p) => [p.id, p.initial]))
}
function Level({
  p,
  value,
  onSet,
  end = false,
}: {
  p: LabelControl
  value: number
  onSet: (value: number) => void
  end?: boolean
}) {
  const label = p.name + (end ? ' end' : '')
  const spec = limits[p.id]
  const name = p.id === 3165055 && value < -36 ? '−∞ dB' : spec.unit
  return (
    <div className="lab-level">
      <input
        type="range"
        min={p.min}
        max={p.max}
        step={spec.step}
        value={value}
        style={{ '--value': (100 * (value - p.min)) / (p.max - p.min) + '%' } as CSSProperties}
        onChange={(e) => onSet(+e.target.value)}
        aria-label={label}
        aria-valuetext={display(p, value)}
        onDoubleClick={() => onSet(p.initial)}
      />
      <Num
        label={label + ' value'}
        min={p.min}
        max={p.max}
        value={value}
        step={spec.step}
        digits={2}
        onSet={onSet}
      />
      <small>{name}</small>
    </div>
  )
}
export function Controls({ info, values, ramp, set }: Props) {
  const active = info.params.filter((p) => !p.stepped)
  const switches = info.params.filter((p) => p.stepped && p.max === 1)
  const selects = info.params.filter((p) => p.stepped && p.max > 1)
  function assign(key: number, value: number, end = false) {
    if (end) set(values, { ...ramp, [key]: value })
    else set({ ...values, [key]: value }, ramp)
  }
  return (
    <section className="lab-controls" aria-label="Open Utility controls">
      <div className="lab-between">
        <h3>
          Open Utility <span>0.5.0</span>
        </h3>
        <Btn title="Reset controls" onClick={() => set(defaults(info), {})}>
          <RotateCcw size={14} />
          Reset
        </Btn>
      </div>
      <div className="lab-levels">
        {active.map((p) => {
          const k = p.id,
            has = Object.hasOwn(ramp, k)
          return (
            <div key={k} className="lab-knob">
              <div className="lab-between">
                <label>{p.name}</label>
                <Btn
                  title={'Ramp ' + p.name}
                  active={has}
                  onClick={() => {
                    const next = { ...ramp }
                    if (has) delete next[k]
                    else next[k] = values[k]
                    set(values, next)
                  }}
                >
                  <ArrowUpRight size={14} />
                  Ramp
                </Btn>
              </div>
              <Level p={p} value={values[k]} onSet={(v) => assign(k, v)} />
              {has && (
                <>
                  <small>End value</small>
                  <Level p={p} value={ramp[k]} onSet={(v) => assign(k, v, true)} end />
                </>
              )}
            </div>
          )
        })}
      </div>
      <div className="lab-selects">
        {selects.map((p) => (
          <label key={p.id}>
            {p.name}
            <select aria-label={p.name} value={values[p.id]} onChange={(e) => assign(p.id, +e.target.value)}>
              {p.choices!.map((opt, i) => (
                <option key={i} value={i}>
                  {opt}
                </option>
              ))}
            </select>
          </label>
        ))}
      </div>
      <div className="lab-switches">
        {switches.map((p) => (
          <Btn
            key={p.id}
            title={p.name}
            active={!!values[p.id]}
            onClick={() => assign(p.id, 1 - values[p.id])}
          >
            {p.name}
          </Btn>
        ))}
      </div>
      <small>
        Wheel over a slider to adjust it. Double-click to return to its default. A ramp runs over this clip in
        256-frame steps.
      </small>
    </section>
  )
}
