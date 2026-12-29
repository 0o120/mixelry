import { useRef, useState } from 'react'
import { FileUp } from 'lucide-react'
import { id } from '../domain'
import { RATE } from '../model'
import { Btn, Field, type Props } from '../ui/common'
import { type AdrLine, type AdrClock, validateAdr } from './state'
import { appendLines, frameAt, labelAt, MAX_TABLE_BYTES, readSheet } from './table'
import { parseCode, pictureRates, timebase } from './timecode'

function defaultRate(value?: number) {
  try {
    return timebase(value ?? 24).rate
  } catch {
    return 24
  }
}

type SheetProps = Props & { loaded: (line?: AdrLine) => void; cancel?: () => void; existing?: AdrLine }
export function SheetPanel({ u, loaded, cancel, existing }: SheetProps) {
  const sheet = u.song.adr
  const [rate, setRate] = useState<number>(sheet?.rate ?? defaultRate(u.song.pictureRate))
  const [drop, setDrop] = useState(sheet?.drop ?? false)
  const [origin, setOrigin] = useState(sheet ? labelAt(0, sheet) : '00:00:00:00')
  const [text, setText] = useState('')
  const [error, setError] = useState('')
  const [reading, setReading] = useState(false)
  const [code, setCode] = useState(existing?.code ?? '')
  const [actor, setActor] = useState(existing?.actor ?? '')
  const [character, setCharacter] = useState(existing?.character ?? '')
  const [script, setScript] = useState(existing?.text ?? '')
  const [start, setStart] = useState(existing ? labelAt(existing.start, sheet!) : '')
  const [end, setEnd] = useState(existing ? labelAt(existing.end, sheet!) : '')
  const [manual, setManual] = useState(!!existing)
  const file = useRef<HTMLInputElement>(null)
  const disabled = reading || u.files.readOnly || u.timingLocked || !!u.job
  let clock: AdrClock | undefined,
    clockError = ''
  try {
    clock = { rate, drop, origin: parseCode(origin, rate, drop) }
  } catch (e) {
    clockError = (e as Error).message
  }
  const base = sheet ?? (clock ? { ...clock, lines: [] } : undefined)
  const startLabel = base ? labelAt(u.range?.start ?? u.position, base) : ''
  const endLabel = base ? labelAt(u.range?.end ?? u.position + 2 * RATE, base) : ''
  function save(mode: 'clock' | 'manual' | 'table') {
    if (!clock || !base || disabled) return
    try {
      let result = base,
        first: AdrLine | undefined
      if (mode === 'manual') {
        const line = {
          ...(existing ?? { id: id(), takes: [] }),
          actor: actor.trim() || character.trim(),
          character: character.trim(),
          code: code.trim(),
          text: script,
          start:
            existing && labelAt(existing.start, clock) === start
              ? existing.start
              : frameAt(start || startLabel, clock),
          end:
            existing && labelAt(existing.end, clock) === end ? existing.end : frameAt(end || endLabel, clock),
        }
        if (!line.code || !line.character) throw Error('Enter a line ID and character.')
        if (line.end <= line.start) throw Error('Out must follow in.')
        if (existing?.takes.length && (line.start !== existing.start || line.end !== existing.end))
          throw Error('Keep the original timing of a recorded line.')
        if (existing) {
          if (line.code !== existing.code && base.lines.some((l) => l.code === line.code))
            throw Error('Choose a unique line ID.')
          result = { ...base, lines: base.lines.map((l) => (l.id === line.id ? line : l)) }
        } else result = appendLines(base, { ...clock, lines: [line] })
        first = line
      } else if (mode === 'table') {
        const parsed = readSheet(text, clock)
        result = appendLines(base, parsed)
        first = parsed.lines[0]
      }
      validateAdr({ adr: result }, u.project.assets)
      const before = u.project.head
      u.edit(
        existing ? 'Edit dialogue line' : mode === 'clock' ? 'Set dialogue clock' : 'Add dialogue lines',
        (song) => {
          song.adr = result
        },
      )
      if (before !== u.project.head) loaded(first)
      else setError('The sheet could not be applied. Check the project before retrying.')
    } catch (e) {
      setError((e as Error).message)
    }
  }
  async function read(file: File) {
    setReading(true)
    setError('')
    setText('')
    try {
      if (file.size > MAX_TABLE_BYTES) throw Error('Import up to 4 MiB of UTF-8 CSV or TSV.')
      const decoded = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
      setText(decoded)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setReading(false)
    }
  }
  const mismatch =
    u.song.pictureRate && Math.abs(u.song.pictureRate - timebase(rate).n / timebase(rate).d) > 0.001
  return (
    <section className="adr-intake" aria-label="Dialogue setup">
      <div className="adr-stack">
        <h3>Picture clock</h3>
        <div className="adr-fields">
          <Field label="Timecode rate">
            <select
              aria-label="Timecode rate"
              disabled={disabled || !!sheet}
              value={timebase(rate).rate}
              onChange={(e) => {
                setRate(+e.target.value)
                if (!timebase(+e.target.value).canDrop) {
                  setDrop(false)
                  setOrigin(origin.replace(';', ':'))
                }
              }}
            >
              {pictureRates.map((r) => (
                <option value={r} key={r}>
                  {r} fps
                </option>
              ))}
            </select>
          </Field>
          <Field label="Timecode at zero">
            <input
              aria-label="Timecode at zero"
              className="adr-code"
              disabled={disabled || !!sheet}
              value={origin}
              maxLength={15}
              onChange={(e) => setOrigin(e.target.value)}
            />
          </Field>
        </div>
        <label className="adr-check">
          <input
            type="checkbox"
            aria-label="Drop-frame timecode"
            checked={drop}
            disabled={disabled || !!sheet || !timebase(rate).canDrop}
            onChange={(e) => {
              setDrop(e.target.checked)
              setOrigin(e.target.checked ? origin.replace(/:(\d\d)$/, ';$1') : origin.replace(';', ':'))
            }}
          />
          Drop-frame timecode
        </label>
        {clockError && <p role="alert">{clockError}</p>}
        {!!mismatch && (
          <p className="adr-warn">
            Picture runs at {u.song.pictureRate?.toFixed(3)} fps. Verify this timecode rate before importing.
          </p>
        )}
        <small>
          This clock labels the original 48 kHz timeline. It stays fixed for additional lines and effect
          placements.
        </small>
        {!sheet && (
          <div className="adr-row">
            <Btn title="Set clock for effects" disabled={disabled || !clock} onClick={() => save('clock')}>
              Set clock for effects
            </Btn>
          </div>
        )}
      </div>
      <div className="adr-stack">
        <div className="adr-row">
          {!existing ? (
            <>
              <Btn
                title="Import table"
                active={!manual}
                disabled={reading}
                onClick={() => {
                  setError('')
                  setManual(false)
                }}
              >
                Import table
              </Btn>
              <Btn
                title="Write a line"
                active={manual}
                disabled={reading}
                onClick={() => {
                  setError('')
                  setManual(true)
                }}
              >
                Write a line
              </Btn>
            </>
          ) : (
            <h3>Edit line</h3>
          )}
        </div>
        {manual ? (
          <div className="adr-stack">
            <div className="adr-fields">
              <Field label="Line ID">
                <input
                  aria-label="Line ID"
                  value={code}
                  maxLength={128}
                  onChange={(e) => setCode(e.target.value)}
                />
              </Field>
              <Field label="Actor">
                <input
                  aria-label="Actor"
                  value={actor}
                  maxLength={256}
                  onChange={(e) => setActor(e.target.value)}
                />
              </Field>
              <Field label="Character">
                <input
                  aria-label="Character"
                  value={character}
                  maxLength={256}
                  onChange={(e) => setCharacter(e.target.value)}
                />
              </Field>
            </div>
            <div className="adr-fields">
              <Field label="Line in">
                <input
                  aria-label="Line in"
                  disabled={!!existing?.takes.length}
                  value={start}
                  placeholder={startLabel}
                  maxLength={15}
                  onChange={(e) => setStart(e.target.value)}
                />
              </Field>
              <Field label="Line out">
                <input
                  aria-label="Line out"
                  disabled={!!existing?.takes.length}
                  value={end}
                  placeholder={endLabel}
                  maxLength={15}
                  onChange={(e) => setEnd(e.target.value)}
                />
              </Field>
            </div>
            {existing?.takes.length ? <small>Recorded lines keep their timing.</small> : null}
            <Field label="Line text">
              <textarea
                rows={3}
                aria-label="Line text"
                maxLength={8192}
                value={script}
                onChange={(e) => setScript(e.target.value)}
              />
            </Field>
          </div>
        ) : (
          <>
            <small>
              CSV or tab-separated text with ID, character, text, in and out. Add an actor column to filter
              each performer. Times include frames.
            </small>
            <input
              type="file"
              hidden
              ref={file}
              aria-label="Dialogue table file"
              accept=".csv,.tsv,.txt"
              onChange={(e) => {
                const picked = e.target.files?.[0]
                e.target.value = ''
                if (picked) void read(picked)
              }}
            />
            <div className="adr-row">
              <Btn title="Choose table" disabled={disabled} onClick={() => file.current?.click()}>
                <FileUp />
                Choose table
              </Btn>
              <small>{reading ? 'Reading…' : 'UTF-8 · up to 4 MiB'}</small>
            </div>
            <textarea
              aria-label="Dialogue table"
              value={text}
              rows={6}
              disabled={disabled}
              maxLength={MAX_TABLE_BYTES}
              spellCheck={false}
              placeholder={
                'ID,Actor,Character,Text,In,Out\nL01,Sam,Guide,Ready?,' + startLabel + ',' + endLabel
              }
              onChange={(e) => {
                setText(e.target.value)
                setError('')
              }}
            />
          </>
        )}
        {error && <p role="alert">{error}</p>}
        <div className="adr-row">
          {cancel && (
            <Btn title="Cancel" onClick={cancel}>
              Cancel
            </Btn>
          )}
          <Btn
            className="primary"
            title={existing ? 'Save line' : manual ? 'Add line' : 'Import lines'}
            disabled={disabled || !clock || (!manual && !text.trim())}
            onClick={() => save(manual ? 'manual' : 'table')}
          >
            {existing ? 'Save line' : manual ? 'Add line' : 'Import lines'}
          </Btn>
        </div>
      </div>
    </section>
  )
}
