import { estimateResources } from '../engine/resources'
import { useEffect, useRef, useState } from 'react'
import { Activity, Download, Keyboard, Mic, Settings2, SlidersHorizontal } from 'lucide-react'
import { available, report, wiredLoopback, type RoutedContext } from '../devices'
import { preference, remember, type Dock, type Sidebar, type Studio } from '../studio'
import { download } from '../session'
import { clamp } from '../domain'
import { Btn, Dialog, Field, Num, type Props } from './common'

export function Calibration({ u }: Props) {
  const c = u.capture
  const [status, setStatus] = useState('')
  const [result, setResult] = useState<Awaited<ReturnType<typeof wiredLoopback>>>()
  const cancel = useRef<AbortController | undefined>(undefined)
  useEffect(() => () => cancel.current?.abort(), [])
  const measuring = !!c.calibration
  async function measure() {
    if (!c.wired || cancel.current || c.busy) return
    const controller = new AbortController()
    cancel.current = controller
    setResult(undefined)
    setStatus('Measuring two pulses…')
    try {
      const measured = await wiredLoopback(u, controller)
      setResult(measured)
      setStatus(
        'Measured ' +
          measured.deviceFrames +
          ' device frames · ' +
          measured.ms.toFixed(2) +
          ' ms' +
          (measured.inverted ? ' · inverted' : '') +
          ' · repeat difference ' +
          measured.difference +
          ' frames · correlation ' +
          measured.correlation.toFixed(3),
      )
    } catch (error) {
      setStatus(controller.signal.aborted ? 'Loopback cancelled.' : (error as Error).message)
    } finally {
      cancel.current = undefined
    }
  }
  return (
    <details
      className="stack"
      onToggle={(e) => {
        if (!e.currentTarget.open) cancel.current?.abort()
      }}
    >
      <summary>Measure wired round trip</summary>
      <div className="stack">
        <p>
          Use a dedicated line output connected to a line input on the same interface. Disconnect speakers and
          headphones. Disable hardware and software monitoring. Two short, quiet pulses go to the left output.
          The test reads input 1.
        </p>
        {c.monitor && <p>Turn off headphone monitoring first.</p>}
        {(u.cueDevice.attached || u.cueDeviceB.attached) && (
          <p>Disconnect the separate cue output before measuring.</p>
        )}
        <label>
          <input
            type="checkbox"
            checked={c.wired}
            disabled={c.monitor || c.busy || u.cueDevice.attached || u.cueDeviceB.attached}
            onChange={(e) => {
              c.wired = e.target.checked
              u.notify()
            }}
          />{' '}
          Wired loop connected, monitoring off
        </label>
        {measuring ? (
          <Btn title="Cancel loopback" onClick={() => c.calibration?.abort()}>
            Cancel test
          </Btn>
        ) : (
          <Btn
            title="Measure wired latency"
            disabled={
              !c.wired || c.monitor || c.busy || u.playing || u.cueDevice.attached || u.cueDeviceB.attached
            }
            onClick={() => void measure()}
          >
            Measure wired latency
          </Btn>
        )}
        {status && <p role="status">{status}</p>}
        {result && result.key === c.key && (
          <Btn
            title="Apply measured offset"
            disabled={c.busy}
            onClick={() => {
              if (result.key === c.key) {
                c.setOffset(result.offset)
                setStatus('Applied ' + result.offset + ' frames at 48 kHz. New takes use this placement.')
                setResult(undefined)
              }
            }}
          >
            Advance subsequent takes by {result.offset} project frames
          </Btn>
        )}
        {c.wired && <small>Remove the cable and clear the wiring checkbox before monitoring.</small>}
      </div>
    </details>
  )
}

type Layout = { sidebar?: Sidebar; inspector: boolean; dock?: Dock; dockHeight: number; rowHeight: number }
const defaults: Record<string, Layout> = {
  Recording: { inspector: false, rowHeight: 114, dockHeight: 245 },
  Editing: { sidebar: 'files', inspector: false, dock: 'edit', rowHeight: 106, dockHeight: 265 },
  Mixing: { inspector: true, dock: 'mixer', rowHeight: 88, dockHeight: 430 },
  Mastering: { inspector: true, dock: 'mixer', rowHeight: 100, dockHeight: 400 },
  Performance: {
    sidebar: 'instruments',
    inspector: false,
    dock: 'performance',
    rowHeight: 96,
    dockHeight: 330,
  },
}
function layouts() {
  const saved = preference<Record<string, Layout>>('layouts', {})
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return { ...defaults }
  const valid = Object.fromEntries(
    Object.entries(saved).filter(
      ([name, v]) =>
        name.trim() &&
        name.length <= 70 &&
        v &&
        typeof v.inspector === 'boolean' &&
        Number.isFinite(v.dockHeight) &&
        Number.isFinite(v.rowHeight) &&
        (v.sidebar === undefined || ['files', 'projects', 'markers', 'instruments'].includes(v.sidebar)) &&
        (v.dock === undefined ||
          ['edit', 'mixer', 'piano', 'automation', 'analysis', 'performance', 'video', 'score'].includes(
            v.dock,
          )),
    ),
  )
  return { ...defaults, ...valid }
}
function applyLayout(u: Studio, l: Layout) {
  u.sidebar = l.sidebar
  u.inspector = l.inspector
  u.dock = l.dock
  u.rowHeight = clamp(l.rowHeight, 70, 360)
  u.dockHeight = clamp(l.dockHeight, 140, Math.max(205, innerHeight - 260))
  remember('rowHeight', u.rowHeight)
  remember('dockHeight', u.dockHeight)
  u.open()
}

export function Settings({ u }: Props) {
  const cap = available(),
    d = u.transport.diagnostics
  const [outputs, setOutputs] = useState<MediaDeviceInfo[]>([])
  const [note, setNote] = useState(''),
    [name, setName] = useState('')
  const [presets, setPresets] = useState(layouts)
  const disabled =
    u.playing || u.capture.busy || !!u.audition || u.cueDevice.attached || u.cueDeviceB.attached
  const sinks = async () => {
    const devices = await navigator.mediaDevices?.enumerateDevices()
    setOutputs((devices ?? []).filter((v) => v.kind === 'audiooutput' && v.deviceId))
  }
  useEffect(() => {
    if (!cap.sink) return
    const refresh = () => {
      void sinks().catch(() => setNote('Output details are unavailable. The default output still works.'))
    }
    refresh()
    navigator.mediaDevices?.addEventListener('devicechange', refresh)
    return () => navigator.mediaDevices?.removeEventListener('devicechange', refresh)
  }, [cap.sink])
  async function sink(target: string) {
    try {
      await u.transport.resume()
      const ctx = u.transport.context as RoutedContext
      if (!ctx.setSinkId) throw Error('Use the system default output in this browser.')
      await ctx.setSinkId(target)
      u.capture.refreshOffset()
      setNote('Output changed for this session. Verify recording placement before the next take.')
    } catch (e) {
      setNote((e as Error).message)
    }
    u.notify()
  }
  const bypass = u.transport.bypassList()
  return (
    <Dialog u={u} title="Studio settings" wide>
      <div className="settings-grid">
        <section className="stack">
          <h3>Audio</h3>
          {u.cueDevice.attached && (
            <Btn title="Disconnect cue output" onClick={u.cueDevice.disconnect}>
              Disconnect cue output
            </Btn>
          )}
          {u.cueDeviceB.attached && (
            <Btn title="Disconnect cue B output" onClick={u.cueDeviceB.disconnect}>
              Disconnect cue B output
            </Btn>
          )}
          <Field label="Audio mode">
            <select
              value={u.latencyMode}
              disabled={disabled || !!u.capture.stream}
              onChange={async (e) => {
                const mode = e.target.value as typeof u.latencyMode
                try {
                  await u.transport.mode(mode)
                  u.latencyMode = mode
                  u.notify()
                } catch (e) {
                  setNote((e as Error).message)
                }
              }}
            >
              <option value="tracking">Tracking · interactive</option>
              <option value="mixing">Mixing · playback</option>
            </select>
          </Field>
          {cap.sink ? (
            <Field label="Output device">
              <select
                disabled={disabled || u.capture.monitor || u.capture.wired}
                value={(u.transport.context as RoutedContext | null)?.sinkId ?? ''}
                onChange={(e) => void sink(e.target.value)}
              >
                <option value="">System default</option>
                {outputs.map((device, i) => (
                  <option key={device.deviceId} value={device.deviceId}>
                    {device.label || 'Output ' + (i + 1)}
                  </option>
                ))}
              </select>
            </Field>
          ) : (
            <p>Output follows the system device. This browser does not expose output selection.</p>
          )}
          <p>
            {!cap.audio
              ? 'Web Audio unavailable. Use the offline renderer.'
              : d.rate
                ? d.rate.toLocaleString() + ' Hz device context · ' + d.quantum + ' frames per callback'
                : 'Press Play or connect an input to initialize audio.'}
          </p>
          <p>Stop and disarm before changing modes. Browser buffering and driver latency can vary.</p>
          <label>
            <input
              type="checkbox"
              checked={u.transport.lowLatencyActive}
              disabled={disabled}
              onChange={(e) => {
                u.transport.lowLatency(e.target.checked)
                u.notify()
              }}
            />{' '}
            Bypass latency during live monitoring
          </label>
          <small>
            Live mode bypasses convolution, lookahead and oversampling. Saved settings and exports keep the
            original sound.
          </small>
          {bypass.length > 0 && <p>{bypass.join(' · ')}</p>}
          {note && <p role="status">{note}</p>}
          <div className="flex wrap">
            <Btn title="Recording input" onClick={() => u.open('input')}>
              <Mic />
              Input
            </Btn>
            <Btn title="MIDI hardware" onClick={() => u.open('midi')}>
              MIDI
            </Btn>
            <Btn title="Diagnostics" onClick={() => u.open('diagnostics')}>
              <Activity />
              Diagnostics
            </Btn>
          </div>
          <h3>Session notes</h3>
          <textarea
            aria-label="Project notes"
            rows={4}
            defaultValue={u.song.notes}
            onBlur={(e) =>
              u.edit('Project notes', (s) => {
                s.notes = e.target.value
              })
            }
          />
        </section>
        <section className="stack">
          <h3>Workspaces</h3>
          <div className="flex wrap">
            {Object.entries(presets).map(([key, l]) => (
              <Btn
                title={'Load ' + key + ' layout'}
                key={key}
                onClick={() => {
                  if (key === 'Mastering') u.select('master')
                  applyLayout(u, l)
                }}
              >
                {key}
              </Btn>
            ))}
          </div>
          <div className="flex">
            <input
              aria-label="Layout name"
              placeholder="Layout name"
              maxLength={70}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <Btn
              title="Save layout"
              disabled={!name.trim()}
              onClick={() => {
                const next = {
                  ...presets,
                  [name.trim()]: {
                    sidebar: u.sidebar,
                    dock: u.dock,
                    inspector: u.inspector,
                    rowHeight: u.rowHeight,
                    dockHeight: u.dockHeight,
                  },
                }
                if (!remember('layouts', next)) {
                  u.warn('Layout could not be saved. Browser preference storage is unavailable or full.')
                  return
                }
                setPresets(layouts())
                setName('')
              }}
            >
              Save layout
            </Btn>
          </div>
          <Field label="Default track height">
            <Num
              label="Default track height"
              min={70}
              max={360}
              value={u.rowHeight}
              onSet={(v) => {
                u.rowHeight = v
                remember('rowHeight', v)
                u.notify()
              }}
            />
          </Field>
          <label>
            <input
              type="checkbox"
              checked={u.follow}
              onChange={(e) => {
                u.follow = e.target.checked
                remember('follow', u.follow)
                u.notify()
              }}
            />{' '}
            Follow the playhead
          </label>
          <label>
            <input
              type="checkbox"
              checked={u.edgeRepeat}
              onChange={(e) => {
                u.edgeRepeat = e.target.checked
                remember('edgeRepeat', u.edgeRepeat)
                u.notify()
              }}
            />{' '}
            Repeat when dragging beyond the right edge of a clip
          </label>
          <label>
            <input
              type="checkbox"
              checked={u.autoReturn}
              onChange={(e) => {
                u.autoReturn = e.target.checked
                remember('autoReturn', u.autoReturn)
                u.notify()
              }}
            />{' '}
            Return to the start position after stopping
          </label>
          <Btn title="Edit keyboard shortcuts" onClick={() => u.open('shortcuts')}>
            <Keyboard />
            Keyboard shortcuts
          </Btn>
          <Btn title="Processor manager" onClick={() => u.open('plugin')}>
            <SlidersHorizontal />
            Processor manager
          </Btn>
          <Btn title="Offline and storage" onClick={() => u.files.show('storage')}>
            <Settings2 />
            Offline and storage
          </Btn>
          <a href="./THIRD_PARTY.txt" target="_blank" rel="noopener">
            Licenses and credits
          </a>
        </section>
      </div>
    </Dialog>
  )
}

export function Diagnostics({ u }: Props) {
  const [n, setCount] = useState(0)
  useEffect(() => {
    const timer = window.setInterval(() => setCount((n) => n + 1), 500)
    return () => clearInterval(timer)
  }, [])
  const snapshot = report(u),
    d = snapshot.audio
  const estimate = estimateResources(u.song, u.sources, d.rate || u.song.rate)
  const timing = (x: number) => (d.rate && x > 0 ? (1000 * x).toFixed(2) + ' ms' : 'unreported')
  return (
    <Dialog u={u} title="Audio diagnostics" wide>
      <div className="settings-grid">
        <section className="stack">
          <h3>Render clock · {d.state}</h3>
          <dl className="readings">
            <dt>AudioContext rate</dt>
            <dd>
              {d.rate || 'idle'} {d.rate ? 'Hz' : ''}
            </dd>

            <dt>Latest block</dt>
            <dd>{d.quantum || '—'} frames</dd>
            <dt>Base latency</dt>
            <dd>{timing(d.baseLatency)}</dd>
            <dt>Output estimate</dt>
            <dd>{timing(d.outputLatency)}</dd>
            <dt>Graph latency</dt>
            <dd>{d.latency} frames</dd>
            <dt>Input channels</dt>
            <dd>{d.inputChannels}</dd>
            <dt>Capture gaps</dt>
            <dd>{d.gaps} frames</dd>
            <dt>Render faults</dt>
            <dd>{d.faults}</dd>
            <dt>Interruptions</dt>
            <dd>{d.interruptions}</dd>
            <dt>Input buffers free</dt>
            <dd>{d.freeBuffers}</dd>
          </dl>
          {snapshot.recording.roundTrip ? (
            <p>
              Measured wired round trip · {snapshot.recording.roundTrip.ms.toFixed(2)} ms (
              {snapshot.recording.roundTrip.deviceFrames} device frames). Placement advance ·{' '}
              {snapshot.recording.offset} project frames.
            </p>
          ) : (
            <p>
              Browser estimates exclude unknown hardware delays. Use wired calibration in Recording input for
              measured round trip.
            </p>
          )}
          {snapshot.recording.lastTake && (
            <section className="stack">
              <h3>Last take · {snapshot.recording.lastTake.source === 'bus' ? 'internal' : 'device'}</h3>
              <p>
                {snapshot.recording.lastTake.frames.toLocaleString()} frames ·{' '}
                {snapshot.recording.lastTake.rate} Hz · {snapshot.recording.lastTake.channels} ch ·{' '}
                {snapshot.recording.lastTake.destinations}{' '}
                {snapshot.recording.lastTake.destinations === 1 ? 'destination' : 'destinations'}
              </p>
              <p>
                Advance {snapshot.recording.lastTake.offset} frames · {snapshot.recording.lastTake.gaps}{' '}
                missing input frames · {snapshot.recording.lastTake.storageGaps} missing stored frames
              </p>
              {snapshot.recording.lastTake.clipped && (
                <b className="hot">Full scale reached. Inspect the source level.</b>
              )}
              {snapshot.recording.lastTake.incomplete && (
                <b className="hot">Interrupted or incomplete take.</b>
              )}
              {!snapshot.recording.lastTake.writtenToBrowser && (
                <small>Browser save was unconfirmed when the take ended.</small>
              )}
            </section>
          )}
        </section>
        <section className="stack">
          <h3>Media and streaming</h3>
          <small>
            Worklet estimate · {(estimate.workletBytes / 1048576).toFixed(1)} MiB plus cached pages ·{' '}
            {estimate.processors} inserts
          </small>
          {estimate.warnings.map((msg, i) => (
            <p key={i}>{msg}</p>
          ))}
          <dl className="readings">
            <dt>Decoded project audio</dt>
            <dd aria-label="Decoded project audio">{(u.pcmMemory.bytes / 1048576).toFixed(1)} MiB</dd>
            <dt>Short files read on demand</dt>
            <dd aria-label="Files read on demand">{u.pcmMemory.paged}</dd>
            {u.pcmMemory.over > 0 && (
              <>
                <dt>Above 192 MiB target</dt>
                <dd>{(u.pcmMemory.over / 1048576).toFixed(1)} MiB</dd>
              </>
            )}
            <dt>Streamed sources</dt>
            <dd>{snapshot.resources.streamed}</dd>
            <dt>Page cache</dt>
            <dd>
              {(d.bytes / 1048576).toFixed(1)} / {d.limit / 1048576} MiB
            </dd>
            <dt>Cached blocks</dt>
            <dd>{d.blocks}</dd>
            <dt>Underruns</dt>
            <dd>{d.underruns}</dd>
            <dt>Missing frames</dt>
            <dd>{d.missingFrames}</dd>
            <dt>Isolation</dt>
            <dd>{snapshot.capabilities.isolation ? 'On' : 'Off'}</dd>
            <dt>Device glitch metrics</dt>
            <dd>{d.deviceStats ? 'Available' : 'unreported'}</dd>
          </dl>
          {d.underruns || d.faults ? (
            <p className="hot">Freeze inactive tracks and close unused panels before recording.</p>
          ) : null}
          <details>
            <summary>Capability details</summary>
            <pre>{JSON.stringify({ ...snapshot.capabilities, deviceStats: d.deviceStats }, null, 2)}</pre>
          </details>
        </section>
      </div>
      <small>
        Report excludes names, device identifiers, project content and file paths. No data is uploaded.
      </small>
      <div className="actions">
        <Btn title="Audio settings" onClick={() => u.open('settings')}>
          Settings
        </Btn>
        <Btn
          title="Export diagnostics"
          className="primary"
          onClick={() =>
            download(
              new Blob([JSON.stringify(snapshot, null, 2)], { type: 'application/json' }),
              'mixelry-diagnostics.json',
            )
          }
        >
          <Download />
          Export diagnostics
        </Btn>
      </div>
      <span hidden>{n}</span>
    </Dialog>
  )
}
