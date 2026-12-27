import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react'
import { Check, Download, Headphones, KeyboardMusic, Plus, Square } from 'lucide-react'
import { drumPads } from '../engine/instruments'
import type { Preview } from '../library'
import { mediaTask } from '../media'
import { download } from '../session'
import { Btn, Num, type Props } from '../ui/common'
import {
  banks,
  infoFor,
  packFor,
  sampleCount,
  strikeFor,
  totalHits,
  layerBreak,
  type Bank,
  type BankInfo,
  type Hit,
} from './banks'
import { bankIds, type KitKey } from './drum-map'
import { removeKit } from './catalog'
import { prepareKit } from './kit-client'
import { installBank } from './install-bank'
import './drum-kits.css'

type CatalogProps = Props & {
  preview: Preview
  db: number
  adjust: (db: number) => void
  show: (id: string) => void
}
const message = (error: unknown) =>
  error instanceof Error ? error.message : 'Could not prepare this percussion kit.'
const loudness = (v: number) => (20 * Math.log10(v)).toFixed(1) + ' dBFS'
const mib = (bytes: number) => (bytes / 1048576).toFixed(1) + ' MiB'

/** Show the actual velocity layer with expanded attack time so a short
 * transient remains visible beside a much longer acoustic tail. */
function Trace({ hit }: { hit: Hit }) {
  const path = useMemo(() => {
    const data = hit.file.pcm.channels
    const length = data[0].length
    let d = ''
    for (let j = 0; j < 88; j++) {
      const a = Math.floor(length * (j / 88) ** 1.75)
      const b = Math.ceil(length * ((j + 1) / 88) ** 1.75)
      let level = 0
      for (const channel of data) for (let i = a; i < b; i++) level = Math.max(level, Math.abs(channel[i]))
      const amplitude = Math.max(0.48, 12 * (level / hit.peak) ** 0.62)
      d += 'M' + (j + 0.5) + ' ' + (13 - amplitude).toFixed(1) + 'v' + (2 * amplitude).toFixed(1)
    }
    return d
  }, [hit])
  return (
    <svg className="kit-wave" viewBox="0 0 88 26" preserveAspectRatio="none" aria-hidden="true">
      <path d={path} stroke="currentColor" strokeWidth=".91" />
    </svg>
  )
}

function Board({
  u,
  preview,
  db,
  adjust,
  show,
  info,
  velocity,
  setVelocity,
  index,
  setIndex,
}: CatalogProps & {
  info: BankInfo
  velocity: number
  setVelocity: (n: number) => void
  index: number
  setIndex: (i: number) => void
}) {
  const { key } = info
  const [bank, setBank] = useState<Bank>()
  const [staging, setStaging] = useState<Hit[]>([])
  const [issue, setIssue] = useState('')
  const [report, setReport] = useState('')
  const [retry, setRetry] = useState(0)
  const [playing, setPlaying] = useState<number>()
  const [busy, setBusy] = useState(true)
  const controller = useRef<AbortController | undefined>(undefined)
  const buttons = useRef<(HTMLButtonElement | null)[]>([])
  const strike = strikeFor(key, velocity)
  const hits = bank?.hits ?? staging
  const selected = hits.find((h) => h.pitch === drumPads[index].pitch && h.strike === strike)
  const mayPlay = typeof globalThis.AudioContext !== 'undefined'
  const blocked = u.files.readOnly || !!u.audition || u.capture.busy || u.midi.recording || u.live.recording
  const members = (u.song.collection ?? []).filter(
    (entry) => u.project.assets[entry.assetId]?.metadata?.mixelryKit === bankIds[key],
  )
  const prior = members.find((item) => item.assetId === selected?.file.asset.id) ?? members[0]
  const count = sampleCount(key)
  useEffect(() => {
    const abort = (controller.current = new AbortController())
    setStaging([])
    setBank(undefined)
    setBusy(true)
    setIssue('')
    setReport('')
    void prepareKit(key, { signal: abort.signal }, (hits) => {
      if (!abort.signal.aborted) setStaging(hits)
    })
      .then((ready) => {
        if (abort.signal.aborted) return
        setBank(ready)
        setStaging([])
        setBusy(false)
      })
      .catch((e) => {
        if (abort.signal.aborted) return
        setStaging([])
        setIssue(message(e))
        setBusy(false)
      })
    return () => {
      abort.abort()
      preview.stop()
    }
  }, [key, preview, retry])
  function stop() {
    preview.stop()
    setPlaying(undefined)
  }
  function cancel() {
    controller.current?.abort()
    stop()
    setStaging([])
    setBank(undefined)
    setBusy(false)
    setReport('Preparation cancelled. Project unchanged.')
  }
  function play(i: number, hit: Hit) {
    setIndex(i)
    setIssue('')
    setReport('')
    if (!mayPlay) return
    setPlaying(i)
    void preview
      .hit(u, hit.file.pcm, velocity, db, () => setPlaying(undefined))
      .catch((error) => {
        if (!controller.current?.signal.aborted) {
          setIssue(message(error))
          setPlaying(undefined)
        }
      })
  }
  function navigate(e: KeyboardEvent<HTMLButtonElement>, i: number) {
    const step: Record<string, number> = {
      ArrowLeft: -1,
      ArrowRight: 1,
      ArrowUp: -4,
      ArrowDown: 4,
      Home: -i,
      End: 15 - i,
    }
    if (!Object.hasOwn(step, e.key)) return
    e.preventDefault()
    e.stopPropagation()
    const next = Math.max(0, Math.min(15, i + step[e.key]))
    const button = buttons.current[next]
    if (button && !button.disabled) {
      setIndex(next)
      button.focus()
    }
  }
  function install(mode: 'collect' | 'map' | Hit) {
    if (!bank || blocked) return
    stop()
    setReport('')
    setIssue('')
    try {
      const result = installBank(u, bank, mode)
      if (mode !== 'map')
        setReport('Added ' + result.added + ' · ' + result.duplicates + ' already in project audio')
    } catch (error) {
      setIssue(message(error))
    }
  }
  function forget() {
    if (!members.length || blocked) return
    stop()
    setIssue('')
    u.edit('Remove ' + info.name + ' from collection', (s) => removeKit(s, u.project.assets, bankIds[key]))
    setReport('Collection entries removed. Placed hits, mapped pads and history keep their originals.')
  }
  function save() {
    if (!bank) return
    stop()
    const pack = packFor(bank)
    u.open()
    void u.work('Collect ' + info.name + ' instrument pack', async (job) => {
      const output = await mediaTask<Blob>({ op: 'packExport', pack }, job)
      job.signal?.throwIfAborted()
      download(output, info.name + '.mxpack')
      u.alert(info.name + ' download requested · ' + pack.samples.size + ' original samples')
    })
  }
  return (
    <div className="kit-board">
      <div className="kit-title">
        <h3>{info.name}</h3>
        <span>
          {count} hits · {key === 'studio' ? '1 strike' : '2 strikes'} per pad
          {bank ? ' · ' + mib(bank.bytes) : ''}
        </span>
      </div>
      <p className="kit-copy">{info.description}</p>
      <div className="kit-controls flex wrap">
        <label>
          Velocity{' '}
          <Num
            label="Pad velocity"
            value={velocity}
            min={1}
            max={127}
            onSet={(v) => {
              stop()
              setVelocity(v)
            }}
          />
        </label>
        {key !== 'studio' && (
          <div className="kit-preset flex">
            <Btn
              title="Soft strike"
              active={velocity <= layerBreak}
              onClick={() => {
                stop()
                setVelocity(56)
              }}
            >
              Soft
            </Btn>
            <Btn
              title="Firm strike"
              active={velocity > layerBreak}
              onClick={() => {
                stop()
                setVelocity(110)
              }}
            >
              Firm
            </Btn>
          </div>
        )}
        <label>
          Preview gain <Num label="Preview gain" value={db} min={-60} max={0} step={0.1} onSet={adjust} />
          dB
        </label>
        <Btn className="kit-stop" title="Stop pad preview" disabled={playing === undefined} onClick={stop}>
          <Square />
          <span>Stop</span>
        </Btn>
      </div>
      <div role="group" aria-label="Drum pads" className="kit-pads">
        {drumPads.map((pad, i) => {
          const hit = hits.find((item) => item.pitch === pad.pitch && item.strike === strike)
          return (
            <button
              key={pad.pitch}
              type="button"
              className={'kit-pad' + (playing === i ? ' sounding' : '')}
              aria-label={(mayPlay ? 'Audition ' : 'Select ') + pad.name + ' ' + pad.pitch}
              ref={(el) => {
                buttons.current[i] = el
              }}
              tabIndex={index === i ? 0 : -1}
              aria-pressed={index === i}
              disabled={!hit}
              title={pad.name + ' · MIDI ' + pad.pitch + ' · ' + strike}
              onClick={() => {
                if (hit) play(i, hit)
              }}
              onKeyDown={(event) => navigate(event, i)}
            >
              <span>
                {pad.name} <small>{pad.pitch}</small>
              </span>
              {hit ? <Trace hit={hit} /> : <i />}
            </button>
          )
        })}
      </div>
      <div className="kit-data">
        {busy ? (
          <>
            <progress value={staging.length} max={count} aria-label="Kit preparation" />
            <small>
              Preparing {staging.length} / {count}
            </small>
            <Btn title="Cancel preparation" onClick={cancel}>
              Cancel
            </Btn>
          </>
        ) : !bank ? (
          <Btn title="Prepare kit" onClick={() => setRetry(retry + 1)}>
            Prepare kit
          </Btn>
        ) : (
          selected && (
            <>
              <Headphones aria-hidden="true" />
              <strong>{drumPads[index].name}</strong>
              <span>
                {selected.strike} · {selected.file.asset.channels === 1 ? 'Mono' : 'Stereo'} ·{' '}
                {(selected.file.asset.frames / 48000).toFixed(2)} s · {loudness(selected.peak)}
              </span>
              <span className="spacer" />
              <Btn title="Collect hit" disabled={blocked} onClick={() => install(selected)}>
                <Plus />
                Collect hit
              </Btn>
            </>
          )
        )}
      </div>
      {report && (
        <p className="kit-report" role="status">
          {report}
        </p>
      )}
      {issue && (
        <p className="kit-issue" role="alert">
          {issue}
        </p>
      )}
      <div className="kit-actions flex wrap">
        <Btn
          title="Create drum track"
          className="primary"
          disabled={!bank || blocked}
          onClick={() => install('map')}
        >
          <KeyboardMusic />
          Create drum track
        </Btn>
        <Btn title="Collect kit" disabled={!bank || blocked} onClick={() => install('collect')}>
          Collect kit
        </Btn>
        <Btn title="Download .mxpack" disabled={!bank} onClick={save}>
          <Download />
          Download .mxpack
        </Btn>
      </div>
      <small>
        {mayPlay
          ? 'Choose a pad to listen. Arrow keys select, Enter plays.'
          : 'Preview needs Web Audio. You can still select a pad and collect it.'}{' '}
        Create a track to map all 16 pads in the drum grid. No notes are added.
      </small>
      {prior && (
        <div className="kit-installed flex wrap">
          <span>{members.length} collected</span>
          <Btn title="Show collected hits" onClick={() => show(prior.assetId)}>
            Show collected hits
          </Btn>
          <Btn title="Remove kit from collection" disabled={blocked} onClick={forget}>
            Remove kit from collection
          </Btn>
        </div>
      )}
    </div>
  )
}

export default function DrumKits(props: CatalogProps) {
  const { u } = props
  const [key, setKey] = useState<KitKey>('close')
  const [velocity, setVelocity] = useState(110)
  const [index, setIndex] = useState(0)
  const bank = infoFor(key)
  const installed = useMemo(() => {
    const counts = new Map<string, number>()
    for (const entry of u.song.collection ?? []) {
      const id = u.project.assets[entry.assetId]?.metadata?.mixelryKit
      if (id) counts.set(id, (counts.get(id) ?? 0) + 1)
    }
    return counts
  }, [u.song.collection, u.project.assets])
  return (
    <div className="kit-layout" style={{ '--kit-color': bank.color } as CSSProperties}>
      <aside className="kit-list">
        <h3>
          {banks.length} kits · {totalHits} hits
        </h3>
        <div className="kit-choices" role="group" aria-label="Percussion banks">
          {banks.map((item) => (
            <button
              key={item.key}
              type="button"
              aria-pressed={item.key === key}
              onClick={() => setKey(item.key)}
              className="kit-choice"
            >
              <i style={{ backgroundColor: item.color }} />
              <span>
                <b>{item.name}</b>
                <small>{item.style}</small>
              </span>
              {installed.get(bankIds[item.key]) === sampleCount(item.key) && <Check aria-label="Collected" />}
            </button>
          ))}
        </div>
        <small>
          Original mixelry synthesis · 48 kHz. One kit loads at a time. Collection and track actions add files
          to this project.
        </small>
      </aside>
      <label className="kit-picker">
        {banks.length} kits · {totalHits} hits
        <select aria-label="Drum kit" value={key} onChange={(e) => setKey(e.target.value as KitKey)}>
          {banks.map((b) => (
            <option value={b.key} key={b.key}>
              {b.name} · {b.style}
            </option>
          ))}
        </select>
      </label>
      <Board
        key={key}
        {...props}
        info={bank}
        velocity={velocity}
        setVelocity={setVelocity}
        index={index}
        setIndex={setIndex}
      />
    </div>
  )
}
