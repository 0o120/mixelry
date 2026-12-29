import { useState, useEffect } from 'react'
import { Trash2 } from 'lucide-react'
import { Btn, Dialog, Field, type Props } from './common'
import type { MappedAction } from '../controller'
import { remember } from '../studio'
import { PhraseSettings } from '../phrase/PhrasePanel'

function ClockInput({ u }: Props) {
  const m = u.midi,
    sync = m.sync
  const [sample, setSample] = useState(() => sync.input.measure(performance.now()))
  useEffect(() => {
    const refresh = () => setSample(sync.input.measure(performance.now()))
    refresh()
    const timer = window.setInterval(refresh, 180)
    return () => clearInterval(timer)
  }, [sync, m.input])
  const message = {
    waiting: 'Waiting for timing clock',
    acquiring: 'Measuring tempo',
    unstable: 'Unstable clock',
    steady: 'Steady clock',
    lost: 'Clock lost',
  }[sample.state]
  return (
    <details open={sync.follow || undefined}>
      <summary>Incoming MIDI clock{sync.follow ? ' · transport enabled' : ''}</summary>
      <div className="stack">
        {/* Reserve all three readings so a lost pulse cannot move the
            transport controls between pointer down and pointer up. */}
        <div aria-label="Clock measurement" className="mono" role="group" style={{ minBlockSize: '3lh' }}>
          {message}
          {sample.bpm !== undefined && Number.isFinite(sample.bpm)
            ? ' · ' + sample.bpm.toFixed(2) + ' BPM'
            : ''}
          {sample.jitter !== undefined && <div>Timing deviation p95 {sample.jitter.toFixed(2)} ms</div>}
          {sync.offsetMs !== undefined && <div>Playhead offset {sync.offsetMs.toFixed(1)} ms</div>}
        </div>
        <Btn
          title="Match project tempo to MIDI clock"
          onClick={() => sync.match()}
          disabled={sample.state !== 'steady' || !sync.canMatch}
        >
          Match project tempo
        </Btn>
        <small>
          Hold a steady tempo for at least a beat. Matching is an undoable edit for stopped projects with one
          tempo.
        </small>
        <label>
          <input
            type="checkbox"
            checked={sync.follow}
            disabled={m.clock || !m.inputConnected}
            onChange={(e) => sync.setFollow(e.target.checked)}
          />{' '}
          Follow MIDI transport
        </label>
        <small>
          {m.clock ? 'Turn off Send transport clock to follow another device. ' : ''}
          Start and Continue wait for the next pulse. Song position sets the next Continue point. Stop or
          clock loss stops only playback started here. Match the tempo first. Playback runs on the local audio
          clock and can drift.
        </small>
        {sync.notice && <p role="status">{sync.notice}</p>}
      </div>
    </details>
  )
}

export function MidiPanel({ u }: Props) {
  const m = u.midi
  const [target, setTarget] = useState<MappedAction>('gain')
  const inputs = [...(m.access?.inputs.values() ?? [])]
  const outputs = [...(m.access?.outputs.values() ?? [])]
  const actions: Record<MappedAction, string> = {
    play: 'Play or pause',
    stop: 'Stop',
    record: 'Record MIDI',
    loop: 'Loop',
    panic: 'Panic',
    gain: 'Track volume',
    pan: 'Track pan',
    mute: 'Mute',
    solo: 'Solo',
    bankLeft: 'Previous bank',
    bankRight: 'Next bank',
  }
  return (
    <Dialog u={u} title="MIDI devices" wide>
      <div className="settings-grid">
        <div className="stack">
          <h3>Devices</h3>
          {!m.access && (
            <>
              <p>
                External devices are optional. Turn on the typing keyboard in Piano roll to play with A, W, S
                and the neighboring keys.
              </p>
              {typeof navigator.requestMIDIAccess === 'function' ? (
                m.pending ? (
                  <Btn title="Cancel MIDI connection" onClick={m.disconnect}>
                    Cancel MIDI connection
                  </Btn>
                ) : (
                  <Btn title="Enable MIDI" onClick={m.enable}>
                    Connect MIDI devices
                  </Btn>
                )
              ) : (
                <p>Web MIDI is unavailable here. Import MIDI files or use typing and touch.</p>
              )}
            </>
          )}
          {m.error && (
            <p className="hot" role="alert">
              {m.error}
            </p>
          )}
          {m.access && (
            <>
              <Field label="Input port">
                <select
                  aria-label="MIDI input"
                  value={m.input}
                  onChange={(e) => {
                    m.input = e.target.value
                    void m.connect()
                  }}
                >
                  <option value="">Off</option>
                  {inputs.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name ?? p.manufacturer}
                    </option>
                  ))}
                </select>
              </Field>
              {m.input && !inputs.some((p) => p.id === m.input && p.state === 'connected') && (
                <p role="status">Input disconnected. Waiting for its return.</p>
              )}
              {m.output && !outputs.some((p) => p.id === m.output && p.state === 'connected') && (
                <p role="status">Output disconnected. Waiting for its return.</p>
              )}
              <Field label="Input channel">
                <select
                  aria-label="Input channel"
                  value={m.channel}
                  onChange={(e) => {
                    m.panic()
                    m.channel = +e.target.value
                    u.notify()
                  }}
                >
                  <option value={-1}>All channels</option>
                  {Array.from({ length: 16 }, (_, i) => (
                    <option value={i} key={i}>
                      {i + 1}
                    </option>
                  ))}
                </select>
              </Field>
              {m.inputConnected && <ClockInput u={u} />}
              <Field label="Output port">
                <select
                  aria-label="MIDI output"
                  value={m.output}
                  onChange={(e) => {
                    m.output = e.target.value
                    void m.connect()
                  }}
                >
                  <option value="">Off</option>
                  {outputs.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name ?? p.manufacturer}
                    </option>
                  ))}
                </select>
              </Field>
              {m.output && (
                <>
                  <label>
                    <input
                      type="checkbox"
                      checked={m.thru}
                      onChange={(e) => {
                        m.panic()
                        m.thru = e.target.checked
                        u.notify()
                      }}
                    />{' '}
                    Forward live notes and controls
                  </label>
                  <label>
                    <input
                      type="checkbox"
                      checked={m.clock}
                      disabled={m.sync.follow}
                      onChange={(e) => m.setClock(e.target.checked)}
                    />{' '}
                    Send transport clock (24 PPQN)
                  </label>
                  <label>
                    <input
                      type="checkbox"
                      checked={m.techniquesEnabled}
                      disabled={!m.canSendTechniques}
                      onChange={(e) => m.setTechniques(e.target.checked)}
                    />{' '}
                    Send mapped articulation triggers
                  </label>
                  <small>
                    {m.canSendTechniques
                      ? 'Allow this project to send switch notes, mapped controllers and channels to this output for this session. Confirm the library and key range first.'
                      : 'Mapped output requires a connected port that can cancel scheduled messages.'}
                  </small>
                  <p>
                    Output follows the chosen instrument track on Play. Timing depends on the browser, driver
                    and device.
                  </p>
                </>
              )}
              <Btn title="Disconnect MIDI" onClick={m.disconnect}>
                Disconnect
              </Btn>
            </>
          )}
          <Field label="Instrument">
            <select
              aria-label="MIDI target"
              value={m.target}
              disabled={m.recording}
              onChange={(e) => {
                m.panic()
                m.target = e.target.value
                u.notify()
              }}
            >
              <option value="">Selected track</option>
              {u.song.tracks
                .filter((t) => t.kind === 'instrument')
                .map((t) => (
                  <option value={t.id} key={t.id}>
                    {t.name}
                  </option>
                ))}
            </select>
          </Field>
          <div className="between">
            <Btn title="Keep last phrase" onClick={m.phrase.open}>
              Keep last phrase
            </Btn>
            <small>MIDI history · {m.phrase.enabled ? 'On' : 'Off'}</small>
          </div>
          <details>
            <summary>MIDI history settings</summary>
            <PhraseSettings u={u} />
          </details>
        </div>
        <div className="stack">
          <h3>Controller mapping</h3>
          {m.input ? (
            <>
              <Field label="Learn a CC">
                <select
                  aria-label="Learn a CC"
                  value={target}
                  onChange={(e) => {
                    setTarget(e.target.value as MappedAction)
                    m.learning = undefined
                  }}
                >
                  {Object.entries(actions).map(([key, v]) => (
                    <option key={key} value={key}>
                      {v}
                    </option>
                  ))}
                </select>
              </Field>
              <Btn
                title={m.learning ? 'Move one control · cancel' : 'MIDI learn'}
                active={!!m.learning}
                onClick={() => {
                  m.learning = m.learning ? undefined : target
                  u.notify()
                }}
              >
                {m.learning ? 'Move one control · cancel' : 'MIDI learn'}
              </Btn>
              <label>
                <input
                  type="checkbox"
                  checked={m.adapter}
                  onChange={(e) => {
                    m.adapter = e.target.checked
                    m.lights()
                    u.notify()
                  }}
                />{' '}
                Studio Eight adapter
              </label>
              {m.adapter && (
                <>
                  <p>
                    Bank starts at track {m.bank + 1}. CC 16–23 volume, 24–31 pan, 40–47 mute, 48–55 solo. CC
                    80–86 play, stop, record, loop, previous bank, next bank and panic.
                  </p>
                  {m.output && (
                    <label>
                      <input
                        type="checkbox"
                        checked={m.feedback}
                        onChange={(e) => {
                          m.feedback = e.target.checked
                          m.lights()
                          u.notify()
                        }}
                      />{' '}
                      Send volume and pad-color feedback
                    </label>
                  )}
                </>
              )}
            </>
          ) : (
            <p>
              Choose a MIDI input for controller learning and the bundled eight-channel surface adapter. No
              system exclusive messages are requested.
            </p>
          )}
          {m.mapping.map((v, i) => (
            <div key={i} className="between">
              <span>
                Ch {v.channel + 1} CC {v.cc} · {actions[v.action]}
              </span>
              <Btn
                title="Remove assignment"
                onClick={() => {
                  m.mapping.splice(i, 1)
                  remember('controller-assignments', m.mapping)
                  u.notify()
                }}
              >
                <Trash2 />
              </Btn>
            </div>
          ))}
          <Btn title="Panic · All notes off" command="panic" onClick={m.panic}>
            Panic · All notes off
          </Btn>
        </div>
      </div>
      {m.recording && <small role="status">{m.recoveryText}</small>}
      <div className="actions">
        <Btn title="Close MIDI settings" onClick={() => u.open()}>
          Close MIDI settings
        </Btn>
        <Btn
          title={m.recording ? 'Stop MIDI take' : 'Start MIDI take'}
          className="primary"
          onClick={m.toggle}
        >
          {m.recording ? 'Stop MIDI take' : 'Start MIDI take'}
        </Btn>
      </div>
    </Dialog>
  )
}
