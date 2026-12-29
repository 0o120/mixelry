import { useState } from 'react'
import { ChevronLeft, ChevronRight, Plus, Trash2, Undo2, Redo2 } from 'lucide-react'
import { clamp } from '../../domain'
import { Btn, Field, Num } from '../../ui/common'
import { alignment, type Report } from './align'
import type { Observation } from './analysis'
import { maxAnchors, type Follower, type Source, type Anchor } from './state'
import { PlacementFields, seconds, signed } from './Voices'

function outline(data: Observation, y: number) {
  let peak = 1e-6
  for (const x of data.peaks) peak = Math.max(peak, x)
  let path = ''
  for (let i = 0; i < data.peaks.length; i += 2) {
    const magnitude = Math.max(data.peaks[i], data.peaks[i + 1] ?? 0)
    const h = 40 * Math.sqrt(magnitude / peak)
    path += 'M' + i + ' ' + (y - h).toFixed(1) + 'v' + (2 * h).toFixed(1)
  }
  return path
}
function lane(data: Observation, mid: number, color: string) {
  return (
    <>
      <path d={'M0 ' + mid + ' h1200'} stroke="#434c60" />
      <path d={outline(data, mid)} stroke={color} strokeWidth={2} />
      {data.syllables.map((s, i) => (
        <path
          key={i}
          d={'M' + (1200 * s.at) / data.pitch.stop + ' ' + (mid - 48) + 'v96'}
          stroke={color}
          strokeOpacity={0.57}
          strokeWidth={1.5}
          vectorEffect="non-scaling-stroke"
        />
      ))}
    </>
  )
}
type Props = {
  lead: Source
  take: Source
  guide: Observation
  source: Observation
  report: Report
  voice: Follower
  edit: (patch: Partial<Follower>) => void
}
export function Alignment({ lead, take, guide, source, report, voice, edit }: Props) {
  const items = voice.anchors
  const [index, set] = useState(0)
  const [undo, setUndo] = useState<Anchor[][]>([])
  const [redo, setRedo] = useState<Anchor[][]>([])
  const [manual, mark] = useState<Anchor>({
    lead: guide.syllables[0]?.at ?? 0,
    take: source.syllables[0]?.at ?? 0,
  })
  const first = Math.floor(Math.min(index, Math.max(0, items.length - 1)) / 5) * 5
  function change(anchors: Anchor[], position: number) {
    setUndo([...undo.slice(-63), items])
    setRedo([])
    set(Math.max(0, position))
    edit({ anchors })
  }
  function step(backward: boolean) {
    const anchors = (backward ? undo : redo).at(-1)
    if (!anchors) return
    if (backward) {
      setUndo(undo.slice(0, -1))
      setRedo([...redo, items])
    } else {
      setUndo([...undo, items])
      setRedo(redo.slice(0, -1))
    }
    set(clamp(index, 0, Math.max(0, anchors.length - 1)))
    edit({ anchors })
  }
  function add() {
    const next = [...items, manual].sort((a, b) => a.lead - b.lead)
    change(next, next.indexOf(manual))
    mark({
      lead: guide.syllables.find((e) => e.at > manual.lead)?.at ?? manual.lead,
      take: source.syllables.find((e) => e.at > manual.take)?.at ?? manual.take,
    })
  }
  function replace(i: number, patch: Partial<Anchor>) {
    const next = items.slice()
    next[i] = { ...next[i], ...patch }
    change(next, i)
  }
  let warning = '',
    details = ''
  try {
    const plan = alignment(lead, take, voice)
    details = 'Output starts at ' + seconds(plan.start) + ' · ' + seconds(plan.length) + ' long'
  } catch (e) {
    warning = (e as Error).message
  }
  return (
    <section className="bv-align" aria-label="Performance alignment">
      <div className="bv-stack bv-card">
        <div className="bv-between">
          <h3>{report.accepted ? 'Matching phrase' : 'Manual alignment required'}</h3>
          {report.accepted && <b className="bv-green">{Math.round(100 * report.score)}% match score</b>}
        </div>
        <small>
          {guide.syllables.length} lead attacks · {source.syllables.length} take attacks
          {report.accepted && ' · ' + Math.round(100 * report.coverage) + '% coverage'}
        </small>
        {report.accepted ? (
          <Btn
            title="Use matched anchors"
            onClick={() =>
              change(
                report.matches.map(({ lead, take }) => ({ lead, take })),
                0,
              )
            }
          >
            Use matched anchors
          </Btn>
        ) : (
          <p className="bv-gold" role="status">
            {report.reason} Mark corresponding points yourself to continue.
          </p>
        )}
        <Field label="Alignment strength (%)">
          <Num
            label="Alignment strength (%)"
            min={0}
            max={100}
            value={voice.strength}
            onSet={(strength) => edit({ strength })}
          />
        </Field>
        <PlacementFields voice={voice} change={edit} />
        <div className="bv-between">
          <h3>Manual pair</h3>
          <div className="bv-row">
            <Btn title="Undo anchor edit" disabled={!undo.length} onClick={() => step(true)}>
              <Undo2 />
            </Btn>
            <Btn title="Redo anchor edit" disabled={!redo.length} onClick={() => step(false)}>
              <Redo2 />
            </Btn>
          </div>
        </div>
        <small>
          Click an attack on each waveform or enter clip-local times. Add at least two pairs in the same
          order, 30 ms or more apart.
        </small>
        <div className="bv-fields">
          <Field label="Lead point (ms)">
            <Num
              label="Lead point (ms)"
              min={0}
              max={(lead.length - 1) / 48}
              step={0.01}
              digits={3}
              value={manual.lead / 48}
              onSet={(n) => mark({ ...manual, lead: Math.round(n * 48) })}
            />
          </Field>
          <Field label="Take point (ms)">
            <Num
              label="Take point (ms)"
              min={0}
              max={(take.length - 1) / 48}
              step={0.01}
              digits={3}
              value={manual.take / 48}
              onSet={(n) => mark({ ...manual, take: Math.round(n * 48) })}
            />
          </Field>
        </div>
        <div className="bv-row">
          <Btn
            title="Add anchor"
            disabled={
              items.length >= maxAnchors ||
              items.some((p) => p.lead === manual.lead || p.take === manual.take)
            }
            onClick={add}
          >
            <Plus />
            Add anchor
          </Btn>
          <Btn title="Clear anchors" disabled={!items.length} onClick={() => change([], 0)}>
            Clear anchors
          </Btn>
        </div>
        {warning ? (
          <small className="bv-gold">{warning}</small>
        ) : (
          <small className="bv-green">{details}</small>
        )}
      </div>
      <div className="bv-stack">
        <div className="bv-between">
          <h3>Review timing · {items.length} anchors</h3>
          <small>
            {report.accepted && !items.length
              ? 'Suggested pairs shown in gray'
              : 'Each row is one clip duration'}
          </small>
        </div>
        <div className="bv-maps">
          <span className="bv-blue">Lead · {seconds(lead.length)}</span>
          <svg
            viewBox="0 0 1200 240"
            className="bv-wave"
            role="img"
            aria-label="Lead and backing attack positions"
            preserveAspectRatio="none"
            onPointerDown={(e) => {
              const r = e.currentTarget.getBoundingClientRect()
              const isLead = e.clientY - r.top < r.height / 2
              const n = (isLead ? lead : take).length
              const v = clamp(Math.round(((e.clientX - r.left) * n) / r.width), 0, n - 1)
              const hit = (isLead ? guide : source).syllables.find(
                (s) => Math.abs(s.at - v) < (n * 5) / r.width,
              )
              const value = hit?.at ?? v
              mark(isLead ? { ...manual, lead: value } : { ...manual, take: value })
            }}
          >
            {lane(guide, 51, '#8ebef5')}
            {lane(source, 189, '#b9ed83')}
            {(items.length ? items : report.accepted ? report.matches : []).map((p, i) => (
              <path
                key={i}
                d={
                  'M' + (p.lead * 1200) / lead.length + ' 3V94 L' + (p.take * 1200) / take.length + ' 146V237'
                }
                stroke={!items.length ? '#6a7480' : i === index ? '#ffdf90' : '#d3dce6'}
                strokeWidth={i === index && items.length ? 2 : 1}
                fill="none"
                vectorEffect="non-scaling-stroke"
              />
            ))}
            <path
              d={
                'M' +
                (manual.lead * 1200) / lead.length +
                ' 2v98M' +
                (manual.take * 1200) / take.length +
                ' 140v98'
              }
              stroke="#ffb673"
              strokeDasharray="6 3"
              strokeWidth={1.5}
              vectorEffect="non-scaling-stroke"
            />
          </svg>
          <span className="bv-green">Take · {seconds(take.length)}</span>
        </div>
        {!!items.length && (
          <div className="bv-anchor-table">
            <div>
              <span>Lead ms</span>
              <span>Take ms</span>
              <span>Change</span>
              <span>Score</span>
              <span />
            </div>
            {items.slice(first, first + 5).map((p, n) => {
              const i = first + n
              const match = report.matches.find((v) => v.lead === p.lead && v.take === p.take)
              const delta =
                ((lead.start + p.lead - take.start - p.take) * voice.strength) / 100 / 48 + voice.delayMs
              return (
                <div key={i} data-active={i === index} onFocus={() => set(i)}>
                  <Num
                    label={'Lead anchor ' + (i + 1) + ' (ms)'}
                    value={p.lead / 48}
                    min={0}
                    max={(lead.length - 1) / 48}
                    step={0.01}
                    digits={3}
                    onSet={(n) => replace(i, { lead: Math.round(n * 48) })}
                  />
                  <Num
                    label={'Take anchor ' + (i + 1) + ' (ms)'}
                    value={p.take / 48}
                    min={0}
                    max={(take.length - 1) / 48}
                    step={0.01}
                    digits={3}
                    onSet={(n) => replace(i, { take: Math.round(n * 48) })}
                  />
                  <span>{signed(Math.round(delta * 10) / 10)} ms</span>
                  <span>{match && report.accepted ? Math.round(100 * match.score) + '%' : 'Manual'}</span>
                  <Btn
                    title={'Remove anchor ' + (i + 1)}
                    onClick={() =>
                      change(
                        items.filter((_, j) => j !== i),
                        i - 1,
                      )
                    }
                  >
                    <Trash2 />
                  </Btn>
                </div>
              )
            })}
          </div>
        )}
        {items.length > 5 && (
          <div className="bv-row">
            <Btn title="Previous anchors" disabled={!first} onClick={() => set(first - 5)}>
              <ChevronLeft />
            </Btn>
            <small>
              {first + 1}–{Math.min(first + 5, items.length)} of {items.length}
            </small>
            <Btn title="Next anchors" disabled={first + 5 >= items.length} onClick={() => set(first + 5)}>
              <ChevronRight />
            </Btn>
          </div>
        )}
        <small>
          Review each pair before rendering. Pitch is preserved. Match scores describe timing and vocal
          texture, not words.
        </small>
      </div>
    </section>
  )
}
