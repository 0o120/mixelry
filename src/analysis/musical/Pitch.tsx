import { useEffect, useMemo, useState } from 'react'
import { ChevronLeft, ChevronRight, Headphones, Square } from 'lucide-react'
import { analyze } from '../jobs'
import { region } from '../render'
import { clock, findClip } from '../../domain'
import { pitchToMidi, type Contour } from '../music'
import { names, scales, noteName } from '../../notes'
import { Btn, Field, Num } from '../../ui/common'
import { analysisKey, AnalysisRange, selectedRange, type Selected } from './range'
import { previewCorrection, renderCorrection } from './correction'
import { autoTune, corrections, type Adjustments, type TuningSettings } from './tuning'
import { pitchOf } from './pitchDetection'
import './musical.css'

const ranges = [
  { name: 'Full · 40–1,400 Hz', minHz: 40, maxHz: 1400 },
  { name: 'Low · 25–320 Hz', minHz: 25, maxHz: 320 },
  { name: 'Voice · 65–900 Hz', minHz: 65, maxHz: 900 },
  { name: 'High · 140–2,200 Hz', minHz: 140, maxHz: 2200 },
]
const perPage = 24
const modes = ['a', 'b', 'difference'] as const
const labels = ['Original A', 'Corrected B', 'Difference A minus B']
const describe = (pitch: number) => {
  const n = Math.round(pitch)
  const offset = Math.round((pitch - n) * 100)
  return noteName(n) + (offset ? ' ' + (offset > 0 ? '+' : '') + offset + ' ct' : '')
}

type GraphProps = {
  data: Contour
  edits: Adjustments
  settings: TuningSettings
  current: number
  focus: (i: number) => void
}
function PitchGraph({ data, edits, settings, current, focus }: GraphProps) {
  const { points, notes } = data
  const position = (frame: number) => (1000 * (frame - data.start)) / (data.stop - data.start)
  let lo = 128,
    hi = 0
  for (const p of points) {
    lo = Math.min(lo, pitchOf(p))
    hi = Math.max(hi, pitchOf(p))
  }
  const targets = notes.map((note, i) =>
    i in edits ? pitchOf(note) + ((edits[i] - note.cents / 100) * settings.strength) / 100 : undefined,
  )
  for (const goal of targets)
    if (goal !== undefined) {
      lo = Math.min(lo, goal)
      hi = Math.max(hi, goal)
    }
  lo = Math.floor(lo - 0.5)
  hi = Math.ceil(hi + 0.5)
  const y = (value: number) => (100 * (hi - value)) / (hi - lo)
  const line = points
    .map(
      (point, i) =>
        (i && point.frame - points[i - 1].frame < 1500 ? 'L' : 'M') +
        position(point.frame).toFixed(2) +
        ' ' +
        y(pitchOf(point)).toFixed(2),
    )
    .join(' ')
  const active = notes[current]
  return (
    <div className="pitch-graph">
      <div className="pitch-scale" aria-hidden="true">
        <span>{noteName(hi)}</span>
        <span>{noteName(lo)}</span>
      </div>
      <svg
        viewBox="0 0 1000 100"
        className="pitch-line"
        preserveAspectRatio="none"
        aria-label="Detected pitch over time"
        role="img"
        onClick={(event) => {
          const box = event.currentTarget.getBoundingClientRect()
          const frame = ((event.clientX - box.left) * (data.stop - data.start)) / box.width + data.start
          const index = notes.findIndex((n) => n.start <= frame && n.end > frame)
          if (index >= 0) focus(index)
        }}
      >
        <title>Detected pitch · yellow targets show the adjusted note centers. Click a note to seek.</title>
        {Array.from({ length: hi - lo - 1 }, (_, i) => (
          <path
            key={i}
            d={'M0 ' + y(lo + i + 1) + ' h1000'}
            stroke={(lo + i + 1) % 12 ? '#252931' : '#3d4652'}
            vectorEffect="non-scaling-stroke"
          />
        ))}
        {active && (
          <rect
            fill="#a7cde012"
            x={position(active.start)}
            y="0"
            width={position(active.end) - position(active.start)}
            height="100"
          />
        )}
        {targets.map((goal, i) =>
          goal !== undefined ? (
            <path
              key={i}
              fill="none"
              stroke="#ffd985"
              strokeWidth={2}
              vectorEffect="non-scaling-stroke"
              d={'M' + position(notes[i].start) + ' ' + y(goal) + ' H' + position(notes[i].end)}
            />
          ) : null,
        )}
        <path
          stroke="var(--track)"
          vectorEffect="non-scaling-stroke"
          strokeWidth={1.4}
          fill="none"
          d={line}
        />
      </svg>
    </div>
  )
}

function PitchEditor({ u, c }: Selected) {
  const [data, setData] = useState<Contour>()
  const [selection, setSelection] = useState(false),
    [channel, setChannel] = useState<number>()
  const [range, setRange] = useState(0),
    [root, setRoot] = useState(0),
    [scale, setScale] = useState('Chromatic')
  const [confidence, setConfidence] = useState(85),
    [current, setCurrent] = useState(0)
  const [edits, setEdits] = useState<Adjustments>({})
  const [bends, setBends] = useState(false)
  const [settings, setSettings] = useState<TuningSettings>({
    strength: 100,
    flatten: 0,
    transitionMs: 20,
    formants: true,
  })
  const [preview, setPreview] = useState<Awaited<ReturnType<typeof previewCorrection>>>()
  const active = u.pairOwner === 'tuning'
  const blocked = !!u.audition && !active
  const locked = !!findClip(u.song, c.id)?.track.locked
  const tooWide = (u.project.assets[c.assetId]?.channels ?? 0) > 8
  const start = Math.floor(current / perPage) * perPage
  const changes = useMemo(() => (data ? corrections(data, edits, settings) : []), [data, edits, settings])
  useEffect(() => () => u.endAudition('tuning'), [u])
  function resetPreview() {
    u.endAudition('tuning')
    setPreview(undefined)
  }
  function choose(next: Adjustments) {
    resetPreview()
    setEdits(next)
  }
  function adjust(values: Partial<TuningSettings>) {
    resetPreview()
    setSettings({ ...settings, ...values })
  }
  function focus(index: number) {
    if (!data?.notes[index]) return
    resetPreview()
    setCurrent(index)
    u.seekVisible(c.start + data.notes[index].start)
  }
  function scan() {
    resetPreview()
    void u.work('Track monophonic pitch', async (job) => {
      const { minHz, maxHz } = ranges[range]
      const options = { ...selectedRange(u, c, selection), channel, minHz, maxHz }
      const result = await analyze('pitch', { region: region(u, c), options }, job)
      job.signal?.throwIfAborted()
      setData(result)
      setCurrent(0)
      setEdits({})
    })
  }
  function prepare() {
    if (!data || !changes.length) return
    resetPreview()
    void u.work('Prepare corrected preview', async (job) => {
      setPreview(await previewCorrection(u, c, data, changes, settings, job))
    })
  }
  function listen(mode: (typeof modes)[number]) {
    if (!preview) return
    if (active && mode === u.auditionMode) {
      u.endAudition('tuning')
      return
    }
    const { a, b, range, additional } = preview
    void u.run(() => u.auditionPair(a, b, mode, 0, range, 'tuning', additional))
  }
  function print() {
    if (!data || !changes.length || locked) return
    resetPreview()
    if (!u.writable()) return
    void u.work('Correct pitch', (job) => renderCorrection(u, c, data, changes, settings, job))
  }
  function extract() {
    if (!data) return
    resetPreview()
    let key = ''
    u.edit('Extract pitch to notes', (s) => {
      key = pitchToMidi(s, c, data.notes, bends ? data.points : undefined).id
    })
    const part = u.song.tracks.find((t) => t.id === key)
    if (part) {
      u.dock = 'piano'
      u.select(part.id, part.clips[0].id)
      u.alert('MIDI notes created on a muted instrument. Unmute to listen.')
    }
  }
  const canPlay = typeof globalThis.AudioContext !== 'undefined'
  return (
    <div className="pitch-editor musical padded">
      <div className="flex wrap">
        <Btn title="Track pitch" className="primary" onClick={scan}>
          Track pitch
        </Btn>
        <AnalysisRange
          u={u}
          c={c}
          selection={selection}
          setSelection={setSelection}
          channel={channel}
          setChannel={setChannel}
        />
        <select
          aria-label="Detection range"
          value={range}
          onChange={(event) => setRange(+event.target.value)}
        >
          {ranges.map((r, i) => (
            <option key={r.name} value={i}>
              {r.name}
            </option>
          ))}
        </select>
        {!data && <small>Choose a single voice or instrument. Each pass covers up to 90 seconds.</small>}
        {!!data?.notes.length && (
          <>
            <Btn title="Extract MIDI" disabled={blocked} onClick={extract}>
              Extract MIDI
            </Btn>
            <label>
              <input type="checkbox" checked={bends} onChange={(e) => setBends(e.target.checked)} /> Include
              bends
            </label>
            {canPlay && (
              <Btn
                title="Prepare tuning preview"
                disabled={blocked || tooWide || !changes.length}
                onClick={prepare}
              >
                <Headphones />
                Preview
              </Btn>
            )}
            <Btn
              title="Correct pitch"
              disabled={blocked || locked || tooWide || !changes.length || !!c.picture}
              onClick={print}
            >
              Correct pitch
            </Btn>
            <span>
              {changes.length} of {data.notes.length} changed
            </span>
          </>
        )}
      </div>
      {preview && (
        <div className="flex wrap">
          {modes.map((mode, i) => (
            <Btn
              key={mode}
              title={labels[i]}
              active={active && u.auditionMode === mode}
              disabled={blocked}
              onClick={() => listen(mode)}
            >
              {i === 2 ? 'Difference' : labels[i]}
            </Btn>
          ))}
          <Btn title="Stop tuning preview" disabled={!active} onClick={() => u.endAudition('tuning')}>
            <Square />
          </Btn>
          <small>
            Dry at −6 dB · {clock(preview.range.start)} – {clock(preview.range.end)}
          </small>
        </div>
      )}
      {data && !data.notes.length && (
        <p>No stable monophonic notes found. Try a different range or source channel.</p>
      )}
      {!!data?.notes.length && (
        <>
          <PitchGraph data={data} current={current} focus={focus} edits={edits} settings={settings} />
          <div className="flex wrap musical-controls">
            <Field label="Root">
              <select aria-label="Tuning root" value={root} onChange={(e) => setRoot(+e.target.value)}>
                {names.map((name, i) => (
                  <option key={name} value={i}>
                    {name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Scale">
              <select aria-label="Tuning scale" value={scale} onChange={(e) => setScale(e.target.value)}>
                {Object.keys(scales).map((scale) => (
                  <option key={scale}>{scale}</option>
                ))}
              </select>
            </Field>
            <Field label="Confidence %">
              <Num label="Minimum confidence" min={0} max={100} value={confidence} onSet={setConfidence} />
            </Field>
            <Btn
              title="Auto-tune notes"
              onClick={() => choose(autoTune(data, root, scale, confidence / 100))}
            >
              Auto-tune notes
            </Btn>
            <Btn title="Clear corrections" disabled={!Object.keys(edits).length} onClick={() => choose({})}>
              Clear
            </Btn>
            <Field label="Strength %">
              <Num
                label="Correction strength"
                value={settings.strength}
                min={0}
                max={100}
                onSet={(strength) => adjust({ strength })}
              />
            </Field>
            <Field label="Flatten %">
              <Num
                label="Flatten vibrato"
                value={settings.flatten}
                min={0}
                max={100}
                onSet={(flatten) => adjust({ flatten })}
              />
            </Field>
            <Field label="Transition · ms">
              <Num
                label="Transition length"
                value={settings.transitionMs}
                min={2}
                max={150}
                onSet={(transitionMs) => adjust({ transitionMs })}
              />
            </Field>
            <label>
              <input
                type="checkbox"
                checked={settings.formants}
                onChange={(e) => adjust({ formants: e.target.checked })}
              />{' '}
              Preserve formants
            </label>
          </div>
          <div className="flex wrap">
            {data.notes.length > perPage && (
              <>
                <Btn title="Previous pitch notes" disabled={!start} onClick={() => focus(start - perPage)}>
                  <ChevronLeft />
                </Btn>
                <small>
                  {start + 1}–{Math.min(start + perPage, data.notes.length)} of {data.notes.length}
                </small>
                <Btn
                  title="Next pitch notes"
                  disabled={start + perPage >= data.notes.length}
                  onClick={() => focus(start + perPage)}
                >
                  <ChevronRight />
                </Btn>
              </>
            )}
            <small>
              Ch {data.channel + 1} · {clock(c.start + data.start)} – {clock(c.start + data.stop)} · Select a
              note to center it. Offsets use semitones from the nearest note. MIDI follows the measured pitch.
            </small>
            {(c.picture || locked) && (
              <small>{c.picture ? 'Detach picture' : 'Unlock the track'} to print corrections.</small>
            )}
            {tooWide && (
              <small>For sources over eight channels, bounce the selected pair before tuning.</small>
            )}
          </div>
          <div className="pitch-notes">
            {data.notes.slice(start, start + perPage).map((n, j) => {
              const i = start + j
              const enabled = Object.hasOwn(edits, i)
              const target = pitchOf(n) + (((edits[i] ?? 0) - n.cents / 100) * settings.strength) / 100
              return (
                <div className={'flex' + (i === current ? ' chosen' : '')} key={i}>
                  <input
                    type="checkbox"
                    aria-label={'Correct note ' + (i + 1)}
                    checked={enabled}
                    onChange={(e) => {
                      const next = { ...edits }
                      if (e.target.checked) next[i] = 0
                      else delete next[i]
                      setCurrent(i)
                      choose(next)
                    }}
                  />
                  <button
                    onClick={() => focus(i)}
                    title={clock(c.start + n.start) + ' · confidence ' + n.confidence.toFixed(3)}
                  >
                    {noteName(n.midi)} {n.cents > 0 ? '+' : ''}
                    {n.cents.toFixed(1)} ct
                  </button>
                  <small>{Math.round(n.confidence * 100)}%</small>
                  <Num
                    label={'Pitch offset ' + (i + 1)}
                    value={edits[i] ?? 0}
                    step={0.01}
                    min={Math.max(-n.midi, -23)}
                    max={Math.min(127 - n.midi, 23)}
                    onSet={(value) => {
                      setCurrent(i)
                      choose({ ...edits, [i]: value })
                    }}
                  />
                  {enabled && <b>→ {describe(target)}</b>}
                </div>
              )
            })}
          </div>
        </>
      )}
    </div>
  )
}

export function Pitch(props: Selected) {
  return <PitchEditor key={analysisKey(props.c)} {...props} />
}
