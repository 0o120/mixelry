import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { Headphones, Mic, Pause, Play, RotateCcw } from 'lucide-react'
import { findTrack, update } from '../domain'
import { RATE, type Track } from '../model'
import { Btn, Dialog, Meter, Num, type Props } from '../ui/common'
import { vocalLatency, vocalReady } from './dsp/kernel'
import { KeyPicker } from './KeyPicker'
import { PitchTrace } from './PitchTrace'
import {
  allowedNotes,
  toneNames,
  toneScales,
  VOCAL,
  vocalStyles,
  voiceRanges,
  voiceParameters,
  type VoiceParams,
  type VoiceSettings,
} from './settings'
import {
  newTune,
  putTune,
  setNote,
  targetFor,
  tuneBlock,
  tuneRange,
  tuneSettings,
  vocalTracks,
  withoutTune,
  type VocalTarget,
} from './plans'
import { useAuditionSpace } from '../ui/audition-space'
import './vocal.css'

type Mode = 'a' | 'b' | 'difference'
const controls = ['amount', 'speed', 'vibrato', 'formant', 'protect'] as const
const help = {
  amount: 'How far to move each voiced pitch toward its target.',
  speed: 'Lower settings bend into the target faster. Try 0 ms for a stepped effect.',
  vibrato: 'Keep pitch movement around each note. Turn down for a flatter sound.',
  formant: 'Keep the resonances that shape the vowel as the pitch moves.',
  protect: 'Leave more of the breath and consonants unshifted.',
  wet: 'Blend the processed voice with the time-aligned input.',
}

function Setting({
  name,
  value,
  set,
}: {
  name: (typeof controls)[number] | 'wet'
  value: number
  set: (n: number) => void
}) {
  const {
    name: label,
    max,
    unit,
  } = name === 'wet' ? { name: 'Wet mix', max: 100, unit: '%' } : voiceParameters[name]
  return (
    <div className="vt-setting" title={help[name]}>
      <label>
        <span>{label}</span>
        <input
          aria-label={label}
          type="range"
          style={{ '--value': (100 * value) / max + '%' } as CSSProperties}
          min={0}
          max={max}
          step={1}
          value={value}
          aria-valuetext={value + ' ' + unit}
          onChange={(e) => set(+e.currentTarget.value)}
        />
      </label>
      <Num
        label={label + ' value'}
        min={0}
        max={max}
        step={1}
        value={value}
        onSet={(n) => set(Math.round(n))}
      />
      <span>{unit}</span>
    </div>
  )
}

function keyTick(u: Props['u'], trackId: string) {
  const target = findTrack(u.song, trackId)
  const at = tuneRange(target, u.selected[0], u.range)?.start ?? u.cursor()
  return u.map.frameToTick(at)
}
function initialTarget({ u }: Props) {
  const tracks = vocalTracks(u.song)
  const t =
    tracks.find((t) => t.id === u.vocalFocus?.track) ?? tracks.find((t) => t.id === u.trackId) ?? tracks[0]
  return t ? targetFor(t, u.vocalFocus?.insert) : { track: '', insert: '' }
}

export function VocalPanel({ u }: Props) {
  const [target, select] = useState<VocalTarget>(() => initialTarget({ u }))
  const [template] = useState(newTune)
  const [solo, setSolo] = useState(true)
  const [settings, set] = useState(() => tuneSettings(u.song, target, keyTick(u, target.track)))
  const [notice, setNotice] = useState('')
  const [opening, start] = useState(false)
  const started = useRef(0)
  const c = u.capture
  const [channel, setChannel] = useState(c.vocal?.channel ?? 0)
  const [linked, link] = useState(false)
  const track = findTrack(u.song, target.track)
  const availability = tuneBlock(u.song, target)
  const slot = track?.effects.find((f) => f.id === target.insert)
  const preview = useMemo(() => withoutTune(u.song, target, solo), [u.song, target, solo])
  const range = tuneRange(track, u.selected[0], u.range)
  const rate = u.transport.context?.sampleRate ?? RATE
  const latency = vocalLatency(rate)
  const unsupported = !vocalReady
    ? 'This browser has disabled the WebAssembly pitch processor.'
    : !latency
      ? 'Select a sample rate from 32 to 96 kHz for live tuning.'
      : ''
  const comparing = u.pairOwner === 'vocal'
  const playback = typeof AudioContext !== 'undefined' && typeof AudioWorkletNode !== 'undefined'
  const live = !!(c.vocal && c.monitor)
  const blocked =
    unsupported ||
    availability ||
    (c.busy || u.midi.recording || u.live.recording ? 'Finish recording before applying an insert.' : '') ||
    (u.files.readOnly ? u.files.readOnlyReason : '')
  const p = settings.params,
    mask = allowedNotes(p)
  const slots = track?.effects.filter((e) => e.type === VOCAL) ?? []
  const automated =
    slot && track?.automation.some((l) => l.param.startsWith('fx:' + slot.id + ':') && l.points.length > 0)
  const inputAllowed = !c.busId && !c.calibration && !c.wired && !c.permissionPending
  const b = useMemo(
    () =>
      playback && !blocked && range
        ? update(preview, (s) => putTune(s, target, template, settings))
        : undefined,
    [preview, settings, target, template, blocked, playback, !!range],
  )

  function stop() {
    started.current++
    clearTimeout(pending.current)
    pending.current = undefined
    start(false)
    u.endAudition('vocal')
  }
  function change(next: VoiceSettings) {
    set(next)
    setNotice('')
    if (live && linked) c.enableMonitor(true, { ...next, channel })
  }
  function params(changeSet: Partial<VoiceParams>) {
    change({ ...settings, params: { ...p, ...changeSet } })
  }
  function choose(t: Track, insert?: string) {
    stop()
    const next = targetFor(t, insert)
    select(next)
    set(tuneSettings(u.song, next, keyTick(u, next.track)))
    link(false)
    setNotice('')
  }
  function clearDraft() {
    change(tuneSettings(u.song, target, keyTick(u, target.track)))
  }
  useAuditionSpace(
    u,
    'vocal',
    preview,
    b && !opening
      ? (mode, frame) => {
          lastPreview.current = b
          void listen(mode, frame)
        }
      : undefined,
  )
  async function listen(mode: Mode, frame?: number) {
    if (!b || !range) return
    const ticket = ++started.current
    clearTimeout(pending.current)
    pending.current = undefined
    start(true)
    try {
      await u.auditionPair(preview, b, mode, 0, range, 'vocal', undefined, frame)
    } catch (e) {
      if (ticket === started.current) setNotice(e instanceof Error ? e.message : 'Preview unavailable.')
    } finally {
      if (ticket === started.current) start(false)
    }
  }
  const lastPreview = useRef(b)
  const queued = useRef(b)
  const pending = useRef<number | undefined>(undefined)
  useEffect(() => {
    queued.current = b
    if (!comparing || opening || !b || !range || lastPreview.current === b || pending.current !== undefined)
      return
    const ticket = started.current
    pending.current = window.setTimeout(() => {
      pending.current = undefined
      const next = queued.current
      if (!next || ticket !== started.current || u.pairOwner !== 'vocal' || !u.transport.playing) return
      lastPreview.current = next
      void u.auditionPair(preview, next, u.auditionMode, 0, range, 'vocal').catch((e) => {
        if (ticket !== started.current) return
        u.endAudition('vocal')
        setNotice(e instanceof Error ? e.message : 'Preview unavailable.')
      })
    }, 32)
  }, [u, b, preview, opening, comparing, range?.start, range?.end])
  useEffect(
    () => () => {
      started.current++
      clearTimeout(pending.current)
      u.endAudition('vocal')
    },
    [u],
  )
  function apply() {
    stop()
    if (blocked || !track) return
    const before = u.song
    u.edit(slot ? 'Update Vocal tune' : 'Add Vocal tune', (s) => putTune(s, target, template, settings))
    if (u.song !== before) {
      if (u.trackId !== track.id) u.select(track.id)
      u.open()
      u.alert('Vocal tune enabled on ' + track.name + '. The original recording stays dry.')
      return true
    }
    if (slot?.enabled && JSON.stringify(tuneSettings(before, target, 0)) === JSON.stringify(settings)) {
      u.open()
      return true
    }
    return false
  }
  const armedHere =
    track?.kind === 'audio' && c.armed.size === 1 && c.armed.has(track.id) && c.stream?.active && !c.busId
  function record() {
    if (!armedHere || blocked || !inputAllowed || opening || u.job || u.live.midi || !apply()) return
    void c.toggleRecord()
  }
  function add() {
    stop()
    const id = u.addTrack()
    const t = id && findTrack(u.song, id)
    if (t) {
      const pending = settings
      choose(t)
      set(pending)
    }
    return t
  }
  async function connect() {
    stop()
    const destination = track?.kind === 'audio' ? track : add()
    if (!destination || destination.locked || destination.frozen) return
    if (!c.armed.has(destination.id)) await c.toggle(destination.id)
    else await c.connect()
  }
  function openNotes(backing = false) {
    stop()
    const clip =
      track?.clips.find((c) => c.kind === 'audio' && c.id === u.selected[0]) ??
      track?.clips.find((c) => c.kind === 'audio')
    if (track && clip) u.select(track.id, clip.id)
    if (backing) u.open('backing')
    else u.openPitch()
  }

  return (
    <Dialog
      u={u}
      title="Vocal studio"
      wide
      footer={
        <div className="vt-footer">
          <div className="vt-row">
            {(['a', 'b', 'difference'] as const).map((mode) => {
              const label = mode === 'a' ? 'A · Bypass' : mode === 'b' ? 'B · Tuned' : 'Difference'
              return (
                <Btn
                  key={mode}
                  title={label}
                  active={comparing && u.auditionMode === mode}
                  disabled={!b || opening}
                  onClick={() => {
                    lastPreview.current = b
                    void listen(mode)
                  }}
                >
                  <Play size={13} />
                  {label}
                </Btn>
              )
            })}
            {comparing && (
              <Btn title="Stop vocal preview" onClick={stop}>
                <Pause />
              </Btn>
            )}
          </div>
          <Btn
            title={slot ? 'Update Vocal tune' : 'Add Vocal tune'}
            className="primary"
            disabled={!!blocked || opening}
            onClick={apply}
          >
            {slot ? 'Update Vocal tune' : 'Add Vocal tune'}
          </Btn>
        </div>
      }
    >
      <div className="vt-studio">
        <div className="vt-top">
          <label>
            Track{' '}
            <select
              aria-label="Vocal track"
              value={target.track}
              data-dialog-focus
              onChange={(e) => {
                const t = findTrack(u.song, e.target.value)
                if (t) choose(t)
              }}
            >
              {!track && <option value="">Choose a track</option>}
              {vocalTracks(u.song).map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </label>
          {slots.length > 1 && (
            <select
              aria-label="Vocal insert"
              value={target.insert}
              onChange={(e) => track && choose(track, e.target.value)}
            >
              {slots.map((s) => (
                <option key={s.id} value={s.id}>
                  Insert {track!.effects.indexOf(s) + 1}
                </option>
              ))}
            </select>
          )}
          <Btn title="New audio track" onClick={add} disabled={c.busy || u.files.readOnly}>
            + Track
          </Btn>
          <Btn
            title="Vocal note editor"
            onClick={() => openNotes()}
            disabled={!track?.clips.some((c) => c.kind === 'audio')}
          >
            Note editor
          </Btn>
          <Btn
            title="Backing vocals"
            onClick={() => openNotes(true)}
            disabled={!track?.clips.some((c) => c.kind === 'audio')}
          >
            Backing vocals
          </Btn>
        </div>
        {blocked && (
          <div className="vt-warn" role="status">
            {blocked}
          </div>
        )}
        {!playback && (
          <small>
            Audio playback and live monitoring are unavailable in this browser. You can still set up an insert
            and export.
          </small>
        )}
        {notice && (
          <div className="vt-warn" role="alert">
            {notice}
          </div>
        )}
        <PitchTrace
          u={u}
          input={live && !comparing}
          playing={comparing}
          id={target.insert || template.id}
          mask={mask}
        />
        <div className="vt-context">
          <span>
            {comparing ? 'Preview · ' : ''}
            {range
              ? (u.range ? 'Time selection' : 'Clip') +
                ' · ' +
                ((range.end - range.start) / RATE).toFixed(2) +
                ' s'
              : 'Record a take or select a clip for A/B.'}
          </span>
          {track?.kind === 'audio' && range && (
            <label>
              <input
                type="checkbox"
                checked={solo}
                onChange={(e) => {
                  stop()
                  setSolo(e.target.checked)
                }}
              />{' '}
              Solo for preview
            </label>
          )}
          <span>
            {live ? 'Tuned monitor on' : 'Single voice'} ·{' '}
            {latency ? ((latency * 1000) / rate).toFixed(1) + ' ms DSP' : 'Unavailable'}
          </span>
        </div>
        <div className="vt-body">
          <section aria-label="Pitch targets">
            <div className="vt-between">
              <h3>Pitch targets</h3>
              <select
                aria-label="Voice range"
                value={p.range}
                onChange={(e) => params({ range: +e.target.value })}
              >
                {voiceRanges.map((r, i) => (
                  <option key={r.name} value={i}>
                    {r.name} · {r.low}–{r.high} Hz
                  </option>
                ))}
              </select>
            </div>
            <div className="vt-scale">
              <select
                aria-label="Root note"
                value={p.root}
                onChange={(e) => params({ root: +e.target.value, custom: 0 })}
              >
                {toneNames.map((n, i) => (
                  <option key={n} value={i}>
                    {n}
                  </option>
                ))}
              </select>
              <select
                aria-label="Tuning scale"
                value={p.scale}
                onChange={(e) => params({ scale: +e.target.value, custom: 0 })}
              >
                {toneScales.map((s, i) => (
                  <option key={s.name} value={i}>
                    {s.name}
                  </option>
                ))}
              </select>
              <Btn title="Reset notes" disabled={!p.custom} onClick={() => params({ custom: 0 })}>
                Reset notes
              </Btn>
            </div>
            <div role="group" className="vt-notes" aria-label="Allowed notes">
              {toneNames.map((note, index) => (
                <button
                  type="button"
                  title={'Allow ' + note}
                  aria-label={'Allow ' + note}
                  key={note}
                  className={note.length > 1 ? 'vt-sharp' : ''}
                  aria-pressed={!!(mask & (1 << index))}
                  onClick={() => {
                    const custom = setNote(mask, index)
                    params({ custom: custom === allowedNotes({ ...p, custom: 0 }) ? 0 : custom })
                  }}
                >
                  {note}
                </button>
              ))}
            </div>
            <div>
              <label>
                <input
                  type="checkbox"
                  checked={!!p.follow}
                  onChange={(e) => params({ follow: e.target.checked ? 1 : 0 })}
                />{' '}
                Follow project chords
              </label>
              <small>
                {p.follow
                  ? u.song.chords?.length
                    ? 'Chord tones override the lit notes during each chord.'
                    : 'No chords yet. Using the lit notes.'
                  : p.custom
                    ? 'Custom targets · Reset notes to use the scale.'
                    : 'Click a note to allow or exclude it.'}
              </small>
            </div>
            <KeyPicker
              key={target.track}
              u={u}
              initial={track?.clips.some((c) => c.id === u.selected[0]) ? u.selected[0] : track?.clips[0]?.id}
              choose={(root, scale) => params({ root, scale, custom: 0, follow: 0 })}
            />
          </section>
          <section aria-label="Correction controls">
            <div className="vt-between">
              <h3>Correction</h3>
              <Btn title="Reset vocal settings" onClick={clearDraft}>
                <RotateCcw size={14} />
                Reset
              </Btn>
            </div>
            <div className="vt-presets" role="group" aria-label="Tuning style">
              {vocalStyles.map(({ name, ...style }) => (
                <Btn
                  key={name}
                  title={name}
                  active={controls.every((k) => p[k] === style[k])}
                  onClick={() => params(style)}
                >
                  {name}
                </Btn>
              ))}
            </div>
            {controls.map((k) => (
              <Setting name={k} key={k} value={p[k]} set={(value) => params({ [k]: value })} />
            ))}
            <Setting
              name="wet"
              value={Math.round(settings.wet * 100)}
              set={(value) => change({ params: p, wet: value / 100 })}
            />
            {automated && <small>Existing automation still controls this insert during playback.</small>}
            {slot && !slot.enabled && <small>Updating will enable this bypassed insert.</small>}
          </section>
        </div>
        <section className="vt-monitor" aria-label="Headphone monitor">
          <div className="vt-between">
            <h3>
              <Headphones size={16} /> Headphones
            </h3>
            <small>Monitoring stays on until switched off or disarmed. Takes stay dry.</small>
            <Btn title="Input setup" onClick={() => u.open('input')}>
              Input setup
            </Btn>
          </div>
          {c.busId ? (
            <small>Switch to a device input in Input setup to monitor your voice.</small>
          ) : !c.stream ? (
            <div className="vt-row">
              <Btn
                title="Arm and connect input"
                disabled={
                  !playback ||
                  !inputAllowed ||
                  c.busy ||
                  !!track?.locked ||
                  !!track?.frozen ||
                  u.files.readOnly
                }
                onClick={() => void connect()}
              >
                <Mic size={14} />
                Arm and connect input
              </Btn>
              <small>Use headphones at low volume to prevent feedback.</small>
            </div>
          ) : (
            <>
              <div className="vt-row">
                <Meter id="input" label="Input" />
                <select
                  aria-label="Vocal monitor channel"
                  value={channel}
                  disabled={!inputAllowed}
                  onChange={(e) => {
                    const next = +e.target.value
                    setChannel(next)
                    if (live && linked) c.enableMonitor(true, { ...settings, channel: next })
                  }}
                >
                  <option value={-1}>First pair</option>
                  {Array.from({ length: c.channels }, (_, i) => (
                    <option key={i} value={i}>
                      Input {i + 1}
                    </option>
                  ))}
                </select>
                <Btn
                  title="Monitor off"
                  active={!c.monitor}
                  onClick={() => {
                    link(false)
                    c.enableMonitor(false)
                  }}
                >
                  Off
                </Btn>
                <Btn
                  title="Monitor dry"
                  active={c.monitor && !c.vocal}
                  disabled={!inputAllowed}
                  onClick={() => {
                    link(false)
                    c.enableMonitor(true)
                  }}
                >
                  Dry
                </Btn>
                <Btn
                  title="Monitor tuned"
                  active={live && linked}
                  disabled={!inputAllowed || !!unsupported || channel >= c.channels}
                  onClick={() => {
                    link(true)
                    c.enableMonitor(true, { ...settings, channel })
                  }}
                >
                  Monitor tuned
                </Btn>
                {armedHere && (
                  <Btn
                    title="Apply and record"
                    className="primary"
                    disabled={
                      !!blocked ||
                      !inputAllowed ||
                      opening ||
                      !!u.job ||
                      !!u.live.midi ||
                      (c.punch && (!u.range || u.song.loopEnabled))
                    }
                    onClick={record}
                  >
                    Apply and record
                  </Btn>
                )}
                <Btn
                  title="Disarm all inputs"
                  disabled={c.busy}
                  onClick={() => {
                    link(false)
                    c.disarmAll()
                  }}
                >
                  Disarm all
                </Btn>
              </div>
              <small>
                {live && !linked
                  ? 'Tuned monitor is using its previous settings. Choose Monitor tuned to use this track’s settings.'
                  : !inputAllowed
                    ? 'Disconnect loopback and finish calibration to enable monitoring.'
                    : 'Use headphones at low volume. Dry monitors the first pair. Input setup controls which channels are recorded.'}
              </small>
            </>
          )}
        </section>
      </div>
    </Dialog>
  )
}
