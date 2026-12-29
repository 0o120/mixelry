import { removeSend } from '../connections'
import { runtimeState } from '../processor-state'
import { VOCAL } from '../vocal/settings'
import { safeMode } from '../processors'
import { isBand, removeInsert } from '../equalizer'
import { CompareRack } from './Compare'
import { useEffect, useRef, useState } from 'react'
import {
  ArrowDown,
  ArrowUp,
  ChevronsDownUp,
  ChevronsUpDown,
  Lock,
  Power,
  RotateCcw,
  Trash2,
  Unlock,
  Waypoints,
} from 'lucide-react'
import { clamp, findTrack, fx } from '../domain'
import { effectSpecs, filterCoefficients } from '../engine/effects'
import { RATE, type Effect, type Track } from '../model'
import { RackPresets } from './RackPresets'
import { stage, moveStage, toggleParallel } from '../rack-preset'
import { Btn, Field, canvasContext, drag, Slider, type Props, useSize } from './common'

type TrackProps = Props & { t: Track }
const sidechain = [
  'compressor',
  'gate',
  'expander',
  'deesser',
  'dynamicEq',
  'transient',
  'limiter',
  'vocoder',
]
export function effectName(type: string) {
  return Object.hasOwn(effectSpecs, type) ? effectSpecs[type].name : 'Unavailable · ' + type
}

function Response({ u, t, i }: TrackProps & { i: number }) {
  const { ref, w, h } = useSize<HTMLCanvasElement>()
  const e = t.effects[i]
  const rate = u.transport.context?.sampleRate ?? RATE
  const spec = effectSpecs[e.type]
  const freq = e.params.freq ?? spec.params.freq.default,
    q = e.params.q ?? spec.params.q.default,
    db = e.params.gain ?? spec.params.gain?.default,
    wet = e.wet ?? 1
  useEffect(() => {
    const g = canvasContext(ref.current!, w, h)
    const mid = h / 2
    const xOf = (hz: number) => (Math.log10(hz / 20) * w) / 3
    const yOf = (gain: number) => mid - (gain * mid) / 24
    const { a1, a2, b0, b1, b2 } = filterCoefficients(e.type, rate, freq, q, db)
    g.fillStyle = '#121418'
    g.fillRect(0, 0, w, h)
    g.font = '9px "IBM Plex Mono", monospace'
    for (const f of [100, 1000, 10000]) {
      const x = xOf(f)
      g.fillStyle = '#31363f'
      g.fillRect(x, 0, 1, h)
      g.fillStyle = '#a3aebb'
      g.fillText(f >= 1000 ? f / 1000 + 'k' : String(f), x + 3, h - 4)
    }
    g.fillStyle = '#5a606b'
    g.fillRect(0, mid, w, 1)
    g.beginPath()
    for (let x = 0; x <= w; x++) {
      const omega = (2 * Math.PI * 20 * 1000 ** (x / w)) / rate
      const co = Math.cos(omega),
        si = -Math.sin(omega),
        co2 = Math.cos(2 * omega),
        si2 = -Math.sin(2 * omega)
      const re = 1 + a1 * co + a2 * co2,
        im = a1 * si + a2 * si2
      const fr = (b0 + b1 * co + b2 * co2) * wet + (1 - wet) * re,
        fi = (b1 * si + b2 * si2) * wet + (1 - wet) * im
      const value = 10 * Math.log10((fr * fr + fi * fi) / (re * re + im * im))
      const y = clamp(yOf(value), 0, h)
      if (x === 0) g.moveTo(x, y)
      else g.lineTo(x, y)
    }
    g.lineWidth = 1.5
    g.strokeStyle = e.enabled ? t.color : '#858a92'
    g.stroke()
    g.beginPath()
    g.arc(xOf(freq), yOf(db ?? (e.type === 'notch' ? -18 : -3)), 4, 0, 2 * Math.PI)
    g.fillStyle = t.color
    g.fill()
  }, [t.color, freq, q, db, e.type, e.enabled, wet, h, w, ref, rate])
  return (
    <canvas
      className="eq-curve"
      ref={ref}
      role="img"
      aria-label={
        'Filter response · ' +
        freq +
        ' hertz, Q ' +
        q +
        (typeof db === 'number' ? ', ' + db + ' decibels' : '')
      }
      onPointerDown={(e) => {
        if (t.effects[i].locked || e.button !== 0) return
        const rect = e.currentTarget.getBoundingClientRect()
        function adjust(x: number, y: number) {
          u.trackEdit(
            t.id,
            'Shape filter',
            (d) => {
              const p = d.effects[i].params
              p.freq = Math.round(20 * 1000 ** clamp((x - rect.left) / w, 0, 1))
              if (typeof db === 'number')
                p.gain = Math.round(clamp((0.5 - (y - rect.top) / h) * 48, -24, 24) * 10) / 10
            },
            true,
          )
        }
        adjust(e.clientX, e.clientY)
        drag(e, (m) => adjust(m.clientX, m.clientY), u.commitPreview, u.cancel)
      }}
    />
  )
}
function Reduction({ u, fx }: { fx: Effect } & Props) {
  const el = useRef<HTMLOutputElement>(null)
  useEffect(() => {
    let last = ''
    const timer = window.setInterval(() => {
      if (!el.current) return
      const v = u.levels.current['gr:' + fx.id]?.[0] ?? 0
      const text = 'Reduction  ' + v.toFixed(1) + ' dB'
      if (last !== text) {
        el.current.textContent = text
        last = text
        el.current.style.setProperty('--reduction', clamp(v / 24, 0, 1) * 100 + '%')
      }
    }, 80)
    return () => clearInterval(timer)
  }, [u, fx.id])
  return <output className="reduction" ref={el} />
}

function Insert({
  u,
  t,
  index: i,
  open,
  setOpen,
}: TrackProps & { index: number; open: boolean; setOpen: (n: boolean) => void }) {
  const e = t.effects[i],
    type = e.type
  const loaded = runtimeState(e)
  const spec = loaded === e && Object.hasOwn(effectSpecs, type) ? effectSpecs[type] : undefined
  const locked = !!e.locked || safeMode(u.song)
  const slot = stage(t.effects, i)
  const up = !locked && !slot.locked && slot.start > 0 && !stage(t.effects, slot.start - 1).locked
  const down = !locked && !slot.locked && slot.end < t.effects.length && !stage(t.effects, slot.end).locked
  const header = useRef<HTMLButtonElement>(null)
  const adjust = (fn: (e: Effect) => void, preview = false) =>
    u.trackEdit(t.id, 'Adjust ' + effectName(type), (d) => fn(d.effects[i]), preview)
  function reorder(step: -1 | 1) {
    if (step < 0 ? !up : !down) return
    u.trackEdit(t.id, 'Move insert stage', (d) => moveStage(d, i, step))
    requestAnimationFrame(() => {
      header.current?.focus({ preventScroll: true })
      header.current?.scrollIntoView({ block: 'nearest' })
    })
  }
  const parallel = !!e.parallel && e.parallel === t.effects[i - 1]?.parallel
  return (
    <section className={'insert' + (!e.enabled ? ' bypassed' : '')}>
      <div className="between insert-name">
        <Btn
          title={'Enable ' + effectName(type)}
          disabled={!spec || locked}
          active={!!spec && e.enabled}
          onClick={() =>
            adjust((e) => {
              e.enabled = !e.enabled
            })
          }
        >
          <Power />
        </Btn>
        <button
          className="effect-label"
          aria-expanded={open}
          ref={header}
          aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
          aria-description={
            'Insert ' +
            (i + 1) +
            ' of ' +
            t.effects.length +
            (slot.end - slot.start > 1 ? ' · Parallel stage' : '') +
            '. Alt and arrow keys move this stage.'
          }
          title="Expand or collapse · Alt + Up or Down moves a stage with its parallel inserts"
          onKeyDown={(event) => {
            if (!event.altKey || !['ArrowUp', 'ArrowDown'].includes(event.key)) return
            event.preventDefault()
            event.stopPropagation()
            reorder(event.key === 'ArrowUp' ? -1 : 1)
          }}
          onClick={() => setOpen(!open)}
        >
          <span className="slot-number" aria-hidden="true">
            {parallel ? '↳' : String(i + 1).padStart(2, '0')}
          </span>
          <span>{effectName(type)}</span>
        </button>
        <Btn
          title="Lock insert controls"
          disabled={safeMode(u.song)}
          active={!!e.locked}
          onClick={() =>
            adjust((item) => {
              item.locked = !locked
            })
          }
        >
          {locked ? <Lock /> : <Unlock />}
        </Btn>
      </div>
      {open && (
        <fieldset disabled={locked}>
          {spec && isBand(e) && (
            <>
              <Response u={u} t={t} i={i} />
              <Btn
                title="Edit EQ in graph"
                onClick={() => {
                  u.eqBand = e.id
                  u.open('eq')
                }}
              >
                Edit in channel EQ
              </Btn>
            </>
          )}
          {type === 'convolution' && (
            <Field label="Impulse response">
              <select
                value={e.assetId ?? ''}
                onChange={(ev) => {
                  const key = ev.target.value
                  u.useSample(key, () =>
                    adjust((f) => {
                      if (key) f.assetId = key
                      else delete f.assetId
                    }),
                  )
                }}
              >
                <option value="">Built-in cabinet · 35 ms</option>
                {Object.values(u.project.assets)
                  .filter((a) => a.channels > 0 && a.channels <= 2 && u.canSample(a.id))
                  .map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
              </select>
              <small>First {e.params.maxSeconds ?? 1} s, original level. Lower gain before listening.</small>
            </Field>
          )}
          {!spec && (
            <>
              <small>
                {loaded && loaded !== e
                  ? 'Older parameters in use. Upgrade to edit this effect.'
                  : 'State retained. This processor is bypassed.'}
              </small>
              <Btn title="Resolve processor" onClick={() => u.open('plugin')}>
                Resolve processor
              </Btn>
            </>
          )}
          {spec && sidechain.includes(type) && (
            <>
              <label className="field">
                <span>Sidechain</span>
                <select
                  aria-label={'Sidechain ' + (i + 1)}
                  value={e.sidechain ?? ''}
                  onChange={(event) =>
                    adjust((effect) => {
                      if (event.target.value) effect.sidechain = event.target.value
                      else delete effect.sidechain
                    })
                  }
                >
                  <option value="">Internal</option>
                  {u.song.tracks
                    .filter((o) => o.id !== t.id)
                    .map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.name}
                      </option>
                    ))}
                </select>
              </label>
              <Reduction u={u} fx={e} />
            </>
          )}
          {type === VOCAL && spec && (
            <Btn title="Edit in Vocal studio" onClick={() => u.openVocal(t.id, e.id)}>
              Vocal studio
            </Btn>
          )}
          {Object.entries(spec?.params ?? {})
            .filter(([, p]) => type !== VOCAL || !p.static)
            .map(([key, p]) => (
              <Slider
                u={u}
                key={key}
                label={p.name}
                write={p.static ? undefined : { trackId: t.id, param: 'fx:' + e.id + ':' + key }}
                min={p.min}
                max={p.max}
                step={p.step}
                unit={p.unit}
                reset={p.default}
                log={p.log}
                value={e.params[key] ?? p.default}
                change={(n, preview) =>
                  adjust((f) => {
                    f.params[key] = n
                  }, preview)
                }
              />
            ))}
          {spec && (
            <Slider
              u={u}
              label="Wet mix"
              write={{ trackId: t.id, param: 'fx:' + e.id + ':wet', scale: 100 }}
              min={0}
              max={100}
              step={1}
              unit="%"
              value={(e.wet ?? spec.wet) * 100}
              reset={spec.wet * 100}
              change={(n, p) =>
                adjust((f) => {
                  f.wet = n / 100
                }, p)
              }
            />
          )}
          {i > 0 && (
            <label>
              <input
                type="checkbox"
                checked={parallel}
                disabled={slot.locked || stage(t.effects, i - 1).locked}
                onChange={() => u.trackEdit(t.id, 'Change parallel rack', (d) => toggleParallel(d, i))}
              />{' '}
              Parallel with previous
            </label>
          )}
          <div className="insert-tools">
            <Btn title="Move insert up" disabled={!up} onClick={() => reorder(-1)}>
              <ArrowUp />
            </Btn>
            <Btn title="Move insert down" disabled={!down} onClick={() => reorder(1)}>
              <ArrowDown />
            </Btn>
            {spec && (
              <Btn
                title="Reset insert"
                onClick={() =>
                  adjust((v) => {
                    const base = fx(v.type)
                    v.params = base.params
                    v.wet = base.wet
                  })
                }
              >
                <RotateCcw />
              </Btn>
            )}
            {spec && (
              <Btn
                title="Automate insert"
                onClick={() => {
                  u.dock = 'automation'
                  u.automationParam =
                    'fx:' +
                    e.id +
                    ':' +
                    (Object.keys(spec.params).find((k) => !spec.params[k].static) ?? 'wet')
                  u.notify()
                }}
              >
                <Waypoints />
              </Btn>
            )}
            <Btn
              title="Remove insert"
              onClick={() =>
                u.trackEdit(t.id, 'Remove insert', (d) => {
                  removeInsert(d, e.id)
                })
              }
            >
              <Trash2 />
            </Btn>
          </div>
        </fieldset>
      )}
    </section>
  )
}

export function Rack({ u, t }: TrackProps) {
  const [expanded, setExpanded] = useState(new Map<string, boolean>())
  const container = useRef<HTMLDivElement>(null)
  function fold(all: boolean) {
    setExpanded(new Map(t.effects.map((e) => [e.id, all])))
  }
  function jump(target: string) {
    setExpanded((current) => new Map(current).set(target, true))
    requestAnimationFrame(() => {
      const key = t.effects.findIndex((e) => e.id === target)
      const el = container.current?.querySelectorAll<HTMLButtonElement>('.effect-label')[key]
      el?.focus({ preventScroll: true })
      el?.scrollIntoView({ block: 'nearest' })
    })
  }
  return (
    <div className="stack" ref={container}>
      <div className="between">
        <h3>Inserts</h3>
        <Btn
          title="Channel EQ"
          onClick={() => {
            u.eqBand = ''
            u.open('eq')
          }}
        >
          EQ
        </Btn>
        <Btn title="Manage processors" onClick={() => u.open('plugin')}>
          Browse
        </Btn>
      </div>
      <select
        aria-label="Add effect"
        disabled={safeMode(u.song)}
        value=""
        onChange={(e) =>
          u.trackEdit(t.id, 'Add effect', (d) => {
            d.effects.push(fx(e.target.value))
          })
        }
      >
        <option value="" disabled>
          Add effect…
        </option>
        {[...new Set(Object.values(effectSpecs).map((e) => e.category))].map((category) => (
          <optgroup key={category} label={category}>
            {Object.entries(effectSpecs)
              .filter(([, s]) => s.category === category)
              .map(([type, info]) => (
                <option key={type} value={type}>
                  {info.name}
                </option>
              ))}
          </optgroup>
        ))}
      </select>
      {!!t.effects.length && <CompareRack t={t} u={u} />}
      {t.effects.length >= 2 && (
        <div className="rack-navigation">
          <select aria-label="Jump to insert" value="" onChange={(e) => jump(e.target.value)}>
            <option value="" disabled>
              {t.effects.length} inserts · Jump to…
            </option>
            {t.effects.map((e, i) => (
              <option key={e.id} value={e.id}>
                {i + 1} · {effectName(e.type)}
                {!e.enabled ? ' (off)' : ''}
              </option>
            ))}
          </select>
          <Btn title="Collapse all inserts" onClick={() => fold(false)}>
            <ChevronsDownUp />
          </Btn>
          <Btn title="Expand all inserts" onClick={() => fold(true)}>
            <ChevronsUpDown />
          </Btn>
        </div>
      )}
      {t.effects.map((e, i) => (
        <Insert
          key={e.id}
          u={u}
          t={t}
          index={i}
          open={expanded.get(e.id) ?? i === t.effects.length - 1}
          setOpen={(value) => setExpanded((current) => new Map(current).set(e.id, value))}
        />
      ))}
      <RackPresets key={t.id} u={u} t={t} />
    </div>
  )
}
export function Sends({ u, t }: TrackProps) {
  const buses = u.song.tracks.filter(
    (b) => ['bus', 'return'].includes(b.kind) && b.id !== t.id && !t.sends.some((a) => a.to === b.id),
  )
  return (
    <div className="stack">
      <h3>Sends</h3>
      <div className="flex">
        <Btn title="Send to shared delay" onClick={() => u.sendDelay(t.id)}>
          + Shared delay
        </Btn>
        <Btn
          title="New return"
          onClick={() => {
            const trackId = t.id,
              ret = u.addTrack('return')
            if (ret) {
              u.trackEdit(trackId, 'Add send', (d) => {
                d.sends.push({ to: ret, db: -12, pre: false })
              })
              u.select(ret)
            }
          }}
        >
          + Return
        </Btn>
      </div>
      {buses.length > 0 && (
        <select
          aria-label="Add send"
          value=""
          onChange={(e) =>
            u.trackEdit(t.id, 'Add send', (d) => {
              d.sends.push({ to: e.target.value, db: -12, pre: false })
            })
          }
        >
          <option disabled value="">
            Send to…
          </option>
          {buses.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
            </option>
          ))}
        </select>
      )}
      {t.sends.map((send, i) => (
        <div className="send" key={i}>
          <Slider
            label={findTrack(u.song, send.to)?.name ?? 'Send ' + (i + 1)}
            u={u}
            unit="dB"
            min={-60}
            max={12}
            value={send.db}
            write={{ trackId: t.id, param: 'send:' + send.to + ':db' }}
            change={(v, p) =>
              u.trackEdit(
                t.id,
                'Send level',
                (d) => {
                  d.sends[i].db = v
                },
                p,
              )
            }
          />
          <div className="between">
            <Btn
              title="Pre-fader"
              active={send.pre}
              onClick={() =>
                u.trackEdit(t.id, 'Set send position', (d) => {
                  d.sends[i].pre = !send.pre
                })
              }
            >
              {send.pre ? 'Pre-fader' : 'Post-fader'}
            </Btn>
            <Btn title="Edit destination" onClick={() => u.select(send.to)}>
              Open
            </Btn>
            <Btn
              title="Remove send"
              onClick={() =>
                u.trackEdit(t.id, 'Remove send', (d) => {
                  removeSend(d, send.to)
                })
              }
            >
              <Trash2 />
            </Btn>
          </div>
        </div>
      ))}
    </div>
  )
}
