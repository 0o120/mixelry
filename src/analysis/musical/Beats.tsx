import { useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { ChevronLeft, ChevronRight, Flag, Scissors } from 'lucide-react'
import { clamp, clock, findClip, retime, sliceClip } from '../../domain'
import { RATE, type AudioClip } from '../../model'
import { processStretch } from '../../clip'
import { TapTempo } from '../../timing'
import { TransientEditor } from '../../ui/TransientEditor'
import { SaveAudioGroove } from '../../groove/SaveAudio'
import { Btn, canvasContext, drag, Field, Num, useSize, type Props } from '../../ui/common'
import { analyze } from '../jobs'
import { region } from '../render'
import type { Candidate, Rhythm } from '../music'
import {
  applyGroove,
  beatGrid,
  closest,
  groovePattern,
  markGrid,
  moveGridPoint,
  snapGrid,
  warpGrid,
} from './grid'
import { analysisKey, AnalysisRange, selectedRange, type Selected } from './range'
import './musical.css'

type BeatView = Selected & {
  data: Rhythm
  grid: number[]
  current: number
  focus: (index: number) => void
  move: (index: number, frame: number) => void
}
function BeatStrip({ u, c, data, grid, current, focus, move }: BeatView) {
  const { ref, w, h } = useSize<HTMLCanvasElement>()
  const [ghost, setGhost] = useState<{ index: number; frame: number }>()
  const span = data.stop - data.start
  const x = (frame: number) => ((frame - data.start) * w) / span
  useLayoutEffect(() => {
    if (!ref.current || w <= 1 || h <= 1) return
    const g = canvasContext(ref.current, w, h)
    g.font = '10px "IBM Plex Mono",monospace'
    g.fillStyle = '#12151a'
    g.fillRect(0, 0, w, h)
    g.fillStyle = getComputedStyle(ref.current).getPropertyValue('--track') || '#a6bfff'
    for (const p of data.onsets) {
      const height = Math.max(4, p.strength * (h - 19))
      g.fillRect(Math.floor(x(p.frame)), h - height, 2, height)
    }
    let previous = -40
    for (const [index, original] of grid.entries()) {
      const point = index === ghost?.index ? ghost.frame : original
      const position = x(point)
      const active = index === (ghost?.index ?? current)
      g.fillStyle = active ? '#fff0ad' : index % 4 ? '#76839875' : '#a6b4c8bb'
      g.fillRect(Math.floor(position), 0, active ? 2 : 1, h)
      if (active || position - previous > 28) {
        g.fillStyle = active ? '#fff0ad' : '#b3bfcd'
        g.fillText(String(index + 1), position + 4, 11)
        previous = position
      }
    }
    if (ghost) {
      g.fillStyle = '#ffffff'
      g.fillText(String(ghost.frame) + ' fr', clamp(x(ghost.frame) - 34, 2, w - 82), h - 5)
    }
  }, [ref, w, h, grid, current, data, ghost])

  function begin(event: ReactPointerEvent<HTMLCanvasElement>) {
    if (event.button !== 0) return
    const rect = event.currentTarget.getBoundingClientRect()
    const sample = (clientX: number) =>
      Math.round(data.start + ((clientX - rect.left) * span) / Math.max(1, rect.width))
    const index = closest(grid, sample(event.clientX))
    const near = data.onsets.map((e) => e.frame)
    if (event.shiftKey || index < 0) {
      const nearest = closest(near, sample(event.clientX))
      if (nearest >= 0) u.seekVisible(c.start + near[nearest])
      return
    }
    let updated = grid[index]
    const initial = event.clientX
    drag(
      event,
      (e) => {
        if (Math.abs(e.clientX - initial) < 2) return
        let frame = sample(e.clientX)
        if (!e.altKey) {
          const hit = near[closest(near, frame)]
          if (hit !== undefined && Math.abs(hit - frame) < (7 * span) / w) frame = hit
        }
        updated = moveGridPoint(grid, index, frame, data.start, data.stop)[index]
        setGhost({ index, frame: updated })
      },
      () => {
        setGhost(undefined)
        if (updated === grid[index]) focus(index)
        else move(index, updated)
      },
      () => setGhost(undefined),
    )
  }
  return (
    <canvas
      ref={ref}
      className="onset-list"
      aria-label="Transient positions"
      role="slider"
      tabIndex={0}
      aria-valuemin={1}
      aria-valuemax={Math.max(1, grid.length)}
      aria-valuenow={current + 1}
      aria-valuetext={
        'Beat ' +
        (current + 1) +
        ', frame ' +
        (grid[current] ?? 0) +
        ', ' +
        data.onsets.length +
        ' transients'
      }
      title="Drag a beat to an attack · Alt for free movement · Shift-click to seek a transient · Shift + arrows to nudge"
      onPointerDown={begin}
      onKeyDown={(event) => {
        const by =
          event.key === 'ArrowLeft' || event.key === 'ArrowDown'
            ? -1
            : event.key === 'ArrowRight' || event.key === 'ArrowUp'
              ? 1
              : 0
        if (!by && event.key !== 'Home' && event.key !== 'End') return
        event.preventDefault()
        event.stopPropagation()
        if (by && event.shiftKey) move(current, grid[current] + by)
        else focus(clamp(by ? current + by : event.key === 'Home' ? 0 : grid.length - 1, 0, grid.length - 1))
      }}
    />
  )
}

function BeatEditor({ u, c }: Selected) {
  const [groupTiming, setGroupTiming] = useState(u.drumRequest)
  useLayoutEffect(() => {
    u.drumRequest = false
  }, [u])
  const tap = useRef(new TapTempo())
  const [data, setData] = useState<Rhythm>()
  const [candidate, setCandidate] = useState<Candidate>()
  const [tempo, setTempo] = useState(120),
    [first, setFirst] = useState(0)
  const [midi, setMidi] = useState(''),
    [strength, setStrength] = useState(75)
  const [velocity, setVelocity] = useState(0),
    [swing, setSwing] = useState(0)
  const [amount, setAmount] = useState(100),
    [sensitivity, setSensitivity] = useState(50)
  const [grid, setGrid] = useState<number[]>([]),
    [beat, setBeat] = useState(0)
  const [selection, setSelection] = useState(false)
  const [channel, setChannel] = useState<number>()
  const editable = u.song.tracks
    .filter((t) => !t.locked)
    .flatMap((t) => t.clips.filter((c) => c.kind === 'midi' && c.notes.length))
  const locked = !!findClip(u.song, c.id)?.track.locked
  const tooWide = (u.project.assets[c.assetId]?.channels ?? 0) > 8
  function reset(result: Rhythm, bpm: number, phase: number, from?: Candidate) {
    const first = clamp(Math.round(phase), result.start, result.stop - 1)
    // Keep the strip, Snap beats, slicing and groove capture on the same
    // source as the selected alternative, including across stereo sides.
    const side = from?.channel
    if (side !== undefined && side !== result.channel && result.channelOnsets?.[side])
      setData({ ...result, channel: side, onsets: result.channelOnsets[side] })
    else setData(result)
    setCandidate(from)
    setTempo(bpm)
    setFirst(first)
    setBeat(0)
    setGrid(beatGrid(first, bpm, result.stop, from))
  }
  const scan = () =>
    void u.work('Detect transients and tempo', async (job) => {
      const result = await analyze(
        'rhythm',
        {
          region: region(u, c),
          options: { ...selectedRange(u, c, selection), sensitivity: sensitivity / 100, channel },
        },
        job,
      )
      job.signal?.throwIfAborted()
      tap.current = new TapTempo()
      const candidate = result.tempos[0]
      const base = clamp(u.map.bpmAt(u.map.frameToTick(c.start)), 20, 400)
      reset(
        result,
        candidate?.bpm ?? base,
        candidate?.phase ?? result.onsets[0]?.frame ?? result.start,
        candidate,
      )
    })
  const focus = (index: number) => {
    if (grid[index] === undefined) return
    setBeat(index)
    u.seekVisible(c.start + grid[index])
  }
  const move = (index: number, frame: number) => {
    if (!data) return
    const updated = moveGridPoint(grid, index, frame, data.start, data.stop)
    setGrid(updated)
    setFirst(updated[0])
    setBeat(index)
    u.seekVisible(c.start + updated[index])
  }
  function slice() {
    if (!data) return
    const cuts = data.onsets.map((o) => o.frame).filter((f) => f > 0 && f < c.length)
    if (!cuts.length) return u.alert('No interior transients to slice.')
    if (cuts.length > 1500) return u.warn('Choose a shorter interval with at most 1,500 transients.')
    u.edit('Slice transients', (song) => {
      const current = findClip(song, c.id)
      if (!current || current.track.locked) throw new Error('Choose an unlocked source clip.')
      const edges = [0, ...cuts, c.length]
      const pieces = edges
        .slice(1)
        .map((end, i) =>
          sliceClip(c, { start: c.start + edges[i], end: c.start + end }, u.map, u.project.assets, i > 0),
        )
      current.track.clips.splice(
        current.track.clips.findIndex((p) => p.id === c.id),
        1,
        ...pieces,
      )
    })
  }
  const transfer = () => {
    if (!data) return
    const pattern = groovePattern(data.onsets, grid, tempo)
    u.edit('Apply detected groove', (s) => {
      const chosen = findClip(s, midi)
      if (!chosen || chosen.track.locked || chosen.clip.kind !== 'midi')
        throw new Error('Choose an unlocked MIDI part first.')
      applyGroove(chosen.clip, pattern, strength, swing, velocity)
    })
  }
  const conform = (elastic: boolean) => {
    if (!data || locked || !u.writable()) return
    void u.run(async () => {
      const warped = warpGrid(c, u.project.assets[c.assetId], u.map, grid, amount)
      if (elastic) {
        await u.work('Conform beats at original pitch', (job) =>
          processStretch(u, warped, { length: warped.length, semitones: 0, quality: 'studio' }, job),
        )
      } else {
        u.edit('Warp to project beats', (song) => {
          const current = findClip(song, c.id)
          if (!current || current.track.locked) throw new Error('Unlock the clip before applying timing.')
          current.track.clips[current.track.clips.findIndex((p) => p.id === c.id)] = warped
        })
      }
    })
  }
  const saveGuides = () => {
    if (!data || locked || !u.writable()) return
    u.edit('Use beat grid for snapping', (song) => {
      const entry = findClip(song, c.id)
      if (entry?.track.locked || entry?.clip.kind !== 'audio')
        throw new Error('Choose an unlocked source clip.')
      const outside = (entry.clip.hits ?? []).filter((frame) => frame < data.start || frame >= data.stop)
      entry.clip.hits = [...new Set([...outside, ...grid])].sort((a, b) => a - b)
    })
    u.snapStep = -3
    u.notify()
  }
  const applyKey = () => {
    const key = data?.keys[0]
    if (!key || !data || data.key === 'Uncertain') return
    const tick = u.map.frameToTick(c.start + data.start)
    const fifths = [0, -5, 2, -3, 4, -1, 6, 1, -4, 3, -2, 5][(key.root + (key.minor ? 3 : 0)) % 12]
    u.edit('Set detected key', (song) => {
      song.keys = [
        ...(song.keys ?? []).filter((event) => Math.abs(event.tick - tick) > 1e-6),
        {
          tick,
          fifths,
          minor: key.minor,
        },
      ].sort((a, b) => a.tick - b.tick)
    })
  }
  const choices = data?.tempos.length ? data.tempos : (data?.suggestions ?? [])
  const main = data?.tempos[0]
  const tempoLabel = (point: Candidate) => {
    const level = main && point !== main ? (point.bpm < main.bpm ? '½× ' : '2× ') : ''
    return level + point.bpm + ' BPM' + (point.tentative ? ' · Try' : '')
  }
  if (groupTiming) return <TransientEditor u={u} c={c} close={() => setGroupTiming(false)} />
  return (
    <div className="beat-tool padded musical">
      <div className="flex wrap">
        <Btn title="Detect beats" className="primary" onClick={scan}>
          Detect beats
        </Btn>
        <Btn title="Grouped drum timing" onClick={() => setGroupTiming(true)}>
          <Scissors /> Drum timing
        </Btn>
        <AnalysisRange
          compareStereo
          u={u}
          c={c}
          selection={selection}
          setSelection={(v) => {
            setSelection(v)
            setData(undefined)
          }}
          channel={channel}
          setChannel={(v) => {
            setChannel(v)
            setData(undefined)
          }}
        />
        <label>
          Sensitivity{' '}
          <Num
            label="Transient sensitivity"
            min={0}
            max={100}
            value={sensitivity}
            onSet={(v) => {
              setSensitivity(v)
              setData(undefined)
            }}
          />
          %
        </label>
        {!data && (
          <small>
            {selection && u.range ? 'Analyze the selected time.' : 'Analyze the full clip.'} Review the grid
            before applying it.
          </small>
        )}
        {data && (
          <>
            <strong>
              {data.onsets.length} onsets{data.channels?.length === 2 ? ' · Ch ' + (data.channel + 1) : ''}
            </strong>
            <small>{clock(data.stop - data.start)} analyzed</small>
            <span>
              Key · {data.key} ({data.keyScore.toFixed(2)})
            </span>
            {data.key !== 'Uncertain' && (
              <Btn title="Set key at analysis start" onClick={applyKey}>
                Set key
              </Btn>
            )}
          </>
        )}
      </div>
      {data && (
        <>
          <div className="flex wrap beat-results">
            <strong>{main ? 'Tempo' : choices.length ? 'Review' : 'Manual grid'}</strong>
            {choices.map((point) => (
              <Btn
                title={
                  'Select ' +
                  tempoLabel(point) +
                  ' · ' +
                  point.score.toFixed(2) +
                  ' confidence' +
                  (point.tentative ? ' · review by ear' : '')
                }
                active={candidate === point}
                className={point.tentative ? 'beat-review' : ''}
                key={point.bpm}
                onClick={() => reset(data, point.bpm, point.phase, point)}
              >
                {tempoLabel(point)}
              </Btn>
            ))}
            {!candidate && (
              <small role="status">
                {main
                  ? 'Manual timing. Select a tempo to restore the detected grid.'
                  : data.varying
                    ? 'Sections differ. Try a local tempo or select a shorter range.'
                    : choices.length
                      ? 'Low confidence. Try a tempo to preview its grid, or tap your own.'
                      : 'No steady pulse found. Tap a tempo or set one below.'}
              </small>
            )}
            {candidate && (
              <small role="status">
                {candidate.tentative
                  ? 'Check by ear'
                  : candidate.grid
                    ? 'Drift ' + candidate.firstBpm + ' → ' + candidate.lastBpm + ' BPM'
                    : 'Steady'}
                {' · ' + candidate.score.toFixed(2) + ' confidence'}
                {!!candidate.sections &&
                  (data.sections ?? 0) > 1 &&
                  ' · ' + candidate.sections + '/' + data.sections + ' sections'}
                {' · ' + candidate.matches} aligned · {Number((candidate.rmsFrames / 48).toFixed(2))} ms RMS
                {candidate.accent > 0.08 && ' · repeated accent'}
              </small>
            )}
          </div>
          {grid.length === 4096 && grid.at(-1)! + (60 * RATE) / tempo < data.stop && (
            <small>Showing the first 4,096 beats. Select a shorter interval to edit later beats.</small>
          )}
          <BeatStrip u={u} c={c} data={data} grid={grid} current={beat} focus={focus} move={move} />
          <div className="flex wrap musical-controls">
            <Btn
              title="Previous transient"
              onClick={() =>
                u.seekVisible(
                  c.start +
                    (data.onsets.filter((o) => c.start + o.frame < u.cursor()).at(-1)?.frame ?? data.start),
                )
              }
            >
              <ChevronLeft />
            </Btn>
            <Btn
              title="Next transient"
              onClick={() =>
                u.seekVisible(
                  c.start + (data.onsets.find((o) => c.start + o.frame > u.cursor())?.frame ?? data.stop),
                )
              }
            >
              <ChevronRight />
            </Btn>
            <Btn title="Slice transients" disabled={locked || !data.onsets.length} onClick={slice}>
              <Scissors />
              Slice
            </Btn>
            <Field label="Suggested tempo">
              <Num
                label="Suggested tempo"
                min={20}
                max={400}
                step={0.01}
                value={tempo}
                onSet={(v) => reset(data, v, first)}
              />
            </Field>
            <Btn title="Half tempo" onClick={() => reset(data, Math.max(20, tempo / 2), first)}>
              Half
            </Btn>
            <Btn title="Double tempo" onClick={() => reset(data, Math.min(400, tempo * 2), first)}>
              Double
            </Btn>
            <Btn
              title="Tap detected tempo"
              onClick={() => {
                const bpm = tap.current.tap(performance.now())
                if (bpm) reset(data, bpm, first)
                else u.alert('Tap again on the next beat.')
              }}
            >
              Tap
            </Btn>
            <Field label="First beat · frames">
              <Num
                label="First beat"
                value={first}
                min={data.start}
                max={data.stop - 1}
                onSet={(value) => reset(data, tempo, value, candidate)}
              />
            </Field>
            <Btn
              title="Use playhead as first beat"
              onClick={() => reset(data, tempo, u.cursor() - c.start, candidate)}
            >
              Use playhead
            </Btn>
            <Btn
              title="Set project BPM"
              onClick={() =>
                u.edit('Apply detected tempo', (s) => {
                  s.tempo[0].bpm = tempo
                  retime(s)
                })
              }
            >
              Set project BPM
            </Btn>
            <Btn title="Mark beat grid" onClick={() => u.edit('Mark beat grid', (s) => markGrid(s, c, grid))}>
              <Flag />
              Mark beat grid
            </Btn>
          </div>
          {candidate?.grid && (
            <small>
              Set project BPM uses a single tempo. Save beat snap points to follow the changing pulse.
            </small>
          )}
          <div className="flex wrap musical-controls">
            <Field label={'Beat of ' + grid.length}>
              <Num
                label="Beat number"
                value={beat + 1}
                min={1}
                max={grid.length}
                onSet={(n) => focus(n - 1)}
              />
            </Field>
            <Field label="Anchor · frames">
              <Num
                label="Beat anchor"
                value={grid[beat]}
                min={data.start}
                max={data.stop - 1}
                onSet={(frame) => move(beat, frame)}
              />
            </Field>
            <Btn
              title="Snap beats to transients"
              disabled={!data.onsets.length}
              onClick={() => {
                const adjusted = snapGrid(grid, data.onsets, tempo)
                setFirst(adjusted[0])
                setGrid(adjusted)
              }}
            >
              Snap beats
            </Btn>
            <Btn title="Reset beat anchors" onClick={() => reset(data, tempo, first, candidate)}>
              Reset
            </Btn>
            <Btn title="Save beat snap points" disabled={locked} onClick={saveGuides}>
              Save beat snap points
            </Btn>
            <Field label="Warp %">
              <Num label="Warp amount" min={0} max={100} value={amount} onSet={setAmount} />
            </Field>
            <Btn
              title="Warp to project tempo"
              disabled={locked || grid.length < 2 || !amount}
              onClick={() => conform(false)}
            >
              Warp to project tempo
            </Btn>
            <Btn
              title="Render elastic beats"
              disabled={locked || !!c.picture || tooWide || grid.length < 2 || !amount}
              onClick={() => conform(true)}
            >
              Render elastic beats
            </Btn>
          </div>
          <small>
            Drag a beat to adjust it. Alt bypasses snapping. Shift-click seeks a transient. Save the grid as
            markers or snap points. Warp changes speed and pitch. Elastic rendering holds pitch and keeps the
            original in history.
            {tooWide &&
              ' For sources over eight channels, bounce the selected pair before elastic rendering.'}
          </small>
          <div className="flex wrap musical-controls">
            <SaveAudioGroove
              u={u}
              name={c.name}
              measure={() => groovePattern(data.onsets, grid, tempo)}
              disabled={!data.onsets.length}
            />
          </div>
          {!!editable.length && (
            <div className="flex wrap musical-controls">
              <select aria-label="Groove destination" value={midi} onChange={(e) => setMidi(e.target.value)}>
                <option value="">Choose MIDI part</option>
                {editable.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} · {clock(p.start)}
                  </option>
                ))}
              </select>
              <label>
                Strength{' '}
                <Num label="Groove strength" min={0} max={100} value={strength} onSet={setStrength} />%
              </label>
              <label>
                Swing <Num label="Groove swing" min={-40} max={40} value={swing} onSet={setSwing} />%
              </label>
              <label>
                Velocity{' '}
                <Num label="Groove velocity" min={0} max={100} value={velocity} onSet={setVelocity} />%
              </label>
              <Btn title="Apply groove" disabled={!midi || !data.onsets.length} onClick={transfer}>
                Apply groove
              </Btn>
            </div>
          )}
        </>
      )}
    </div>
  )
}
export function Beats(props: Props & { c: AudioClip }) {
  return <BeatEditor key={analysisKey(props.c)} {...props} />
}
