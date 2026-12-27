import { memo, useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { Printer, X } from 'lucide-react'
import { Btn, Num, type Props } from '../ui/common'
import { Bar, Prefix } from './Sheet'
import { MeasureScale, printLine } from './geometry'
import type { Score } from './notation'

type Part = { score: Score; first: number; last: number; title: string; name: string }

const System = memo(function System({ score, line }: { score: Score; line: ReturnType<typeof printLine> }) {
  const scales = line.bars.map(
    ({ number, start, end, width }, index) =>
      new MeasureScale(score.segment(number, start, end), width, index === 0),
  )
  return (
    <svg
      className="score-music score-line"
      viewBox={'0 0 ' + line.width + ' ' + score.height}
      role="img"
      aria-label={'Measures ' + line.first + ' to ' + line.bars.at(-1)!.number}
    >
      <Prefix score={score} bar={line.first} width={line.prefix} prepared={scales[0].bar} />
      {line.bars.map(({ number, width, left }, index) => (
        <g key={number} transform={'translate(' + left + ' 0)'}>
          <Bar
            score={score}
            number={number}
            width={width}
            first={number === line.first}
            prepared={scales[index]}
          />
        </g>
      ))}
    </svg>
  )
})

function Prepared({ u, part, close }: Props & { part: Part; close: () => void }) {
  const { score, first, last, title, name } = part
  const [lines, setLines] = useState<ReturnType<typeof printLine>[]>([])
  const next = lines.at(-1)?.nextBar ?? first
  const resume = lines.at(-1)?.nextStart
  useEffect(() => {
    let alive = true
    let frame = 0
    if (next <= last) {
      frame = requestAnimationFrame(() => {
        const batch: ReturnType<typeof printLine>[] = []
        let number = next,
          start = resume
        while (number <= last && batch.length < 8) {
          const line = printLine(score, number, last, 1340, start)
          batch.push(line)
          number = line.nextBar
          start = line.nextStart
        }
        setLines((current) => [...current, ...batch])
      })
    } else {
      window.addEventListener('afterprint', close, { once: true })
      document.fonts
        .load('40px "Bravura"', '\uE050')
        .then(() => {
          if (alive) window.print()
        })
        .catch((error) => {
          if (alive) {
            close()
            u.warn('Could not prepare the score. ' + String(error))
          }
        })
    }
    return () => {
      alive = false
      cancelAnimationFrame(frame)
      window.removeEventListener('afterprint', close)
    }
  }, [close, next, resume, last, score, u])
  return (
    <>
      <small role="status">
        Preparing {next - first} / {last - first + 1} measures
      </small>
      <Btn title="Cancel score printing" onClick={close}>
        <X />
      </Btn>
      {createPortal(
        <section className="score-print" aria-label="Printable score">
          <h1>{title}</h1>
          <p>
            {name} · Measures {first}–{last}
          </p>
          {lines.map((line) => (
            <System key={line.first + '/' + line.bars[0].start} score={score} line={line} />
          ))}
        </section>,
        document.body,
      )}
    </>
  )
}

export function ScorePrint({ u, score }: { score: Score } & Props) {
  const [from, setFrom] = useState(score.first),
    [to, setTo] = useState(score.last)
  const [range, setRange] = useState(false)
  const [part, setPart] = useState<Part>()
  const [close] = useState(() => () => setPart(undefined))
  const start = range ? Math.min(score.last, Math.max(score.first, from)) : score.first
  const end = range ? Math.min(score.last, Math.max(start, to)) : score.last
  if (part) return <Prepared u={u} part={part} close={close} />
  return (
    <>
      <Btn title="Choose score print range" active={range} onClick={() => setRange(!range)}>
        Print range
      </Btn>
      {range && (
        <>
          <label>
            From{' '}
            <Num label="First printed measure" min={score.first} max={end} value={start} onSet={setFrom} />
          </label>
          <label>
            To <Num label="Last printed measure" min={start} max={score.last} value={end} onSet={setTo} />
          </label>
        </>
      )}
      <Btn
        title="Print score"
        onClick={() => setPart({ score, first: start, last: end, title: u.song.name, name: score.clip.name })}
      >
        <Printer />
        Print
      </Btn>
    </>
  )
}
