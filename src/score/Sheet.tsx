import type { PointerEvent as ReactPointerEvent } from 'react'
import type { Meter } from '../model'
import { type Score, type Symbol, type Head, type Voice, type Measure } from './notation'
import { flags, headWidth, MeasureScale, meterDigits, rhythm, type StaffEvent } from './geometry'
import { cancellations, type Clef, type Key, signatureSteps, stepY } from './signature'

export type Actions = {
  selected: Set<string>
  focus?: string
  technique?: (id: string) => string | undefined
  choose: (id: string, extend: boolean) => void
  start: (event: ReactPointerEvent, head: Head) => void
}
const glyph = (code: number) => String.fromCodePoint(code)
const signs: Record<number, string> = { [-1]: '\uE260', 0: '\uE261', 1: '\uE262' }
const restGlyphs = [0xe4e3, 0xe4e4, 0xe4e5, 0xe4e6, 0xe4e7, 0xe4e8, 0xe4e9]
const label = (n: number) => [...String(n)].map((c) => glyph(0xe080 + Number(c))).join('')

function StaffLines({ width }: { width: number }) {
  return (
    <g className="score-lines">
      {[0, 10, 20, 30, 40].map((y) => (
        <line key={y} x1={0} x2={width} y1={y} y2={y} />
      ))}
    </g>
  )
}

function Time({ x, meter }: { x: number; meter: Meter }) {
  return (
    <g className="score-signature" textAnchor="middle">
      <text x={x} y={10}>
        {label(meter.beats)}
      </text>
      <text x={x} y={30}>
        {label(meter.unit)}
      </text>
    </g>
  )
}

function KeyMarks({
  clef,
  change,
  x,
  compact = 1,
  previous = 0,
}: {
  clef: Clef
  change: Key
  x: number
  compact?: number
  previous?: number
}) {
  const sign = signs[Math.sign(change.fifths)]
  const cancel = cancellations(previous, change.fifths)
  return (
    <g className="score-signature" transform={'translate(' + x + ' 0) scale(' + compact + ' 1)'}>
      {cancel > 0 &&
        signatureSteps(clef, previous)
          .slice(-cancel)
          .map((step, i) => (
            <text key={'cancel-' + i} x={i * 11} y={step * 5}>
              {signs[0]}
            </text>
          ))}
      {signatureSteps(clef, change.fifths).map((step, i) => (
        <text key={i} x={(cancel + i) * 11} y={step * 5}>
          {sign}
        </text>
      ))}
    </g>
  )
}

export function Prefix({
  score,
  bar,
  width,
  prepared,
}: {
  score: Score
  bar: number
  width: number
  prepared?: Pick<Measure, 'key' | 'meter'>
}) {
  const signature = prepared ?? score.get(bar)
  const last = score.staves.at(-1)!
  return (
    <g data-score-key={signature.key.fifths}>
      {score.staves.map((staff) => (
        <g key={staff.clef} transform={'translate(0 ' + staff.top + ')'}>
          <StaffLines width={width} />
          <text className="score-clef" x={9} y={staff.clef === 'treble' ? 30 : 10}>
            {staff.clef === 'treble' ? '\uE050' : '\uE062'}
          </text>
          <KeyMarks x={43} change={signature.key} clef={staff.clef} />
          <Time
            x={width - 14 - (meterDigits(signature.meter.beats, signature.meter.unit) - 1) * 8}
            meter={signature.meter}
          />
        </g>
      ))}
      <line className="score-barline" x1={0} x2={0} y1={score.staves[0].top} y2={last.top + 40} />
    </g>
  )
}

function Rest({ x, symbol, shift }: { x: number; symbol: Symbol; shift: number }) {
  const y = (symbol.denominator === 1 ? 10 : 20) + shift
  return (
    <g className="score-rest">
      <text textAnchor="middle" x={x} y={y}>
        {glyph(restGlyphs[Math.log2(symbol.denominator)])}
      </text>
      {symbol.dotted && (
        <text x={x + 9} y={15 + shift}>
          {'\uE1E7'}
        </text>
      )}
    </g>
  )
}

function Curve({ start, end, y, up }: { start: number; end: number; y: number; up: boolean }) {
  if (end <= start + 2) return null
  const space = end - start,
    direction = up ? 1 : -1
  const height = Math.min(13, Math.max(4, space * 0.18)) * direction
  const tip = y + direction * 5
  return (
    <path
      className="score-tie"
      d={
        'M' +
        start +
        ' ' +
        tip +
        ' q' +
        space / 2 +
        ' ' +
        height +
        ' ' +
        space +
        ' 0 q' +
        -space / 2 +
        ' ' +
        (height + 2.65 * direction) +
        ' ' +
        -space +
        ' 0'
      }
    />
  )
}

function ledger(y: number) {
  const lines: number[] = []
  if (y < 0) for (let line = -10; line >= y; line -= 10) lines.push(line)
  if (y > 40) for (let line = 50; line <= y; line += 10) lines.push(line)
  return lines
}

function Chord({
  event,
  clef,
  scale,
  actions,
}: {
  event: StaffEvent
  clef: Clef
  scale: MeasureScale
  actions?: Actions
}) {
  const { symbol, x, stem } = event
  const up = stem?.up ?? true
  const width = headWidth(symbol.denominator)
  const notehead = glyph(symbol.denominator === 1 ? 0xe0a2 : symbol.denominator === 2 ? 0xe0a3 : 0xe0a4)
  const flagCount = flags(symbol)
  const flag = flagCount > 0 ? glyph(0xe240 + 2 * (flagCount - 1) + (up ? 0 : 1)) : ''
  const lines = new Map<number, { from: number; to: number }>()
  for (const [i, head] of symbol.heads.entries()) {
    const at = x + event.placement.heads[i].dx
    for (const line of ledger(stepY(clef, head.step))) {
      const extent = lines.get(line) ?? { from: Infinity, to: -Infinity }
      extent.from = Math.min(extent.from, at - width / 2 - 4)
      extent.to = Math.max(extent.to, at + width / 2 + 4)
      lines.set(line, extent)
    }
  }
  return (
    <g>
      {[...lines].map(([y, line]) => (
        <line key={y} className="score-ledger" x1={line.from} x2={line.to} y1={y} y2={y} />
      ))}
      {stem && <line className="score-stem" x1={stem.x} x2={stem.x} y1={stem.from} y2={stem.to} />}
      {stem && !stem.beamed && flag && (
        <text className="score-flag" x={stem.x - 0.5} y={stem.to}>
          {flag}
        </text>
      )}
      {symbol.heads.map((head, index) => {
        const y = stepY(clef, head.step)
        const place = event.placement.heads[index]
        const at = x + place.dx
        const nextX =
          symbol.end >= scale.bar.end - 1e-6
            ? scale.width - 1
            : scale.x(symbol.end) + (scale.ink.anchors.get(symbol.end)?.get(head.id) ?? 0) - 7
        const active =
          head.unisons?.find((id) => id === actions?.focus) ??
          head.unisons?.find((id) => actions?.selected.has(id)) ??
          head.id
        const chosen = actions?.selected.has(active)
        const technique = actions?.technique?.(active)
        const description =
          head.name +
          ', measure ' +
          scale.bar.number +
          (symbol.from ? ', tied continuation' : '') +
          (head.unisons ? ', ' + head.unisons.length + ' unison notes' : '')
        return (
          <g
            key={head.id}
            className={'score-head' + (chosen ? ' chosen' : '')}
            role={actions ? 'button' : undefined}
            aria-label={actions ? description : undefined}
            aria-description={technique ? 'Technique ' + technique : undefined}
            aria-pressed={chosen}
            aria-keyshortcuts={actions ? 'Enter Space Shift+Enter Control+Enter Meta+Enter' : undefined}
            tabIndex={actions ? (actions.focus === active && !symbol.from ? 0 : -1) : undefined}
            onPointerDown={actions ? (e) => actions.start(e, { ...head, id: active }) : undefined}
            onKeyDown={
              actions
                ? (e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      e.stopPropagation()
                      actions.choose(active, e.shiftKey || e.ctrlKey || e.metaKey)
                    }
                  }
                : undefined
            }
            onClick={
              actions
                ? (e) => {
                    if (!e.detail) actions.choose(active, e.shiftKey || e.ctrlKey || e.metaKey)
                  }
                : undefined
            }
          >
            {actions && <title>{description + (technique ? ' · ' + technique : '')}</title>}
            {chosen && <ellipse className="score-halo" cx={at} cy={y} rx={11} ry={8.5} />}
            {head.accidental !== undefined && place.accidentalX !== undefined && (
              <text className="score-accidental" x={x + place.accidentalX} y={y}>
                {signs[head.accidental]}
              </text>
            )}
            <text className="score-notehead" x={at - width / 2} y={y}>
              {notehead}
            </text>
            {symbol.dotted && place.dotX !== undefined && (
              <text className="score-dot" x={x + place.dotX} y={place.dotY}>
                {'\uE1E7'}
              </text>
            )}
            {symbol.to && <Curve start={at + 5} end={nextX} y={y} up={place.tieBelow} />}
            {symbol.from && symbol.start === scale.bar.start && (
              <Curve start={1} end={at - 5} y={y} up={place.tieBelow} />
            )}
            {actions && <rect x={at - 9} y={y - 7} width={18} height={14} className="score-hit" />}
          </g>
        )
      })}
    </g>
  )
}

function VoicePart({
  part,
  clef,
  scale,
  index,
  total,
  actions,
}: {
  part: Voice
  clef: Clef
  scale: MeasureScale
  index: number
  total: number
  actions?: Actions
}) {
  const { items, beams, tuplets } = rhythm(part.events, clef, scale, index, total)
  return (
    <g>
      {items.map((item, i) =>
        item.placement.hidden ? null : item.symbol.rest ? (
          <Rest key={i} x={item.x} symbol={item.symbol} shift={item.placement.restShift} />
        ) : (
          <Chord key={i} event={item} clef={clef} scale={scale} actions={actions} />
        ),
      )}
      {beams.map((beam, i) => (
        <rect
          key={i}
          className="score-beam"
          x={Math.min(beam.x1, beam.x2) - 0.55}
          width={Math.abs(beam.x2 - beam.x1) + 1.1}
          y={beam.y - 2}
          height={4}
        />
      ))}
      {tuplets.map(({ start: time, end, y }) => {
        const x1 = scale.x(time) - 5,
          x2 = scale.x(end) - 9
        const center = (x1 + x2) / 2
        const bottom = y + (y < 0 ? 4 : -4)
        return (
          <g key={time}>
            <path
              className="score-tuplet"
              d={
                'M' +
                x1 +
                ' ' +
                bottom +
                ' V' +
                y +
                ' H' +
                (center - 8) +
                ' M' +
                (center + 8) +
                ' ' +
                y +
                ' H' +
                x2 +
                ' V' +
                bottom
              }
            />
            <text className="score-tuplet-num" textAnchor="middle" x={center} y={y + 4}>
              {'\uE883'}
            </text>
          </g>
        )
      })}
    </g>
  )
}

/** One label per onset, including independent unisons. Tied fragments
 * do not trigger or print a second technique. */
function Techniques({
  score,
  scale,
  index,
  y,
}: {
  score: Score
  scale: MeasureScale
  index: number
  y: number
}) {
  const names = new Map<number, Set<string>>()
  for (const voice of scale.bar.voices[index])
    for (const e of voice.events) {
      if (e.rest || e.from) continue
      for (const head of e.heads)
        for (const id of head.unisons ?? [head.id]) {
          const name = score.note(id)?.technique
          if (!name) continue
          const group = names.get(e.start) ?? new Set<string>()
          group.add(name)
          names.set(e.start, group)
        }
    }
  const marks = [...names].sort((a, b) => a[0] - b[0])
  return (
    <>
      {marks.map(([tick, names], i) => {
        const x = Math.max(4, scale.x(tick) - 5)
        const right = i + 1 < marks.length ? scale.x(marks[i + 1][0]) - 9 : scale.width - 6
        const space = Math.max(1, Math.floor((right - x) / 6.6))
        const label = [...names].join(' / ')
        const text = Array.from(label)
        return (
          <text className="score-technique" x={x} y={y} key={tick} aria-label={label}>
            {text.length <= space ? label : text.slice(0, space - 1).join('') + '…'}
          </text>
        )
      })}
    </>
  )
}

/** Shared score and print engraving. No editing affordances are included
 * when the renderer is invoked without the optional action handlers. */
export function Bar({
  score,
  number,
  width,
  first = false,
  actions,
  prepared,
}: {
  score: Score
  number: number
  width: number
  first?: boolean
  actions?: Actions
  prepared?: MeasureScale
}) {
  const scale = prepared ?? new MeasureScale(score.get(number), width, first)
  const bar = scale.bar
  width = scale.width
  const x = width - 0.5,
    last = number === score.last && !bar.continues
  const top = score.staves[0].top,
    bottom = score.staves.at(-1)!.top + 40
  return (
    <g
      className="score-measure"
      aria-label={'Measure ' + number + (bar.continuation ? ' continued' : '')}
      role="group"
    >
      <text className="score-bar-number" x={6} y={17}>
        {number}
        {bar.continuation ? ' continued' : ''}
      </text>
      {score.staves.map((s, i) =>
        s.annotationY === undefined ? null : (
          <Techniques key={s.clef} score={score} scale={scale} index={i} y={s.annotationY} />
        ),
      )}
      {score.staves.map((staff, i) => (
        <g key={staff.clef} transform={'translate(0 ' + staff.top + ')'}>
          <StaffLines width={width} />
          {scale.gaps.map((gap, j) =>
            gap.meter ? (
              <Time key={j} x={gap.x + gap.width / 2} meter={bar.meter} />
            ) : gap.key ? (
              <KeyMarks
                key={j}
                x={gap.x}
                change={gap.key}
                previous={gap.key.previous}
                clef={staff.clef}
                compact={Math.min(
                  1,
                  gap.width /
                    (10 + 11 * (Math.abs(gap.key.fifths) + cancellations(gap.key.previous, gap.key.fifths))),
                )}
              />
            ) : null,
          )}
          {bar.voices[i].map((part, index) => (
            <VoicePart
              key={part.number}
              part={part}
              scale={scale}
              clef={staff.clef}
              index={index}
              total={bar.voices[i].length}
              actions={actions}
            />
          ))}
        </g>
      ))}
      {!bar.continues && (
        <line className="score-barline" x1={last ? x - 6 : x} x2={last ? x - 6 : x} y1={top} y2={bottom} />
      )}
      {last && <line className="score-end" x1={x - 1.2} x2={x - 1.2} y1={top} y2={bottom} />}
    </g>
  )
}
