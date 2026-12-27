import { useEffect, useMemo, useState } from 'react'
import { Activity, AudioLines, Minus, Plus, RotateCcw, Square } from 'lucide-react'
import { clock, findClip } from '../../domain'
import { RATE, type AudioClip } from '../../model'
import { message } from '../../studio'
import { analyze } from '../jobs'
import { region } from '../render'
import { Btn, Field, Num, type Props } from '../../ui/common'
import { auditionPlans, sampledNull } from './audition'
import { lagAt, place, proposal, referenceTime, type Correction } from './mapping'
import { TimingPlot, Overlay } from './Plots'
import type { Alignment, Anchor } from './types'
import './sync.css'

type Selected = Props & { c: AudioClip }
const clips = (u: Props['u']) =>
  u.song.tracks.flatMap((t) =>
    t.clips
      .filter((c): c is AudioClip => c.kind === 'audio' && !!u.sources[c.assetId])
      .map((c) => ({ clip: c, track: t })),
  )
const ms = (frames: number) => ((frames * 1000) / RATE).toFixed(3) + ' ms'
const residual = (value: number) => (value <= -159.99 ? '≤−160 dB' : value.toFixed(1) + ' dB')
const modes = ['a', 'b', 'difference'] as const
const labels = ['Reference A', 'Aligned target B', 'Difference A minus B']

export function Sync({ u, c }: Selected) {
  const candidates = clips(u).filter((item) => item.clip.id !== c.id)
  const [key, setKey] = useState(candidates[0]?.clip.id ?? '')
  const [scope, setScope] = useState(2),
    [rate, setRate] = useState(8000)
  const [report, setReport] = useState<Alignment>()
  const [correction, setCorrection] = useState<Correction>('clock')
  const [level, setLevel] = useState(false),
    [invert, setInvert] = useState(false)
  const [inspect, setInspect] = useState(1),
    [seconds, setSeconds] = useState(3)
  const [anchors, setAnchors] = useState<Anchor[]>([])
  const [selected, setSelected] = useState(0)
  const [trace, setTrace] = useState(false),
    [span, setSpan] = useState(128)
  const [problem, setProblem] = useState('')
  const candidate = candidates.find((item) => item.clip.id === key) ?? candidates[0]
  const ref = candidate?.clip
  const track = findClip(u.song, c.id)?.track
  const sameTrack = track?.id === candidate?.track.id
  const active = u.pairOwner === 'sync'
  const other = !!u.audition && !active
  const center = report?.samples?.[inspect]?.at ?? Math.round((report?.coverage?.end ?? c.length) * 0.5)
  const phase = (!!candidate?.track.polarity !== !!track?.polarity) !== invert
  const gain = level ? (report?.gainDb ?? 0) : 0
  const adjusted =
    !!report &&
    (correction !== (report.anchors?.length ? 'anchors' : 'clock') ||
      (correction === 'anchors' && anchors !== report.anchors))

  useEffect(() => {
    setReport(undefined)
    setProblem('')
    return () => u.endAudition('sync')
  }, [u, c, ref, rate, scope])

  const preview = useMemo(() => {
    if (!report?.match || !ref) return
    try {
      const relation = proposal(report, correction, anchors)
      const next = place(ref, c, relation, u.project.assets[c.assetId], level ? report.gainDb : undefined)
      const plans = auditionPlans(ref, next, phase, gain, center, seconds)
      const checks = (report.checks ?? []).map((p) => ({ ...p, residual: p.lag - lagAt(relation, p.at) }))
      const passing = checks.filter((p) => p.accepted)
      const rms = Math.sqrt(
        passing.reduce((sum, p) => sum + p.residual ** 2, 0) / Math.max(1, passing.length),
      )
      const peak = Math.max(0, ...passing.map((p) => Math.abs(p.residual)))
      return {
        next,
        plans,
        relation,
        checks,
        rms,
        peak,
        trimmed: ref.start + referenceTime(relation, 0) < -1e-7,
      }
    } catch (error) {
      return { error: message(error) }
    }
  }, [report, ref, c, u.project.assets, level, phase, gain, correction, anchors, center, seconds])

  function stop() {
    u.endAudition('sync')
  }
  function reject() {
    stop()
    setReport(undefined)
    setProblem('')
  }
  function compare() {
    if (!ref) return
    reject()
    void u.work('Measure offset and drift', async (job) => {
      const data = await analyze(
        'align',
        { target: region(u, c), ref: region(u, ref), maxLag: scope, analysisRate: rate },
        job,
      )
      job.signal?.throwIfAborted()
      setReport(data)
      setCorrection(data.anchors?.length ? 'anchors' : 'clock')
      const check = data.checks?.filter((p) => p.accepted) ?? []
      setAnchors(
        data.anchors ??
          (check.length >= 2
            ? [check[0], check.at(-1)!].map((p) => ({ at: p.at, lag: lagAt(data, p.at) }))
            : []),
      )
      setSelected(0)
      setInspect(1)
      setLevel(false)
      setTrace(false)
      const needsFlip = data.polarity < 0 !== (!!track?.polarity !== !!candidate?.track.polarity)
      setInvert(needsFlip && (sameTrack || track?.clips.length === 1))
    })
  }
  function listen(mode: (typeof modes)[number]) {
    if (!preview?.plans) return
    const { a, b, gain, range } = preview.plans
    if (active && mode === u.auditionMode) {
      stop()
      return
    }
    void u.run(() => u.auditionPair(a, b, mode, gain, range, 'sync'))
  }
  function focusPoint(idx: number) {
    stop()
    const at = report?.samples?.[idx]?.at
    if (!ref || at === undefined) return
    setInspect(idx)
    const frame = ref.start + at
    u.seekVisible(frame)
    u.zoom(RATE / u.pps)
    u.scroll(frame - u.width * 0.5)
  }
  function apply() {
    if (!preview?.next || !ref || !report?.match) return
    const next = { ...preview.next }
    delete next.group
    stop()
    u.edit('Align recording', (s) => {
      const current = findClip(s, c.id)
      if (!current || current.track.locked) throw Error('Unlock the target track before applying alignment.')
      const { track, clip } = current
      track.clips[track.clips.indexOf(clip)] = next
      if (invert && !sameTrack) track.polarity = !track.polarity
    })
  }
  function atCursor() {
    if (!ref || !preview?.relation || !report?.coverage) return
    const at = u.cursor() - ref.start
    if (
      at < report.coverage.start ||
      at >= report.coverage.end ||
      anchors.some((p) => Math.abs(p.at - at) < 96)
    ) {
      setProblem('Place the cursor inside the common audio, at least 96 frames from existing anchors.')
      return
    }
    const next = { at, lag: lagAt(preview.relation, at) }
    const list = [...anchors, next].sort((a, b) => a.at - b.at)
    stop()
    setProblem('')
    setAnchors(list)
    setSelected(list.indexOf(next))
  }
  function resetAnchors() {
    if (!report) return
    stop()
    const check = report.checks?.filter((p) => p.accepted) ?? []
    setAnchors(
      report.anchors ?? [check[0], check.at(-1)!].map((p) => ({ at: p.at, lag: lagAt(report, p.at) })),
    )
    setSelected(0)
    setProblem('')
  }

  if (!candidates.length)
    return <p className="padded">Add a second related source to measure timing and polarity.</p>
  const sample = report?.samples?.[inspect]
  const count = report?.checks?.filter((p) => p.accepted).length ?? 0
  const rejected = report?.probes.filter((p) => !p.accepted) ?? []
  const canListen = !!globalThis.AudioContext && !other
  return (
    <div className="sync-editor source-sync">
      <div className="stack">
        <h3>
          Target · {c.name}
          {c.reverse ? ' · Reversed' : ''}
        </h3>
        <Field label="Reference clip">
          <select
            aria-label="Reference clip"
            value={ref.id}
            onChange={(e) => {
              reject()
              setKey(e.target.value)
            }}
          >
            {candidates.map((row) => (
              <option key={row.clip.id} value={row.clip.id}>
                {row.track.name} · {row.clip.name} @ {clock(row.clip.start)}
              </option>
            ))}
          </select>
        </Field>
        <div className="sync-search">
          <Field label="Search ± seconds">
            <Num label="Offset search" value={scope} min={0.003} max={8} step={0.01} onSet={setScope} />
          </Field>
          <Field label="Search rate">
            <select aria-label="Search rate" value={rate} onChange={(e) => setRate(+e.target.value)}>
              {[4000, 8000, 12000, 16000, 24000, 48000].map((n) => (
                <option key={n} value={n}>
                  {n / 1000} kHz
                </option>
              ))}
            </select>
          </Field>
        </div>
        <Btn
          title="Measure alignment"
          className="primary"
          disabled={u.capture.busy || !!u.job}
          onClick={compare}
        >
          <AudioLines />
          Measure alignment
        </Btn>
        <small>
          Use two copies of the same performance. Peaks are refined at 48 kHz. Use Beats for other
          performances.
        </small>
        {!!rejected.length && (
          <details>
            <summary>{rejected.length} unconfirmed probes</summary>
            {rejected.map((p) => (
              <div key={p.at}>
                <small>
                  {clock(p.at)} · {p.reason}
                </small>
              </div>
            ))}
          </details>
        )}
      </div>

      {!report ? (
        <div className="sync-empty">
          <Activity />
          <strong>Compare timing before moving audio</strong>
          <p>
            Measure offset, clock drift and polarity. Check the start, middle and end, then audition the
            isolated recordings and their difference.
          </p>
        </div>
      ) : !report.match ? (
        <div className="sync-empty" role="status">
          <strong>Original timing retained</strong>
          <p>{report.reason}</p>
          <Btn title="Reject alignment" onClick={reject}>
            Clear measurement
          </Btn>
        </div>
      ) : (
        <>
          <div className="stack sync-review">
            <div className="between wrap">
              <strong>{report.reason}</strong>
              <small>{count} verification windows</small>
            </div>
            <div className="analysis-values">
              <span>
                Target lag <b>{report.offset.toFixed(2)} fr</b>
              </span>
              <span>
                {report.anchors ? 'Mean drift' : 'Clock'} <b>{(report.slope * 1e6).toFixed(1)} ppm</b>
              </span>
              <span>
                Polarity <b>{report.polarity < 0 ? 'Opposite' : 'Same'}</b>
              </span>
              <span>
                |r| <b>{report.score.toFixed(3)}</b>
              </span>
            </div>
            {preview?.checks && (
              <>
                <div className="sync-metrics">
                  <div className="analysis-values">
                    <span>
                      RMS error <b>{preview.rms.toFixed(3)} fr</b>
                    </span>
                    <span>
                      Peak <b>{preview.peak.toFixed(3)} fr</b>
                    </span>
                    {!adjusted && (
                      <span
                        title={
                          'Measured over ' +
                          report.inspectedFrames +
                          ' dry stereo frames with the current level and polarity settings.'
                        }
                      >
                        Sampled null <b>{residual(sampledNull(report, phase, level))}</b>
                      </span>
                    )}
                  </div>
                  {!adjusted && sample && (
                    <Btn title="Show matched waveforms" active={trace} onClick={() => setTrace(!trace)}>
                      {trace ? 'Timing' : 'Waves'}
                    </Btn>
                  )}
                </div>
                {trace && !adjusted && sample ? (
                  <Overlay sample={sample} gain={(phase ? -1 : 1) * 10 ** (gain / 20)} span={span} />
                ) : (
                  <TimingPlot checks={preview.checks} />
                )}
                <div className="flex wrap sync-probes">
                  {report.samples?.map((p, i) => (
                    <Btn
                      title={['Inspect start', 'Inspect middle', 'Inspect end'][i]}
                      key={p.at}
                      active={inspect === i}
                      onClick={() => focusPoint(i)}
                    >
                      {['Start', 'Middle', 'End'][i]} · {ms(lagAt(preview.relation, p.at))}
                    </Btn>
                  ))}
                  {trace && !adjusted && (
                    <select
                      aria-label="Aligned waveform span"
                      value={span}
                      onChange={(e) => setSpan(+e.target.value)}
                    >
                      {[32, 64, 128, 256, 512].map((size) => (
                        <option key={size} value={size}>
                          {size} samples
                        </option>
                      ))}
                    </select>
                  )}
                </div>
                {canListen ? (
                  <div className="flex wrap sync-audition">
                    <span>Dry pair</span>
                    {modes.map((mode, i) => (
                      <Btn
                        title={labels[i]}
                        active={active && u.auditionMode === mode}
                        key={mode}
                        onClick={() => listen(mode)}
                      >
                        {['A', 'B', 'A−B'][i]}
                      </Btn>
                    ))}
                    {active && (
                      <Btn title="Stop alignment audition" onClick={stop}>
                        <Square />
                      </Btn>
                    )}
                    <select
                      aria-label="Audition duration"
                      value={seconds}
                      onChange={(e) => {
                        stop()
                        setSeconds(+e.target.value)
                      }}
                    >
                      {[1, 3, 6, 12].map((n) => (
                        <option key={n} value={n}>
                          {n} s
                        </option>
                      ))}
                    </select>
                    <small>−6 dB monitor pad</small>
                  </div>
                ) : (
                  <small>
                    {other
                      ? 'End the current comparison before auditioning.'
                      : 'Playback unavailable here. Use the timing graph and sample overlay.'}
                  </small>
                )}
                {adjusted && (
                  <small>
                    Modified timing. Errors use the stored verification positions. Audition the difference
                    before applying.
                  </small>
                )}
              </>
            )}
            {preview?.error && (
              <p role="alert" className="hot">
                {preview.error}
              </p>
            )}
            {problem && (
              <p role="alert" className="hot">
                {problem}
              </p>
            )}
          </div>

          <div className="stack sync-apply">
            <Field label="Correction">
              <select
                aria-label="Timing correction"
                value={correction}
                onChange={(e) => {
                  stop()
                  setCorrection(e.target.value as Correction)
                  setProblem('')
                }}
              >
                <option value="shift">Position only</option>
                <option value="clock">Position and clock drift</option>
                <option value="anchors">Local anchors · {anchors.length}</option>
              </select>
            </Field>
            <label>
              <input
                type="checkbox"
                checked={level}
                onChange={(e) => {
                  stop()
                  setLevel(e.target.checked)
                }}
              />
              Match level · {report.gainDb.toFixed(2)} dB
            </label>
            <label>
              <input
                type="checkbox"
                checked={invert}
                onChange={(e) => {
                  stop()
                  setInvert(e.target.checked)
                }}
              />
              {sameTrack ? 'Invert B for preview only' : 'Invert target track'}
            </label>
            {sameTrack ? (
              <small>Both clips share a track. Separate them to apply relative polarity.</small>
            ) : (
              track &&
              track.clips.length > 1 && <small>Track inversion affects all {track.clips.length} clips.</small>
            )}
            {correction === 'anchors' && anchors[selected] && (
              <details>
                <summary>Edit timing anchors</summary>
                <div className="stack">
                  <select
                    aria-label="Timing anchor"
                    value={selected}
                    onChange={(e) => setSelected(+e.target.value)}
                  >
                    {anchors.map((p, i) => (
                      <option key={p.at} value={i}>
                        {i + 1} · {clock(p.at)}
                      </option>
                    ))}
                  </select>
                  <Field label="Target lag in frames">
                    <Num
                      label="Anchor lag"
                      value={anchors[selected].lag}
                      min={-1e9}
                      max={1e9}
                      step={0.01}
                      digits={5}
                      onSet={(value) => {
                        stop()
                        setAnchors(anchors.map((p, i) => (i === selected ? { ...p, lag: value } : p)))
                        setProblem('')
                      }}
                    />
                  </Field>
                  <div className="flex">
                    <Btn title="Add anchor at playhead" onClick={atCursor}>
                      <Plus />
                    </Btn>
                    <Btn
                      title="Remove timing anchor"
                      disabled={anchors.length <= 2}
                      onClick={() => {
                        stop()
                        setAnchors(anchors.filter((_, i) => i !== selected))
                        setSelected(Math.max(0, selected - 1))
                      }}
                    >
                      <Minus />
                    </Btn>
                    <Btn title="Reset timing anchors" onClick={resetAnchors}>
                      <RotateCcw />
                    </Btn>
                  </div>
                </div>
              </details>
            )}
            {preview?.next && (
              <small>
                Starts at frame {preview.next.start.toLocaleString()}.{' '}
                {preview.trimmed ? 'Lead-in trimmed before zero. ' : ''}
                {c.group ? 'This clip will unlink. ' : ''}
                {c.startTick !== undefined ? 'Timing becomes absolute. ' : ''}Original retained.
              </small>
            )}
            {track?.locked && <small>Unlock the target track to apply.</small>}
            <div className="sync-buttons">
              <Btn
                title="Apply alignment"
                className="primary"
                disabled={!preview?.next || !!track?.locked || other || u.files.readOnly}
                onClick={apply}
              >
                Apply alignment
              </Btn>
              <Btn title="Reject alignment" onClick={reject}>
                Reject
              </Btn>
            </div>
          </div>
        </>
      )}
    </div>
  )
}
