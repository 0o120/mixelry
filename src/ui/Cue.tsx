import { CueOutput } from './CueOutput'
import { useEffect, useRef, useState } from 'react'
import { Headphones, Pause, Play, Timer } from 'lucide-react'
import { Btn, Dialog, Meter, Slider, TextBox, color, type Props } from './common'
import type { CueMix } from '../model'
import type { CueBus } from '../engine/live'
import type { BridgeDelay } from '../engine/cue-delay'
import './cue.css'

function Delay({ u }: Props) {
  const [result, setResult] = useState<BridgeDelay>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const pending = useRef<AbortController | undefined>(undefined)
  useEffect(
    () => () => {
      pending.current?.abort()
      pending.current = undefined
    },
    [],
  )
  const d = u.transport.diagnostics
  async function measure() {
    if (pending.current) {
      pending.current.abort()
      return
    }
    const controller = new AbortController()
    pending.current = controller
    setBusy(true)
    setResult(undefined)
    setError('')
    try {
      const sample = await u.transport.measureCueBridge(controller.signal)
      if (!controller.signal.aborted) setResult(sample)
    } catch (e) {
      if (!controller.signal.aborted) setError((e as Error).message)
    } finally {
      if (pending.current === controller) {
        pending.current = undefined
        setBusy(false)
      }
    }
  }
  const blocked =
    u.playing ||
    u.capture.busy ||
    u.capture.wired ||
    u.cueDevice.attached ||
    u.cueDeviceB.attached ||
    !!u.audition ||
    u.scrub.active
  const ms = (frames: number, rate: number) => ((1000 * frames) / rate).toFixed(2) + ' ms'
  return (
    <details className="cue-delay">
      <summary>Monitoring delay{u.transport.context ? ' · ' + d.latency + ' processing frames' : ''}</summary>
      <p>
        {u.transport.context
          ? 'Processing compensation ' +
            ms(d.latency, d.rate) +
            ' · Browser main output estimate ' +
            (1000 * (d.baseLatency + d.outputLatency)).toFixed(2) +
            ' ms. '
          : ' '}
        The internal test measures four silent pulses through a temporary browser stream. It excludes your
        audio interface and headphone device.
      </p>
      <div className="flex wrap">
        <Btn
          title={busy ? 'Cancel measurement' : 'Measure internal delay'}
          disabled={!busy && !!blocked}
          onClick={() => void measure()}
        >
          <Timer />
          {busy ? 'Cancel measurement' : 'Measure internal delay'}
        </Btn>
        {blocked && !busy && (
          <small>Stop playback, disarm live inputs and disconnect separate outputs to measure.</small>
        )}
        {result && (
          <output>
            Median {ms(result.median, result.rate)} · {result.low}–{result.high} frames at{' '}
            {result.rate.toLocaleString()} Hz
            {result.high === 0 ? ' · Same internal frame, hardware excluded' : ''}
          </output>
        )}
        {error && (
          <span role="alert" className="hot">
            {error}
          </span>
        )}
      </div>
    </details>
  )
}

export function Cue({ u }: Props) {
  const [error, setError] = useState('')
  const s = u.song
  const [bus, setBus] = useState<CueBus>(() => u.transport.auditionedCue ?? (!s.cue && s.cueB ? 'b' : 'a'))
  const key = bus === 'a' ? 'cue' : 'cueB'
  const suffix = bus === 'a' ? '' : ' B'
  const peer = bus === 'a' ? s.cueB : s.cue
  const cue = s[key]
  const monitor = u.transport.auditionedCue
  const alt = monitor === bus
  const output = bus === 'a' ? u.cueDevice : u.cueDeviceB
  const change = (fn: (cue: CueMix) => void, preview = false) => {
    const op = preview ? u.preview : u.edit
    op('Edit cue' + suffix + ' mix', (s) => {
      fn((s[key] ??= { gainDb: -12, tracks: {} }))
    })
  }
  const listen = async (enable: boolean) => {
    try {
      await u.transport.auditionCue(enable, bus)
      setError('')
      u.notify()
    } catch (e) {
      setError((e as Error).message)
    }
  }
  return (
    <Dialog u={u} title="Cue mix" wide>
      <div className="cue-head">
        <div className="flex" role="group" aria-label="Performer mix">
          {(['a', 'b'] as const).map((id) => {
            const name = 'Cue ' + id.toUpperCase(),
              device = id === 'a' ? u.cueDevice : u.cueDeviceB
            return (
              <Btn
                key={id}
                title={name}
                active={id === bus}
                onClick={() => {
                  setBus(id)
                  setError('')
                }}
              >
                {name}
                {device.attached && <i className="cue-dot" />}
              </Btn>
            )
          })}
        </div>
        {cue && (
          <TextBox
            key={bus}
            label={'Performer name ' + bus.toUpperCase()}
            maxLength={60}
            value={cue.name ?? ''}
            placeholder="Performer name"
            onSet={(value) =>
              change((d) => {
                if (value.trim()) d.name = value.trim()
                else delete d.name
              })
            }
          />
        )}
        <span className="spacer" />
        <small>Listening to {monitor ? 'cue ' + monitor.toUpperCase() : 'main'}</small>
        {monitor && (
          <Btn title="Return to main" onClick={() => void listen(false)}>
            Return to main
          </Btn>
        )}
      </div>
      <div className="between wrap">
        <div className="flex wrap">
          <Btn title="Play cue source" disabled={u.capture.busy} onClick={u.play}>
            {u.playing ? <Pause /> : <Play />}
          </Btn>
          <Btn
            title={'Listen to cue' + suffix}
            disabled={!cue || !!u.audition || output.attached}
            active={alt}
            onClick={() => void listen(!alt)}
          >
            <Headphones />
            Listen to cue{suffix}
          </Btn>
          {cue && (
            <label>
              <input
                type="checkbox"
                checked={!!cue.click}
                onChange={(e) =>
                  change((d) => {
                    d.click = e.target.checked
                  })
                }
              />{' '}
              Cue{suffix} click
            </label>
          )}
        </div>
        <div className="cue-meter">
          <Meter key={bus} id={key} label={'Cue' + suffix + ' mix'} />
        </div>
      </div>
      <p>
        Listen switches the local monitor only. Use isolated headphones for private checks. Raw input
        monitoring, recorded audio and the exported master stay separate. Physical output latency and
        disconnect behavior need verification on your equipment.
      </p>
      {error && (
        <p role="alert" className="hot">
          {error}
        </p>
      )}
      {cue ? (
        <div className="cue-balance">
          <Slider
            key={bus}
            u={u}
            label={'Cue' + suffix + ' output'}
            value={cue.gainDb}
            min={-60}
            max={6}
            step={0.1}
            reset={-12}
            unit="dB"
            change={(n, p) =>
              change((d) => {
                d.gainDb = n
              }, p)
            }
          />
          <Btn
            title="Copy channel balance"
            onClick={() =>
              change((d) => {
                d.tracks = Object.fromEntries(
                  s.tracks.filter((t) => t.output === s.master.id).map((t) => [t.id, { db: 0, pre: false }]),
                )
              })
            }
          >
            Copy channel balance
          </Btn>
          <Btn
            title="Follow master"
            onClick={() =>
              change((d) => {
                d.tracks = { [s.master.id]: { db: 0, pre: false } }
              })
            }
          >
            Follow master
          </Btn>
          <small>
            Channel balance uses post-fader tracks and buses feeding Master. Follow master includes master
            processing.
          </small>
        </div>
      ) : (
        <div className="flex wrap">
          <Btn
            title={'Create cue' + suffix}
            onClick={() =>
              change((d) => {
                d.tracks[s.master.id] = { db: 0, pre: false }
              })
            }
          >
            Create cue{suffix}
          </Btn>
          <small>Starts from the master at −12 dB.</small>
          {peer && (
            <Btn
              title={'Copy cue ' + (bus === 'a' ? 'B to A' : 'A to B')}
              onClick={() =>
                change((d) => {
                  d.gainDb = peer.gainDb
                  d.click = !!peer.click
                  d.tracks = Object.fromEntries(Object.entries(peer.tracks).map(([id, v]) => [id, { ...v }]))
                })
              }
            >
              Copy cue {bus === 'a' ? 'B to A' : 'A to B'}
            </Btn>
          )}
        </div>
      )}
      {cue && <CueOutput key={bus} bus={bus} u={u} />}
      <Delay u={u} />
      {cue && (
        <div className="cue-matrix" key={key}>
          {[s.master, ...s.tracks].map((t) => {
            const v = cue.tracks[t.id]
            return (
              <div key={t.id} className="cue-strip" style={color(t.color)}>
                <label>
                  <input
                    type="checkbox"
                    checked={!!v}
                    onChange={(e) =>
                      change((d) => {
                        if (e.target.checked) d.tracks[t.id] = { db: 0, pre: true }
                        else delete d.tracks[t.id]
                      })
                    }
                  />
                  {t.name}
                </label>
                {v && (
                  <>
                    <Slider
                      u={u}
                      label={'Cue' + suffix + ' send ' + t.name}
                      min={-60}
                      max={12}
                      value={v.db}
                      change={(n, p) =>
                        change((d) => {
                          d.tracks[t.id].db = n
                        }, p)
                      }
                      unit="dB"
                    />
                    <Btn
                      title={'Pre-fader · ' + t.name}
                      active={v.pre}
                      onClick={() =>
                        change((d) => {
                          d.tracks[t.id].pre = !v.pre
                        })
                      }
                    >
                      Pre-fader
                    </Btn>
                  </>
                )}
              </div>
            )
          })}
        </div>
      )}
      {cue?.tracks.master && Object.keys(cue.tracks).length > 1 && (
        <small>Sending both the master and its inputs to cue can double the same signal.</small>
      )}
      <div className="actions">
        {cue && (
          <Btn
            title={'Remove cue' + suffix}
            onClick={() => {
              if (alt) void listen(false)
              u.edit('Remove cue' + suffix + ' mix', (s) => {
                delete s[key]
              })
            }}
          >
            Remove cue{suffix}
          </Btn>
        )}
        <Btn title="Done" className="primary" onClick={() => u.open()}>
          Done
        </Btn>
      </div>
    </Dialog>
  )
}
