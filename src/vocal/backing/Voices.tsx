import { useMemo, useState } from 'react'
import { ChevronLeft, ChevronRight, Plus, Trash2 } from 'lucide-react'
import { clamp } from '../../domain'
import { RATE } from '../../model'
import { names, noteName, scales as steps } from '../../notes'
import { Btn, Field, Num } from '../../ui/common'
import type { Observation } from './analysis'
import { maxParts, scales, singer, type Singer, type Voice, type Placement } from './state'
import { title } from './project'
import { targets, type Cue, type Tone } from './voicing'

export const signed = (n: number) => (n > 0 ? '+' + n : String(n))
export const seconds = (n: number) => (n / RATE).toFixed(3) + ' s'
export const panLabel = (n: number) => (n === 0 ? 'Center' : Math.abs(n) + (n < 0 ? 'L' : 'R'))
export function PlacementFields({
  voice,
  change,
}: {
  voice: Voice
  change: (patch: Partial<Placement>) => void
}) {
  return (
    <div className="bv-fields">
      <Field label="Level (dB)">
        <Num
          label="Level (dB)"
          min={-60}
          max={12}
          step={0.5}
          value={voice.gainDb}
          onSet={(gainDb) => change({ gainDb })}
        />
      </Field>
      <Field label={'Pan · ' + panLabel(voice.pan)}>
        <Num label="Pan" min={-100} max={100} value={voice.pan} onSet={(pan) => change({ pan })} />
      </Field>
      <Field label="Delay (ms)">
        <Num
          label="Delay (ms)"
          min={-120}
          max={120}
          step={0.1}
          value={voice.delayMs}
          onSet={(delayMs) => change({ delayMs })}
        />
      </Field>
    </div>
  )
}
type Edit = (diff: Partial<Singer>) => void
export function Voices({
  parts,
  active,
  set,
  select,
  edit,
}: {
  parts: Singer[]
  active: number
  set: (parts: Singer[], active: number) => void
  select: (index: number) => void
  edit: Edit
}) {
  const v = parts[active]
  function add(kind: Singer['kind']) {
    const n = parts.length
    const next = singer(kind, n)
    next.scale = v.scale
    next.root = v.root
    if (kind === 'harmony') next.mode = v.mode
    set([...parts, next], n)
  }
  const max = Math.min(7, steps[v.scale].length)
  const harmony = v.kind === 'harmony'
  return (
    <section className="bv-stack bv-card" aria-label="Voice settings">
      <div className="bv-between">
        <h3>
          Voices · {parts.length} / {maxParts}
        </h3>
        <div className="bv-row">
          <Btn title="Add harmony" disabled={parts.length >= maxParts} onClick={() => add('harmony')}>
            <Plus />
            Harmony
          </Btn>
          <Btn title="Add double" disabled={parts.length >= maxParts} onClick={() => add('double')}>
            <Plus />
            Double
          </Btn>
        </div>
      </div>
      <div className="bv-parts">
        {parts.map((p, i) => (
          <button key={i} type="button" aria-pressed={i === active} onClick={() => select(i)}>
            <b>
              {title(p)} {i + 1}
            </b>
            <span>
              {p.gainDb} dB · {panLabel(p.pan)}
            </span>
          </button>
        ))}
      </div>
      <div className="bv-row">
        <Btn
          title="Harmony voice"
          active={harmony}
          onClick={() => !harmony && edit({ ...singer('harmony', active), root: v.root, scale: v.scale })}
        >
          Harmony
        </Btn>
        <Btn
          title="Double voice"
          active={!harmony}
          onClick={() => harmony && edit({ ...singer('double', active), root: v.root, scale: v.scale })}
        >
          Double
        </Btn>
        <Btn
          title="Remove voice"
          disabled={parts.length === 1}
          onClick={() =>
            set(
              parts.filter((_, i) => active !== i),
              Math.max(0, active - 1),
            )
          }
        >
          <Trash2 />
        </Btn>
      </div>
      {harmony ? (
        <>
          <Field label="Pitch rule">
            <select
              aria-label="Pitch rule"
              value={v.mode}
              onChange={(e) => edit({ mode: e.target.value as Singer['mode'] })}
            >
              <option value="interval">Fixed interval</option>
              <option value="scale">Key and scale</option>
              <option value="chords">Chord lane</option>
            </select>
          </Field>
          {v.mode === 'scale' ? (
            <div className="bv-fields">
              <Field label="Key">
                <select aria-label="Key" value={v.root} onChange={(e) => edit({ root: +e.target.value })}>
                  {names.map((name, i) => (
                    <option key={name} value={i}>
                      {name}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Scale">
                <select
                  aria-label="Scale"
                  value={v.scale}
                  onChange={(e) => {
                    const scale = e.target.value as Singer['scale'],
                      n = steps[scale].length
                    edit({ scale, degree: clamp(v.degree, -n, n) })
                  }}
                >
                  {scales.map((name) => (
                    <option key={name}>{name}</option>
                  ))}
                </select>
              </Field>
              <Field label="Scale steps">
                <Num
                  label="Scale steps"
                  min={-max}
                  max={max}
                  value={v.degree}
                  onSet={(degree) => edit({ degree })}
                />
              </Field>
            </div>
          ) : (
            <Field label={v.mode === 'chords' ? 'Preferred interval (st)' : 'Interval (st)'}>
              <Num
                label={v.mode === 'chords' ? 'Preferred interval (st)' : 'Interval (st)'}
                min={-12}
                max={12}
                value={v.interval}
                onSet={(interval) => edit({ interval })}
              />
            </Field>
          )}
          <small>
            {v.mode === 'scale'
              ? 'Two scale steps make a third in a seven-note scale.'
              : v.mode === 'interval'
                ? 'Move every voiced note by the chosen number of semitones.'
                : 'Follow nearby chord tones above or below the lead. Gaps need a manual choice.'}
          </small>
        </>
      ) : (
        <small>
          Vary timing, pitch and level on a copy of the lead. Use the same seed to repeat the variation.
        </small>
      )}
      <PlacementFields voice={v} change={edit} />
      <div className="bv-fields">
        <Field label="Detune (ct)">
          <Num
            label="Detune (ct)"
            min={-50}
            max={50}
            step={0.5}
            value={v.detune}
            onSet={(detune) => edit({ detune })}
          />
        </Field>
        <Field label="Drift (ct)">
          <Num
            label="Drift (ct)"
            min={0}
            max={45}
            step={0.5}
            value={v.drift}
            onSet={(drift) => edit({ drift })}
          />
        </Field>
        <Field label="Timing (ms)">
          <Num
            label="Timing (ms)"
            min={0}
            max={50}
            step={0.5}
            value={v.jitterMs}
            onSet={(jitterMs) => edit({ jitterMs })}
          />
        </Field>
      </div>
      <details open={!harmony}>
        <summary>Expression and protection</summary>
        <div className="bv-stack">
          <div className="bv-fields">
            <Field label="Seed">
              <Num label="Seed" min={1} max={999999} value={v.seed} onSet={(seed) => edit({ seed })} />
            </Field>
            <Field label="Level drift (dB)">
              <Num
                label="Level drift (dB)"
                min={0}
                max={5}
                step={0.1}
                value={v.level}
                onSet={(level) => edit({ level })}
              />
            </Field>
          </div>
          <div className="bv-fields">
            <Field label="Breaths (dB)">
              <Num
                label="Breaths (dB)"
                min={-60}
                max={0}
                step={0.5}
                value={v.breathDb}
                onSet={(breathDb) => edit({ breathDb })}
              />
            </Field>
            <Field label="Confidence (%)">
              <Num
                label="Confidence (%)"
                min={78}
                max={99}
                value={v.confidence}
                onSet={(confidence) => edit({ confidence })}
              />
            </Field>
          </div>
          <small>Consonants and breaths keep their pitch. Set breaths to 0 dB for full level.</small>
        </div>
      </details>
      <label className="bv-check">
        <input type="checkbox" checked={v.preserve} onChange={(e) => edit({ preserve: e.target.checked })} />
        Preserve formants
      </label>
    </section>
  )
}

function PitchLine({
  data,
  tones,
  active,
  focus,
}: {
  data: Observation
  tones: Tone[]
  active: number
  focus: (i: number) => void
}) {
  const { notes, points, stop } = data.pitch
  const { lo, hi, path } = useMemo(() => {
    let lo = 128,
      hi = 0
    const pos = (p: { midi: number; cents: number }) => p.midi + p.cents / 100
    for (const p of points) {
      lo = Math.min(lo, pos(p))
      hi = Math.max(hi, pos(p))
    }
    for (const p of tones)
      if (p.target !== null) {
        lo = Math.min(lo, p.target)
        hi = Math.max(hi, p.target)
      }
    lo = Math.floor(lo - 1)
    hi = Math.ceil(hi + 1)
    const path = points
      .map(
        (p, i) =>
          (i && p.frame - points[i - 1].frame <= 960 ? 'L' : 'M') +
          ((p.frame / stop) * 1000).toFixed(1) +
          ' ' +
          (((hi - pos(p)) / (hi - lo)) * 112).toFixed(2),
      )
      .join('')
    return { lo, hi, path }
  }, [points, tones, stop])
  return (
    <svg
      role="img"
      aria-label="Original pitch and proposed targets"
      viewBox="0 0 1000 112"
      preserveAspectRatio="none"
      className="bv-pitch"
      onClick={(e) => {
        const r = e.currentTarget.getBoundingClientRect()
        const x = ((e.clientX - r.left) * stop) / r.width
        const i = notes.findIndex((n) => n.start <= x && n.end > x)
        if (i >= 0) focus(i)
      }}
    >
      {Array.from({ length: Math.min(11, hi - lo) }, (_, i) => (
        <path key={i} d={'M0 ' + (112 * i) / Math.min(11, hi - lo) + ' h1000'} stroke="#313640" />
      ))}
      {notes[active] && (
        <rect
          y={0}
          height={112}
          x={(1000 * notes[active].start) / stop}
          width={(1000 * (notes[active].end - notes[active].start)) / stop}
          fill="#b3e76b16"
        />
      )}
      <path d={path} stroke="#89bcff" strokeWidth={1.5} fill="none" vectorEffect="non-scaling-stroke" />
      {tones.map((t, i) =>
        t.target === null ? null : (
          <path
            key={i}
            d={
              'M' +
              (1000 * t.start) / stop +
              ' ' +
              ((hi - t.target) / (hi - lo)) * 112 +
              ' H' +
              (1000 * t.end) / stop
            }
            stroke={t.manual ? '#ffcf83' : '#baf771'}
            strokeWidth={2}
            vectorEffect="non-scaling-stroke"
          />
        ),
      )}
    </svg>
  )
}
export function Notes({
  data,
  voice,
  cues,
  edit,
}: {
  data: Observation
  voice: Singer
  cues: Cue[]
  edit: Edit
}) {
  const [active, focus] = useState(0)
  const notes = data.pitch.notes
  const tones = useMemo(() => targets(data.pitch, voice, cues), [data.pitch, voice, cues])
  const auto = useMemo(
    () => targets(data.pitch, { ...voice, overrides: [] }, cues),
    [data.pitch, voice, cues],
  )
  const first = Math.floor(active / 6) * 6
  const muted = tones.filter((t) => t.target === null).length
  function setNote(start: number, value: string) {
    const overrides = voice.overrides.filter((item) => item.start !== start)
    if (value !== 'auto') overrides.push({ start, target: value === 'skip' ? null : +value })
    edit({ overrides })
  }
  if (!notes.length)
    return <p role="alert">No sustained, single-voice notes found. Choose an isolated vocal phrase.</p>
  return (
    <div className="bv-stack">
      <div className="bv-between">
        <h3>Pitch choices · {notes.length} notes</h3>
        <Btn
          title="Reset note choices"
          disabled={!voice.overrides.length}
          onClick={() => edit({ overrides: [] })}
        >
          Reset note choices
        </Btn>
      </div>
      <PitchLine data={data} tones={tones} active={active} focus={focus} />
      <div className="bv-between">
        <small>
          <span className="bv-blue">Lead</span> · <span className="bv-green">Target</span> ·{' '}
          <span className="bv-gold">Manual</span>
        </small>
        <small>
          {(data.pitch.stop / RATE).toFixed(2)} s · {data.syllables.length} attacks
        </small>
      </div>
      {muted > 0 && (
        <small className="bv-gold">
          {muted} note {muted === 1 ? 'section' : 'sections'} omitted. Review confidence and chords or choose
          a pitch below.
        </small>
      )}
      <div className="bv-notes">
        <div>
          <span>Start</span>
          <span>Lead</span>
          <span>Confidence</span>
          <span>Target</span>
        </div>
        {notes.slice(first, first + 6).map((note, index) => {
          const i = index + first
          const assigned = voice.overrides.find((p) => p.start === note.start)
          const choices = auto.filter((t) => t.note === i)
          const hint = choices
            .map((e) =>
              e.target === null ? e.reason : noteName(e.target) + (e.chord ? ' · ' + e.chord : ''),
            )
            .join(' → ')
          return (
            <div key={i} data-active={i === active}>
              <button type="button" title="Highlight pitch" onClick={() => focus(i)}>
                {seconds(note.start)}
              </button>
              <b>{noteName(note.midi)}</b>
              <span>{Math.round(note.confidence * 100)}%</span>
              <select
                aria-label={'Target note ' + (i + 1)}
                title={hint}
                value={!assigned ? 'auto' : assigned.target === null ? 'skip' : String(assigned.target)}
                onFocus={() => focus(i)}
                onChange={(e) => setNote(note.start, e.target.value)}
              >
                <option value="auto">Auto · {hint}</option>
                <option value="skip">Omit note</option>
                {Array.from({ length: 25 }, (_, j) => note.midi - 12 + j)
                  .filter((p) => p >= 0 && p <= 127)
                  .map((n) => (
                    <option value={n} key={n}>
                      {noteName(n)} · {signed(n - note.midi)} st
                    </option>
                  ))}
              </select>
            </div>
          )
        })}
      </div>
      {notes.length > 6 && (
        <div className="bv-row">
          <Btn title="Previous notes" disabled={!first} onClick={() => focus(first - 6)}>
            <ChevronLeft />
          </Btn>
          <small>
            {first + 1}–{Math.min(first + 6, notes.length)} of {notes.length}
          </small>
          <Btn title="Next notes" disabled={first + 6 >= notes.length} onClick={() => focus(first + 6)}>
            <ChevronRight />
          </Btn>
        </div>
      )}
    </div>
  )
}
