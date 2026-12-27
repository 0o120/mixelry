import { useEffect, useState } from 'react'
import { choiceId, inputBank, inputOptions } from '../inputs'
import { Btn, Field, type Props } from './common'

/** Input routing follows the delivered bus. Capabilities and media-track
 * settings alone cannot establish what actually reached the worklet. */
export function InputChannels({ u }: Props) {
  const c = u.capture
  const observed = () =>
    c.busId ? 2 : c.stream?.active && u.transport.diagnostics.inputSteadyFrames > 0 ? c.channels : 0
  const [count, setCount] = useState(observed)
  useEffect(() => {
    setCount(observed())
    if (c.busId || !c.stream) return
    const timer = window.setInterval(() => setCount(observed()), 125)
    return () => clearInterval(timer)
  }, [c, c.busId, c.stream])
  const options = inputOptions(count || 1)
  const routes = Array.from(c.armed)
  const tracks = u.song.tracks
  const devices = !c.busId && c.stream
  const mapped = routes.some(([, v]) => !options.some((o) => choiceId(v) === choiceId(o.choice)))
  return (
    <div className="stack">
      {devices &&
        (count > 0 ? (
          <small>
            {c.settings?.sampleRate ?? 'Unknown'} Hz · {count} {count === 1 ? 'channel' : 'channels'} ·{' '}
            {c.processing || 'No processing reported'}
          </small>
        ) : (
          <small role="status">Checking the input layout…</small>
        ))}
      {devices && count > 0 && (
        <>
          {count > 2 && <small>Monitoring plays only the first stereo pair.</small>}
          <InputMeters u={u} count={count} />
        </>
      )}
      {devices &&
        count > 0 &&
        (count !== c.requestedChannels ||
          (c.settings?.channelCount && c.settings.channelCount !== count)) && (
          <p>
            Requested {c.requestedChannels} channels.{' '}
            {c.settings?.channelCount ? 'Device reports ' + c.settings.channelCount + '. ' : ''}The audio
            engine received {u.transport.diagnostics.inputChannels}. Recording {count}.
          </p>
        )}
      {devices && count > 1 && (
        <details>
          <summary>Map multiple armed tracks</summary>
          <div className="stack">
            <p>
              Assign inputs in track order. Empty tracks are added for any remaining channels. Existing clips
              stay in place.
            </p>
            <div className="flex wrap">
              <Btn
                title="One track per input"
                disabled={c.busy || routes.length > count}
                onClick={() => c.mapBank('mono')}
              >
                One track per input
              </Btn>
              <Btn
                title="One track per pair"
                disabled={c.busy || routes.length > inputBank(count, 'stereo').length}
                onClick={() => c.mapBank('stereo')}
              >
                One track per pair
              </Btn>
            </div>
          </div>
        </details>
      )}
      {count > 0 &&
        routes.map(([key, choice]) => {
          const name = tracks.find((t) => t.id === key)?.name ?? 'Input'
          const value = choiceId(choice)
          return (
            <Field key={key} label={name}>
              <select
                aria-label={name}
                value={value}
                disabled={c.busy}
                onChange={(e) => {
                  c.armed.set(key, options.find((o) => choiceId(o.choice) === e.target.value)?.choice)
                  u.notify()
                }}
              >
                {!options.some((o) => choiceId(o.choice) === value) && (
                  <option disabled value={value}>
                    Unavailable · remap this track
                  </option>
                )}
                {options.map((o) => (
                  <option value={choiceId(o.choice)} key={choiceId(o.choice)}>
                    {o.label}
                  </option>
                ))}
              </select>
            </Field>
          )
        })}
      {count > 0 && mapped && (
        <p className="hot" role="alert">
          A selected channel is not available. Check input mappings before recording.
        </p>
      )}
    </div>
  )
}

function InputMeters({ u, count }: Props & { count: number }) {
  const [levels, setLevels] = useState<number[]>([])
  useEffect(() => {
    const tick = () => setLevels(Array.from(u.transport.diagnostics.inputPeaks))
    const timer = window.setInterval(tick, 100)
    tick()
    return () => clearInterval(timer)
  }, [u])
  return (
    <>
      <div className="between">
        <small>Inputs · level and peak hold in dBFS</small>
        <Btn
          title="Reset input peaks"
          onClick={() => {
            u.capture.inputHolds.fill(0)
            setLevels(Array.from(u.transport.diagnostics.inputPeaks))
          }}
        >
          Reset input peaks
        </Btn>
      </div>
      <div className="input-meter-grid">
        {Array.from({ length: count }, (_, i) => {
          const db = 20 * Math.log10(levels[i] ?? 0)
          const peak = 20 * Math.log10(u.capture.inputHolds[i] ?? 0)
          const label = Number.isFinite(peak) ? peak.toFixed(1) + ' dBFS' : 'No peak'
          return (
            <div key={i} className={peak >= 0 ? 'hot' : ''}>
              <span>{i + 1}</span>
              <meter
                aria-label={'Input ' + (i + 1) + ' dBFS'}
                min={-60}
                max={0}
                value={Math.max(-60, Math.min(0, db))}
              />
              <output title={'Peak ' + label} aria-label={'Input ' + (i + 1) + ' peak'} aria-live="off">
                {peak >= 0 ? 'CLIP' : Number.isFinite(peak) ? peak.toFixed(1) : '−∞'}
              </output>
            </div>
          )
        })}
      </div>
    </>
  )
}
