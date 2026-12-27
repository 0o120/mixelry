import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from 'react'
import { Activity, Lock, Pause, Play, Plus, Power, Trash2, Unlock } from 'lucide-react'
import { effectSpecs } from '../engine/effects'
import {
  bandName,
  filterBand,
  frequencyX,
  isBand,
  removeInsert,
  response,
  tones,
  xFrequency,
} from '../equalizer'
import { clamp } from '../domain'
import { RATE, type Effect, type Track } from '../model'
import { safeMode } from '../processors'
import { preference, remember } from '../studio'
import { Btn, canvasContext, Dialog, drag, Slider, type Props, useSize } from './common'
import type { PowerFrame } from '../analysis/channel-spectrum'
import './eq.css'

const toY = (db: number) => clamp(0.5 - db / 48, 0, 1)
const num = (v: number) => Number(v.toFixed(1))
function amount(e: Effect) {
  return e.params.gain ?? (e.type === 'notch' ? -18 : -3)
}
function value(e: Effect, key: string) {
  const p = effectSpecs[e.type].params[key]
  return clamp(e.params[key] ?? p.default, p.min, p.max)
}

function Analyzer({ u, t, enabled }: Props & { t: Track; enabled: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null),
    readout = useRef<HTMLSpanElement>(null)
  const [failure, setFailure] = useState('')
  const suspended = u.capture.busy || u.scrub.active || !!u.audition
  useEffect(() => {
    if (!enabled || suspended) return
    const element = canvas.current!,
      label = readout.current!
    let blocked = false,
      active = true,
      last = 0
    let smoothed: Float32Array | undefined
    const worker = new Worker(new URL('../analysis/channel-spectrum-worker.ts', import.meta.url), {
      type: 'module',
    })
    worker.onerror = () => setFailure('Spectrum paused. Reopen the EQ panel to retry.')
    const unsubscribe = u.transport.observeChannel(t.id, (left, right, rate) => {
      if (blocked || !active || document.hidden) return
      blocked = true
      worker.postMessage({ left, right, rate })
    })
    worker.onmessage = (event: MessageEvent<PowerFrame>) => {
      blocked = false
      if (!active) return
      const { db, rate, hz, level } = event.data
      const w = element.clientWidth,
        h = element.clientHeight
      if (w < 2 || h < 2) return
      const g = canvasContext(element, w, h)
      const nyquist = rate / 2,
        maximum = Math.min(20000, nyquist)
      if (!smoothed || smoothed.length !== db.length || performance.now() - last > 500) smoothed = db
      else for (let i = 0; i < db.length; i++) smoothed[i] = Math.max(db[i], smoothed[i] - 3.8)
      last = performance.now()
      const gradient = g.createLinearGradient(0, 0, 0, h)
      gradient.addColorStop(0, '#64baff91')
      gradient.addColorStop(1, '#3999dd0a')
      g.fillStyle = gradient
      g.strokeStyle = '#81c8faa6'
      g.beginPath()
      g.moveTo(0, h)
      for (let i = 1; i < db.length; i++) {
        const f = (i * nyquist) / (db.length - 1)
        if (f > maximum) break
        g.lineTo(w * frequencyX(f, maximum), h * clamp((6 - smoothed[i]) / 102, 0, 1))
      }
      g.lineWidth = 1
      g.stroke()
      g.lineTo(w, h)
      g.closePath()
      g.fill()
      label.textContent = hz > 0 ? Math.round(hz) + ' Hz · ' + num(level) + ' dBFS' : 'No signal'
      label.dataset.hz = String(hz)
    }
    return () => {
      active = false
      unsubscribe()
      worker.terminate()
      element.getContext('2d')?.clearRect(0, 0, element.width, element.height)
      label.textContent = ''
    }
  }, [u, t.id, enabled, suspended])
  return (
    <>
      <canvas ref={canvas} aria-hidden="true" />
      <div className="channel-peak">
        <span>
          {failure ||
            (enabled
              ? suspended
                ? 'Spectrum paused'
                : u.playing
                  ? 'Post-insert · Hann'
                  : 'Press Play for spectrum'
              : 'Base response')}
        </span>
        <span ref={readout} className="channel-signal" />
      </div>
    </>
  )
}

type Scope = Props & { t: Track }
function Curve({
  u,
  t,
  chosen,
  select,
  enabled,
  add,
}: Scope & {
  chosen?: Effect
  select: (id: string) => void
  enabled: boolean
  add: (type: string, hz: number, db: number) => void
}) {
  const { ref, w, h } = useSize<HTMLDivElement>()
  const graph = useRef<HTMLCanvasElement>(null)
  const rate = u.transport.context?.sampleRate ?? RATE
  const maximum = Math.min(rate / 2, 20000)
  useLayoutEffect(() => {
    const g = canvasContext(graph.current!, w, h)
    const xOf = (hz: number) => frequencyX(hz, maximum) * w
    const yOf = (db: number) => toY(db) * h
    g.font = '10px "IBM Plex Mono", monospace'
    for (let i = -18; i <= 18; i += 6) {
      const y = Math.round(yOf(i))
      g.fillStyle = i === 0 ? '#727984' : '#5361705a'
      g.fillRect(0, y, w, 1)
      g.fillStyle = '#b3bdc9'
      g.fillText((i > 0 ? '+' : '') + i, 6, y - 4)
    }
    for (const f of [
      31.5, 50, 63, 100, 125, 200, 250, 500, 750, 1000, 1500, 2000, 3000, 4000, 5000, 8000, 10000, 16000,
    ]) {
      if (f >= maximum) continue
      const major = [50, 100, 200, 500, 1000, 2000, 5000, 10000].includes(f)
      const x = Math.round(xOf(f))
      g.fillStyle = major ? '#52607277' : '#52607225'
      g.fillRect(x, 0, 1, h)
      if (major && (w > 450 || [100, 500, 1000, 5000, 10000].includes(f))) {
        g.fillStyle = '#b3bdc9'
        g.fillText(f >= 1000 ? f / 1000 + 'k' : String(f), x + 3, h - 8)
      }
    }
    function path(effects: Effect[], stroke: string, width: number) {
      const at = response(effects, rate)
      g.lineWidth = width
      g.strokeStyle = stroke
      g.beginPath()
      for (let x = 0; x <= w; x++) {
        const y = yOf(at(20 * (maximum / 20) ** (x / w)))
        if (x === 0) g.moveTo(x, y)
        else g.lineTo(x, y)
      }
      g.stroke()
    }
    if (chosen && t.effects.filter(isBand).length > 1) {
      g.setLineDash([3, 4])
      path([chosen], '#efdfbd', 1.3)
      g.setLineDash([])
    }
    path(t.effects, '#c0f376', 2)
  }, [w, h, t.effects, chosen, rate, maximum])
  const bands = t.effects.filter(isBand)
  function begin(e: PointerEvent<HTMLButtonElement>, band: Effect) {
    select(band.id)
    if (band.locked || e.button !== 0 || u.files.readOnly || u.audition || safeMode(u.song)) return
    const startX = frequencyX(value(band, 'freq'), maximum),
      startY = toY(amount(band))
    const q = value(band, 'q')
    drag(
      e,
      (m) => {
        const dx = (m.clientX - e.clientX) / w,
          dy = (m.clientY - e.clientY) / h
        if (!dx && !dy) return
        u.trackEdit(
          t.id,
          'Shape equalizer',
          (d) => {
            const edit = d.effects.find((v) => v.id === band.id)!
            const p = edit.params
            const fine = m.ctrlKey || m.metaKey ? 0.1 : 1
            if (m.shiftKey) p.q = clamp(Math.round(q * 2 ** (-dy * 6 * fine) * 1000) / 1000, 0.1, 20)
            else {
              p.freq = xFrequency(startX + dx * fine, maximum)
              if (effectSpecs[edit.type].params.gain)
                p.gain = num(clamp((0.5 - startY - dy * fine) * 48, -24, 24))
            }
          },
          true,
        )
      },
      u.commitPreview,
      u.cancel,
    )
  }
  return (
    <div
      className="eq-plot"
      ref={ref}
      onDoubleClick={(e) => {
        if ((e.target as HTMLElement).closest('button') || u.files.readOnly || u.audition) return
        const r = e.currentTarget.getBoundingClientRect()
        add('eq', xFrequency((e.clientX - r.left) / w, maximum), (0.5 - (e.clientY - r.top) / h) * 48)
      }}
    >
      <Analyzer u={u} t={t} enabled={enabled} />
      <canvas
        role="img"
        aria-label={
          'EQ base response for ' +
          t.name +
          ' · ' +
          bands.filter((e) => e.enabled).length +
          ' active bands, gain range −24 to 24 dB'
        }
        ref={graph}
      />
      {bands.map((e, i) => (
        <button
          key={e.id}
          type="button"
          aria-pressed={chosen === e}
          style={{
            left: clamp(frequencyX(value(e, 'freq'), maximum) * w, 13, Math.max(13, w - 13)),
            top: clamp(toY(amount(e)) * h, 13, Math.max(13, h - 13)),
          }}
          className={'band-dot' + (e.enabled ? '' : ' off')}
          title={bandName[e.type] + ' · ' + value(e, 'freq') + ' Hz · Shift-drag for Q'}
          aria-label={'Edit EQ band ' + (i + 1) + ' · ' + bandName[e.type] + ' · ' + value(e, 'freq') + ' Hz'}
          onClick={() => select(e.id)}
          onPointerDown={(ev) => begin(ev, e)}
        >
          {i + 1}
        </button>
      ))}
    </div>
  )
}

export function Equalizer({ u }: Props) {
  const t = u.track ?? u.song.master
  const [selected, setSelected] = useState(u.eqBand)
  const [spectrum, setSpectrum] = useState(() => preference('liveSpectrum', true))
  const bands = t.effects.filter(isBand)
  const chosen = bands.find((e) => e.id === selected) ?? bands.at(-1)
  const readonly = u.files.readOnly || !!u.audition || u.capture.busy || safeMode(u.song)
  function adjust(label: string, fn: (e: Effect) => void, preview = false) {
    if (!chosen || readonly) return
    u.trackEdit(
      t.id,
      label,
      (d) => {
        const e = d.effects.find((x) => x.id === chosen.id)
        if (e) fn(e)
      },
      preview,
    )
  }
  function add(type: string, hz?: number, db?: number) {
    if (readonly) return
    const e = filterBand(type, hz, db)
    u.trackEdit(t.id, 'Add ' + bandName[type], (d) => {
      d.effects.push(e)
    })
    setSelected(e.id)
  }
  const spec = chosen && effectSpecs[chosen.type]
  return (
    <Dialog u={u} title={'Channel EQ · ' + t.name} wide>
      <div className="eq-editor stack">
        <div className="flex wrap">
          <Btn title="Play EQ preview" active={u.playing} disabled={u.capture.busy} onClick={u.play}>
            {u.playing ? <Pause /> : <Play />}
          </Btn>
          {!!globalThis.AudioContext && (
            <Btn
              title="Channel spectrum"
              active={spectrum}
              onClick={() => {
                remember('liveSpectrum', !spectrum)
                setSpectrum(!spectrum)
              }}
            >
              <Activity />
              Spectrum
            </Btn>
          )}
          <span className="spacer" />
          <Btn title="Undo EQ edit" disabled={!u.canUndo || readonly} onClick={u.undo}>
            Undo
          </Btn>
          <Btn title="Redo EQ edit" disabled={!u.canRedo || readonly} onClick={u.redo}>
            Redo
          </Btn>
        </div>
        <Curve
          u={u}
          t={t}
          chosen={chosen}
          select={setSelected}
          add={add}
          enabled={spectrum && !!globalThis.AudioContext}
        />
        <div className="flex wrap band-tools">
          <Plus />
          {tones
            .filter((type) => Object.hasOwn(effectSpecs, type))
            .map((type) => (
              <Btn
                key={type}
                title={'Add ' + bandName[type] + ' band'}
                disabled={readonly}
                onClick={() => add(type)}
              >
                {bandName[type]}
              </Btn>
            ))}
          {bands.length === 0 && (
            <Btn
              title="Add four flat bands"
              disabled={readonly}
              onClick={() => {
                const settings = [90, 380, 1900, 8800].map((f) => filterBand('eq', f))
                u.trackEdit(t.id, 'Add four-band EQ', (d) => {
                  d.effects.push(...settings)
                })
                setSelected(settings[0].id)
              }}
            >
              Four bands
            </Btn>
          )}
        </div>
        {chosen && spec && (
          <>
            <div className="flex wrap">
              <Btn
                title="Enable EQ band"
                disabled={readonly || chosen.locked}
                active={chosen.enabled}
                onClick={() =>
                  adjust('Switch EQ band', (e) => {
                    e.enabled = !e.enabled
                  })
                }
              >
                <Power />
              </Btn>
              <select
                aria-label="Active EQ band"
                value={chosen.id}
                onChange={(e) => setSelected(e.target.value)}
              >
                {bands.map((band, i) => (
                  <option value={band.id} key={band.id}>
                    {i + 1} · {bandName[band.type]} · {value(band, 'freq')} Hz{band.enabled ? '' : ' · off'}
                  </option>
                ))}
              </select>
              <Btn
                title="Lock EQ band"
                active={!!chosen.locked}
                disabled={readonly}
                onClick={() =>
                  adjust('Lock EQ band', (e) => {
                    e.locked = !e.locked
                  })
                }
              >
                {chosen.locked ? <Lock /> : <Unlock />}
              </Btn>
              <Btn
                title="Remove EQ band"
                disabled={readonly || chosen.locked}
                onClick={() => u.trackEdit(t.id, 'Remove EQ band', (d) => removeInsert(d, chosen.id))}
              >
                <Trash2 />
              </Btn>
            </div>
            <fieldset className="eq-sliders" disabled={readonly || chosen.locked}>
              {Object.entries(spec.params).map(([key, p]) => (
                <Slider
                  key={key}
                  u={u}
                  label={'Band ' + p.name}
                  value={value(chosen, key)}
                  min={p.min}
                  max={p.max}
                  unit={p.unit}
                  log={p.log}
                  step={p.step}
                  reset={key === 'gain' ? 0 : p.default}
                  change={(v, preview) =>
                    adjust(
                      'Change ' + p.name,
                      (e) => {
                        e.params[key] = v
                      },
                      preview,
                    )
                  }
                />
              ))}
              <Slider
                u={u}
                label="Band wet"
                unit="%"
                min={0}
                max={100}
                step={1}
                reset={100}
                value={(chosen.wet ?? 1) * 100}
                change={(v, preview) =>
                  adjust(
                    'Change EQ mix',
                    (e) => {
                      e.wet = v / 100
                    },
                    preview,
                  )
                }
              />
            </fieldset>
          </>
        )}
        <small>
          Double-click to add a bell. Drag a point for frequency and gain, Shift-drag for Q, Ctrl for fine
          changes.
        </small>
        <small>
          Green shows the combined base EQ response. Other processors count as unity in the plot. The blue
          spectrum measures the actual post-insert signal before the fader.
        </small>
      </div>
    </Dialog>
  )
}
