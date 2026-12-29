import { useEffect, useState } from 'react'
import { AudioLines, Check, Download, FileArchive, FolderOpen, TriangleAlert } from 'lucide-react'
import { clock, extent } from '../domain'
import { RATE } from '../model'
import { download, pickers } from '../session'
import { preference, remember, type Studio } from '../studio'
import { Btn, Dialog, Field, Num, type Props } from '../ui/common'
import {
  bitrates,
  defaults,
  deliver,
  extension,
  formats,
  isPCM,
  isStem,
  modes,
  planDelivery,
  rates,
  reportBlob,
  requiresPicker,
  safeName,
  type Delivery,
  type Format,
  type Mode,
  type Plan,
  type Receipt,
  type Settings,
} from './delivery'
import { codecCapabilities, measureMix, verifyCodec, type CodecState, type ExportReport } from './index'
import { COVER_LIMIT } from './artwork'
import { sourceFields, type BroadcastFields } from './broadcast'
import { broadcastFrame } from '../source'
import './delivery.css'

type Preset = { name: string; settings: Settings }
type View = {
  project: string
  task: Delivery
  settings: Settings
  receipt?: Receipt
  measured?: ExportReport
}
const reopen = new WeakMap<Studio, View>()
const factory: Preset[] = [
  { name: 'Studio master', settings: defaults },
  { name: 'Editing · float', settings: { ...defaults, bits: 32 } },
  { name: 'Listening copy', settings: { ...defaults, format: 'mp3', bitrate: 192, ceiling: true } },
  {
    name: 'Streaming · −14 LUFS',
    settings: { ...defaults, format: 'flac', level: 'loudness', ceiling: true },
  },
  {
    name: 'Broadcast · −23 LUFS',
    settings: { ...defaults, bwf: true, level: 'loudness', loudnessLufs: -23, ceiling: true },
  },
]
const action: Record<Mode, string> = {
  mix: 'Render mix',
  tracks: 'Render tracks',
  stems: 'Render stems',
  dry: 'Render stems',
  buses: 'Render stems',
  markers: 'Render sections',
}
function bytes(n: number) {
  return n > 1024 ** 3
    ? (n / 1024 ** 3).toFixed(2) + ' GiB'
    : n > 1024 ** 2
      ? (n / 1024 ** 2).toFixed(1) + ' MiB'
      : Math.ceil(n / 1024) + ' KiB'
}
function level(n: number) {
  return Number.isFinite(n) ? n.toFixed(1) : '—'
}

function Toggle({ label, value, set }: { label: string; value: boolean; set: (v: boolean) => void }) {
  return (
    <label className="delivery-toggle">
      <input type="checkbox" checked={value} onChange={(e) => set(e.target.checked)} />
      {label}
    </label>
  )
}

function loadPresets() {
  const data = preference<Preset[]>('renderPresets', [])
  if (!Array.isArray(data)) return []
  return data
    .filter((preset) => preset && typeof preset.name === 'string' && preset.settings)
    .map((preset) => ({ name: preset.name, settings: { ...defaults, ...preset.settings } }))
    .filter(
      (preset) =>
        Object.hasOwn(formats, preset.settings.format) &&
        Object.entries(defaults).every(
          ([key, value]) => typeof preset.settings[key as keyof Settings] === typeof value,
        ),
    )
    .slice(0, 32)
}

function initial(u: Studio): View {
  const result = reopen.get(u)
  if (result && result.project === u.project.id) return result
  const ids = u.song.tracks.filter((t) => t.clips.some((c) => u.selected.includes(c.id))).map((t) => t.id)
  if (!ids.length && u.track && u.track.kind !== 'master') ids.push(u.track.id)
  const end = Math.max(extent(u.song), 1)
  const start = u.cursor()
  return {
    project: u.project.id,
    settings: { ...defaults },
    task: {
      mode: 'mix',
      span: 'full',
      range: u.range ? { ...u.range } : { start: start < end ? start : 0, end },
      name: safeName(u.song.name),
      title: u.song.name,
      artist: '',
      cue: false,
      tails: true,
      ids,
    },
  }
}

export function openAlignedAudio(u: Studio, start: number, end: number) {
  const settings = { ...defaults, bwf: true }
  const task: Delivery = {
    ...initial(u).task,
    mode: 'mix',
    span: 'selection',
    range: { start, end },
    tails: false,
    cue: false,
    name: safeName(u.song.name) + ' - picture mix',
  }
  reopen.set(u, { project: u.project.id, task, settings })
  u.open('export')
}

function Report({ u, receipt, change }: Props & { receipt: Receipt; change: (ceiling: boolean) => void }) {
  const values = receipt.files
  const clipped = values.reduce((n, f) => n + f.report.clipped, 0)
  const over = values.some((f) => f.report.truePeakDb > 0)
  const float = receipt.format === 'wav' && receipt.settings.bits === 32
  const one = values.length === 1 ? values[0].report : undefined
  const seconds = values.reduce((s, f) => s + f.report.frames / f.report.rate, 0)
  return (
    <Dialog u={u} title="Render report" wide>
      <div className="delivery-result">
        <div className="flex delivery-filename">
          <Check />
          <strong>{receipt.saved ? 'Saved' : 'Download requested'}</strong>
          <span>{receipt.name}</span>
        </div>
        <p>
          {formats[receipt.format]} · {receipt.settings.rate.toLocaleString('en-US')} Hz ·{' '}
          {receipt.settings.channels === 2 ? 'Stereo' : 'Mono'} · {values.length}{' '}
          {values.length === 1 ? 'file' : 'files'} · {bytes(values.reduce((total, x) => total + x.bytes, 0))}{' '}
          · {(receipt.elapsedMs / 1000).toFixed(2)} s render
          {receipt.elapsedMs ? ' · ' + ((1000 * seconds) / receipt.elapsedMs).toFixed(1) + '× real time' : ''}
        </p>
        {(clipped > 0 || over) && (
          <div role="alert" className="delivery-warning flex">
            <TriangleAlert />
            <span>
              {clipped > 0
                ? clipped.toLocaleString('en-US') + ' samples exceeded 0 dBFS. '
                : 'True peak exceeds 0 dBTP. '}
              {float
                ? 'Float WAV preserves headroom. Lower gain before integer conversion.'
                : clipped > 0
                  ? 'The file may clip. Lower the mix or apply a true-peak ceiling.'
                  : 'Consider leaving more headroom for playback.'}
            </span>
          </div>
        )}
        <div className="delivery-table" tabIndex={0} role="region" aria-label="Measurements by file">
          <table>
            <thead>
              <tr>
                <th>File</th>
                <th>Frames</th>
                <th>LUFS</th>
                <th>dBTP</th>
                <th>Peak dBFS</th>
                <th>Gain dB</th>
              </tr>
            </thead>
            <tbody>
              {values.map(({ name, report: r }) => (
                <tr key={name}>
                  <td title={name}>{name}</td>
                  <td>{r.frames.toLocaleString('en-US')}</td>
                  <td>{level(r.lufs)}</td>
                  <td className={r.truePeakDb > 0 ? 'hot' : ''}>{level(r.truePeakDb)}</td>
                  <td className={r.clipped ? 'hot' : ''}>{level(r.peakDb)}</td>
                  <td>{level(r.gainDb)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {one && (
          <div className="delivery-details">
            <span>
              RMS <b>{level(one.rmsDb)} dBFS</b>
            </span>
            <span>
              Momentary max <b>{level(one.maxMomentaryLufs)} LUFS</b>
            </span>
            <span>
              Short-term max <b>{level(one.maxShortTermLufs)} LUFS</b>
            </span>
            <span>
              Loudness range <b>{one.frames < one.rate * 3 ? '—' : level(one.rangeLu)} LU</b>
            </span>
            {one.channels === 2 && (
              <span>
                Correlation <b>{one.correlation.toFixed(3)}</b>
              </span>
            )}
            {one.limiter && (
              <span>
                Max limiting <b>{one.limiter.reductionDb.toFixed(2)} dB</b>
              </span>
            )}
          </div>
        )}
        <small>
          Measured before final quantization and encoding. Lossy files can gain peaks. A dash means silence or
          a range shorter than the meter window.
        </small>
        <div className="actions">
          <Btn title="Download report" onClick={() => download(reportBlob(receipt), receipt.name + '.json')}>
            <Download />
            Download report
          </Btn>
          <div className="spacer" />
          <Btn title="Change settings" onClick={() => change(false)}>
            Change settings
          </Btn>
          {over && !isStem(receipt.mode) && (
            <Btn title="Set ceiling to minus 1 dBTP" onClick={() => change(true)}>
              Set ceiling
            </Btn>
          )}
          <Btn title="Done" className="primary" onClick={() => u.open()}>
            Done
          </Btn>
        </div>
      </div>
    </Dialog>
  )
}

export function ExportPanel({ u }: Props) {
  const [view] = useState(() => initial(u))
  const [task, setTask] = useState(view.task)
  const [settings, configure] = useState(view.settings)
  const [receipt, setReceipt] = useState(view.receipt)
  const [measured, setMeasured] = useState(view.measured)
  const [capabilities, setCapabilities] = useState<CodecState[]>()
  const [verified, setVerified] = useState<{ key: string; error?: string }>()
  const [retry, setRetry] = useState(0)
  const [error, setError] = useState('')
  const [custom, setCustom] = useState(loadPresets)
  const [presetName, setPresetName] = useState('')
  const [notice, setNotice] = useState('')
  const { mode, span, range, ids } = task
  const { format, bits, rate, channels, level: gainMode } = settings
  const { bitrate, quality } = settings
  const check = format !== 'wav' && format !== 'aiff'
  const profile = [format, bits, rate, channels, bitrate, quality, retry].join('/')
  const checking = check && profile !== verified?.key
  const clip = u.clip?.kind === 'audio' ? u.clip : undefined
  const original = clip && u.project.assets[clip.assetId]
  const stamp = clip && original ? broadcastFrame(clip, original) : undefined
  const sourceOrigin = clip && stamp !== undefined ? stamp - clip.start : undefined
  const stem = isStem(mode)
  const dry = mode === 'dry'
  const ready = (f: Format) =>
    capabilities
      ? capabilities.some((c) => c.format === f && c.ok)
      : ['wav', 'aiff', 'flac', 'mp3'].includes(f)
  const workerError =
    check && !checking ? verified?.error : capabilities?.find((c) => !c.ok && c.format === format)?.error
  const change = (patch: Partial<Delivery>) => {
    setMeasured(undefined)
    setTask((t) => ({ ...t, ...patch }))
  }
  const setBroadcast = (fields: BroadcastFields) => change({ broadcast: { ...task.broadcast, ...fields } })
  const set = (patch: Partial<Settings>) => {
    setMeasured(undefined)
    configure((s) => ({ ...s, ...patch }))
  }
  useEffect(() => {
    reopen.delete(u)
    let gone = false
    void codecCapabilities(retry > 0)
      .then((data) => {
        if (!gone) setCapabilities(data)
      })
      .catch((e) => {
        if (!gone) setError(String(e))
      })
    return () => {
      gone = true
    }
  }, [u, retry])
  useEffect(() => {
    if (!check || receipt) return
    const controller = new AbortController()
    void verifyCodec({ format, bits, rate, channels, bitrate, quality }, { signal: controller.signal })
      .then((state) => {
        if (!controller.signal.aborted)
          setVerified({ key: profile, error: state.ok ? undefined : (state.error ?? 'Encoder unavailable.') })
      })
      .catch((error) => {
        if (!controller.signal.aborted)
          setVerified({ key: profile, error: error instanceof Error ? error.message : String(error) })
      })
    return () => controller.abort()
  }, [check, receipt, profile, format, bits, rate, channels, bitrate, quality])

  if (receipt)
    return (
      <Report
        u={u}
        receipt={receipt}
        change={(ceiling) => {
          if (ceiling) set({ ceiling: true, ceilingDb: -1 })
          setReceipt(undefined)
        }}
      />
    )

  const choose = (next: Format) =>
    set({
      format: next,
      bits: next !== 'wav' && bits === 32 ? 24 : bits,
      rate: rates(next).includes(rate) ? rate : 48000,
      bitrate: bitrates(next).includes(settings.bitrate) ? settings.bitrate : 192,
    })
  const chooseRange = (next: Delivery['span']) => {
    change({ span: next, tails: next === 'full' })
  }
  const presets = [...factory, ...custom].filter((p) => ready(p.settings.format))
  const matching = presets.findIndex((p) =>
    Object.keys(defaults).every(
      (key) => settings[key as keyof Settings] === p.settings[key as keyof Settings],
    ),
  )
  function savePresets(next: Preset[], note: string) {
    remember('renderPresets', next)
    const saved = loadPresets()
    if (JSON.stringify(saved) !== JSON.stringify(next)) {
      setNotice('Preset storage unavailable in this browser.')
      return
    }
    setNotice(note)
    setCustom(next)
  }
  let plan: Plan | undefined
  let problem = workerError
  try {
    plan = planDelivery(u.song, task, settings, u.sources)
  } catch (e) {
    problem = e instanceof Error ? e.message : String(e)
  }
  const needsFile = plan && requiresPicker(plan)
  const filename = plan?.name ?? safeName(task.name) + '.' + extension(format)
  const picker = !!pickers.showSaveFilePicker
  const begin = (native: boolean, analyze = false) => {
    if (!plan || problem || checking) return
    if (u.audition) {
      setError('End the comparison before exporting the active revision.')
      return
    }
    const request = plan
    const song = u.song,
      sources = u.sources,
      revision = u.revision.id
    const state = { project: u.project.id, task, settings }
    reopen.set(u, state)
    u.open()
    void u.work(analyze ? 'Analyze mix' : action[mode], async (job) => {
      if (analyze) {
        const measurement = await measureMix(song, sources, request.files[0].options, job)
        if (u.project.id === state.project) {
          reopen.set(u, { ...state, measured: measurement })
          u.open('export')
        }
        return
      }
      const handle = native ? await pickers.showSaveFilePicker?.({ suggestedName: request.name }) : undefined
      const result = await deliver(request, song, sources, revision, settings, job, handle)
      if (result.blob) download(result.blob, request.name)
      if (u.project.id === state.project) {
        reopen.set(u, { ...state, receipt: result.receipt })
        u.open('export')
      }
    })
  }
  const audible = u.song.tracks.some((t) => t.muted || t.solo)
  const frames = plan
    ? mode === 'markers'
      ? plan.files.reduce((n, item) => n + item.frames, 0)
      : plan.files[0].frames
    : 0
  const integer = isPCM(format) && bits !== 32
  const cueOption = !stem && mode !== 'markers' && format === 'wav'
  const supportsArt = ['mp3', 'm4a', 'flac'].includes(format)
  if (supportsArt && task.artwork && task.artwork.size > COVER_LIMIT)
    problem = 'Choose cover art of 4 MiB or less.'
  return (
    <Dialog u={u} title="Export audio" wide>
      <div className="delivery">
        <div className="delivery-columns">
          <div className="delivery-group">
            <div className="flex" style={{ flexWrap: 'wrap' }}>
              <h3>Source</h3>
              <span className="spacer" />
              <Btn
                title="Spatial audio"
                onClick={() => {
                  reopen.set(u, { project: u.project.id, task, settings })
                  u.open('spatial')
                }}
              >
                Spatial audio
              </Btn>
              <Btn
                title="Batch export"
                onClick={() => {
                  reopen.set(u, { project: u.project.id, task, settings })
                  u.open('batch')
                }}
              >
                <FileArchive /> Batch export
              </Btn>
            </div>
            <div className="delivery-pair">
              <Field label="Deliver">
                <select
                  aria-label="Deliver"
                  value={mode}
                  onChange={(e) => change({ mode: e.target.value as Mode })}
                >
                  {Object.entries(modes).map(([key, label]) => (
                    <option key={key} value={key}>
                      {label}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Range">
                <select
                  aria-label="Range"
                  value={span}
                  onChange={(e) => chooseRange(e.target.value as Delivery['span'])}
                >
                  <option value="full">Entire project</option>
                  <option value="selection">Selection</option>
                  <option value="loop">Loop</option>
                </select>
              </Field>
            </div>
            {span === 'selection' && (
              <div className="delivery-pair">
                <Field label="Start frame">
                  <Num
                    label="Start frame"
                    min={0}
                    value={range.start}
                    onSet={(start) => change({ range: { ...range, start } })}
                  />
                </Field>
                <Field label="End frame · exclusive">
                  <Num
                    label="End frame"
                    min={1}
                    value={range.end}
                    onSet={(end) => change({ range: { ...range, end } })}
                  />
                </Field>
              </div>
            )}
            {span === 'loop' && (
              <small className="mono">
                {clock(u.song.loop.start)} – {clock(u.song.loop.end)}
              </small>
            )}
            {mode === 'tracks' && (
              <div className="delivery-tracks" role="group" aria-label="Selected tracks">
                {u.song.tracks.map((t) => (
                  <Toggle
                    key={t.id}
                    label={t.name}
                    value={ids.includes(t.id)}
                    set={(checked) =>
                      change({ ids: checked ? [...ids, t.id] : ids.filter((key) => key !== t.id) })
                    }
                  />
                ))}
              </div>
            )}
            {stem && (
              <small>
                {mode === 'buses'
                  ? 'One file per direct master input, including each return once. Sum at unity to reconstruct the signal before master processing.'
                  : dry
                    ? 'One file per source before inserts, automation, pan and faders. Clip timing, gain and fades remain.'
                    : 'One file per source after its fader. Shared returns print separately. Use Master inputs to include group processing.'}
              </small>
            )}
            {mode === 'markers' && (
              <small>
                Split from the range start at each marker. Only the last section can include tails. Leave
                level adjustment off for continuous playback.
              </small>
            )}
            <Toggle label="Include effect tails" value={task.tails} set={(tails) => change({ tails })} />
            {audible && (
              <small className="delivery-warning">
                {mode === 'tracks'
                  ? 'Mute settings apply. Your track selection replaces current solos.'
                  : 'Current mute and solo settings apply to this render.'}
              </small>
            )}
            <Field label="File name">
              <input
                aria-label="File name"
                value={task.name}
                maxLength={90}
                onChange={(e) => change({ name: e.target.value })}
              />
            </Field>
            {!stem ? (
              <>
                <div className="delivery-pair">
                  <Field label="Level adjustment">
                    <select
                      aria-label="Level adjustment"
                      value={gainMode}
                      onChange={(e) => set({ level: e.target.value as Settings['level'] })}
                    >
                      <option value="off">Keep mix level</option>
                      <option value="peak">Peak normalize</option>
                      <option value="loudness">Target LUFS</option>
                    </select>
                  </Field>
                  {gainMode === 'peak' && (
                    <Field label="Peak target · dBFS">
                      <Num
                        label="Peak target"
                        min={-120}
                        max={0}
                        step={0.1}
                        value={settings.normalizeDb}
                        onSet={(normalizeDb) => set({ normalizeDb })}
                      />
                    </Field>
                  )}
                  {gainMode === 'loudness' && (
                    <Field label="Loudness · LUFS">
                      <Num
                        label="Target LUFS"
                        min={-70}
                        max={0}
                        step={0.1}
                        value={settings.loudnessLufs}
                        onSet={(loudnessLufs) => set({ loudnessLufs })}
                      />
                    </Field>
                  )}
                </div>
                <div className="delivery-pair">
                  <Toggle
                    label="True-peak ceiling"
                    value={settings.ceiling}
                    set={(ceiling) => set({ ceiling })}
                  />
                  {settings.ceiling && (
                    <Field label="Ceiling · dBTP">
                      <Num
                        label="Ceiling"
                        min={-120}
                        max={0}
                        step={0.1}
                        value={settings.ceilingDb}
                        onSet={(ceilingDb) => set({ ceilingDb })}
                      />
                    </Field>
                  )}
                </div>
                {settings.ceiling && (
                  <>
                    <div className="delivery-pair">
                      <Field label="Peak control">
                        <select
                          aria-label="Peak control"
                          value={settings.peakMode}
                          onChange={(e) => set({ peakMode: e.target.value as Settings['peakMode'] })}
                        >
                          <option value="gain">Fixed gain</option>
                          <option value="limit">Lookahead limiter</option>
                        </select>
                      </Field>
                      {settings.peakMode === 'limit' && (
                        <Field label="Release · ms">
                          <Num
                            label="Limiter release"
                            value={settings.releaseMs}
                            min={10}
                            max={2000}
                            onSet={(releaseMs) => set({ releaseMs })}
                          />
                        </Field>
                      )}
                    </div>
                    <small>
                      {settings.peakMode === 'limit'
                        ? 'Links both channels with 5 ms lookahead. Rechecks peaks before encoding.'
                        : 'Reduces the entire file by a fixed gain if necessary. This can lower the loudness target.'}
                    </small>
                  </>
                )}
              </>
            ) : (
              <small>
                Stems keep relative levels and bypass the master. For exact sums choose 32-bit float WAV and
                Master inputs.
              </small>
            )}
          </div>
          <div className="delivery-group">
            <h3>Encoding</h3>
            <Field label="Preset">
              <select
                aria-label="Preset"
                value={matching}
                onChange={(e) => {
                  const preset = presets[Number(e.target.value)]
                  if (preset) {
                    configure({ ...preset.settings })
                    setMeasured(undefined)
                    setPresetName(custom.includes(preset) ? preset.name : '')
                  }
                }}
              >
                {matching < 0 && <option value={-1}>Custom settings</option>}
                {presets.map(({ name }, i) => (
                  <option key={i} value={i}>
                    {name}
                  </option>
                ))}
              </select>
            </Field>
            <div className="delivery-pair">
              <Field label="Format">
                <select aria-label="Format" value={format} onChange={(e) => choose(e.target.value as Format)}>
                  {(Object.keys(formats) as Format[])
                    .filter((f) => ready(f) || f === format)
                    .map((f) => (
                      <option key={f} value={f}>
                        {formats[f]}
                      </option>
                    ))}
                </select>
              </Field>
              <Field label="Sample rate">
                <select
                  aria-label="Sample rate"
                  value={rate}
                  onChange={(e) => set({ rate: +e.target.value })}
                >
                  {rates(format).map((n) => (
                    <option key={n} value={n}>
                      {n / 1000} kHz
                    </option>
                  ))}
                </select>
              </Field>
            </div>
            <div className="delivery-pair">
              {isPCM(format) ? (
                <Field label="Bit depth">
                  <select
                    aria-label="Bit depth"
                    value={bits}
                    onChange={(e) => set({ bits: +e.target.value as Settings['bits'] })}
                  >
                    <option value={16}>16-bit PCM</option>
                    <option value={24}>24-bit PCM</option>
                    {format === 'wav' && <option value={32}>32-bit float</option>}
                  </select>
                </Field>
              ) : format === 'vorbis' ? (
                <Field label="Vorbis quality">
                  <Num
                    label="Vorbis quality"
                    min={-1}
                    max={10}
                    value={settings.quality}
                    onSet={(quality) => set({ quality })}
                  />
                </Field>
              ) : (
                <Field label="Bitrate">
                  <select
                    aria-label="Bitrate"
                    value={settings.bitrate}
                    onChange={(e) => set({ bitrate: +e.target.value })}
                  >
                    {bitrates(format).map((n) => (
                      <option key={n} value={n}>
                        {n} kbps
                      </option>
                    ))}
                  </select>
                </Field>
              )}
              <Field label="Channels">
                <select
                  aria-label="Channels"
                  value={channels}
                  onChange={(e) => set({ channels: e.target.value === '1' ? 1 : 2 })}
                >
                  <option value={2}>Stereo</option>
                  <option value={1}>Mono · L+R / 2</option>
                </select>
              </Field>
            </div>
            <div className="delivery-pair">
              {integer && (
                <Toggle label="TPDF dither" value={settings.dither} set={(dither) => set({ dither })} />
              )}
              {format === 'wav' && (
                <Toggle label="BWF time reference" value={settings.bwf} set={(bwf) => set({ bwf })} />
              )}
            </div>
            <small>
              {integer
                ? 'Integer samples clip above 0 dBFS. Dither is added once at final quantization when enabled.'
                : format === 'wav'
                  ? 'Float WAV preserves headroom above 0 dBFS.'
                  : 'Lossy encoding can raise peaks. Leave headroom before conversion.'}
            </small>
            {!capabilities && !error && <small role="status">Checking optional codecs locally…</small>}
            {checking && (
              <small role="status">
                Testing {formats[format]} at {rate} Hz · {channels === 1 ? 'mono' : 'stereo'}…
              </small>
            )}
            {error && <small className="delivery-warning">Optional codec check failed. {error}</small>}
            {(workerError || error || capabilities?.some((c) => !c.ok)) && (
              <div className="flex wrap">
                <Btn
                  title="Retry encoder tests"
                  onClick={() => {
                    setCapabilities(undefined)
                    setError('')
                    setRetry((n) => n + 1)
                  }}
                >
                  Retry encoder tests
                </Btn>
                {workerError && format !== 'wav' && (
                  <Btn title="Switch to PCM WAV" onClick={() => choose('wav')}>
                    Switch to PCM WAV
                  </Btn>
                )}
              </div>
            )}
            {capabilities?.some((c) => !c.ok) && (
              <details className="delivery-codecs">
                <summary>Unavailable formats</summary>
                {capabilities
                  .filter((c) => !c.ok)
                  .map((c) => (
                    <p key={c.format}>
                      {formats[c.format]} · {c.error}
                    </p>
                  ))}
              </details>
            )}
          </div>
        </div>
        <details>
          <summary>Processing, metadata and presets</summary>
          <div className="delivery-columns">
            <div className="delivery-group">
              <h3>Include in render</h3>
              <div className="delivery-pair">
                <Toggle
                  label="Clip gain and fades"
                  value={settings.clipGain}
                  set={(clipGain) => set({ clipGain })}
                />
                {!dry && (
                  <>
                    <Toggle label="Inserts" value={settings.inserts} set={(inserts) => set({ inserts })} />
                    <Toggle
                      label="Automation"
                      value={settings.automation}
                      set={(automation) => set({ automation })}
                    />
                    <Toggle label="Pan and width" value={settings.pan} set={(pan) => set({ pan })} />
                    <Toggle
                      label="Sends and returns"
                      value={settings.sends}
                      set={(sends) => set({ sends })}
                    />
                    <Toggle label="Unity gain" value={settings.unity} set={(unity) => set({ unity })} />
                    {!stem && (
                      <Toggle
                        label="Master processing"
                        value={settings.master}
                        set={(master) => set({ master })}
                      />
                    )}
                  </>
                )}
              </div>
              {cueOption && (
                <Toggle label="Bundle WAV and CUE in ZIP" value={task.cue} set={(cue) => change({ cue })} />
              )}
              {format === 'wav' && !!u.song.markers.length && (
                <Toggle
                  label="Embed markers and regions"
                  value={task.embedMarkers !== false}
                  set={(embedMarkers) => change({ embedMarkers })}
                />
              )}
              {format === 'wav' && settings.bwf && (
                <>
                  <Field label="Project start after midnight · 48 kHz frames">
                    <Num
                      label="Broadcast origin"
                      value={task.bwfOrigin ?? 0}
                      min={0}
                      step={0.0001}
                      onSet={(bwfOrigin) => change({ bwfOrigin })}
                    />
                  </Field>
                  <details className="delivery-codecs">
                    <summary>Broadcast Wave metadata</summary>
                    <div className="delivery-group">
                      {original && sourceOrigin !== undefined && sourceOrigin >= 0 && (
                        <>
                          <Btn
                            title="Copy source timing and credits"
                            onClick={() =>
                              change({
                                bwfOrigin: sourceOrigin,
                                broadcast: sourceFields(original.metadata),
                              })
                            }
                          >
                            Copy source timing and credits
                          </Btn>
                          <small>
                            {original.name} · Uses this clip's placement and trim as the project clock.
                          </small>
                        </>
                      )}
                      <Field label="Description">
                        <input
                          aria-label="Broadcast description"
                          maxLength={256}
                          placeholder="Use title"
                          value={task.broadcast?.description ?? ''}
                          onChange={(e) => setBroadcast({ description: e.target.value })}
                        />
                      </Field>
                      <Field label="Originator">
                        <input
                          aria-label="Broadcast originator"
                          maxLength={32}
                          placeholder="Use artist"
                          value={task.broadcast?.originator ?? ''}
                          onChange={(e) => setBroadcast({ originator: e.target.value })}
                        />
                      </Field>
                      <Field label="Originator reference">
                        <input
                          aria-label="Broadcast reference"
                          maxLength={32}
                          value={task.broadcast?.originatorReference ?? ''}
                          onChange={(e) => setBroadcast({ originatorReference: e.target.value })}
                        />
                      </Field>
                      <div className="delivery-pair">
                        <Field label="Date">
                          <input
                            aria-label="Broadcast date"
                            maxLength={10}
                            placeholder="YYYY-MM-DD"
                            value={task.broadcast?.originationDate ?? ''}
                            onChange={(e) => setBroadcast({ originationDate: e.target.value })}
                          />
                        </Field>
                        <Field label="Time">
                          <input
                            aria-label="Broadcast time"
                            maxLength={8}
                            placeholder="HH:MM:SS"
                            value={task.broadcast?.originationTime ?? ''}
                            onChange={(e) => setBroadcast({ originationTime: e.target.value })}
                          />
                        </Field>
                      </div>
                      <small>
                        Use ASCII for broadcast fields. Other characters become question marks. Verify credits
                        before sharing.
                      </small>
                    </div>
                  </details>
                </>
              )}
            </div>
            <div className="delivery-group">
              <div className="delivery-pair">
                {!stem && mode !== 'markers' && (
                  <Field label="Title">
                    <input
                      value={task.title}
                      maxLength={160}
                      onChange={(e) => change({ title: e.target.value })}
                    />
                  </Field>
                )}
                <Field label="Artist">
                  <input
                    value={task.artist}
                    maxLength={160}
                    onChange={(e) => change({ artist: e.target.value })}
                  />
                </Field>
              </div>
              {format !== 'aiff' && (
                <div className="delivery-pair">
                  <Field label="Album">
                    <input
                      value={task.album ?? ''}
                      maxLength={160}
                      onChange={(e) => change({ album: e.target.value })}
                    />
                  </Field>
                  {!stem && mode !== 'markers' && (
                    <Field label="Track number">
                      <input
                        type="number"
                        min={1}
                        max={65535}
                        placeholder="Optional"
                        value={task.trackNumber ?? ''}
                        onChange={(e) =>
                          change({ trackNumber: e.target.value ? Number(e.target.value) : undefined })
                        }
                      />
                    </Field>
                  )}
                </div>
              )}
              {supportsArt && (
                <div className="delivery-cover">
                  {task.artwork ? (
                    <div className="between">
                      <span title={task.artwork.name}>{task.artwork.name}</span>
                      <Btn title="Remove cover art" onClick={() => change({ artwork: undefined })}>
                        Remove cover art
                      </Btn>
                    </div>
                  ) : (
                    <Field label="Cover art · PNG or JPEG">
                      <input
                        type="file"
                        aria-label="Cover art"
                        accept="image/jpeg,image/png"
                        onChange={(e) => change({ artwork: e.target.files?.[0] })}
                      />
                    </Field>
                  )}
                  <small>Up to 4 MiB. Embedded unchanged with image metadata.</small>
                </div>
              )}
              <Field label="Preset name">
                <input
                  value={presetName}
                  maxLength={64}
                  placeholder="Encoding and processing settings"
                  onChange={(e) => setPresetName(e.target.value)}
                />
              </Field>
              <div className="flex wrap">
                <Btn
                  title="Save preset"
                  disabled={!presetName.trim()}
                  onClick={() => {
                    const name = presetName.trim()
                    const remaining = custom.filter((p) => p.name !== name)
                    if (remaining.length >= 32) return setNotice('Remove a preset before adding another.')
                    savePresets([...remaining, { name, settings }], 'Preset saved in this browser.')
                  }}
                >
                  Save preset
                </Btn>
                {custom.some((p) => p.name === presetName.trim()) && (
                  <Btn
                    title="Remove preset"
                    onClick={() =>
                      savePresets(
                        custom.filter((p) => p.name !== presetName.trim()),
                        'Preset removed.',
                      )
                    }
                  >
                    Remove preset
                  </Btn>
                )}
                {notice && <small role="status">{notice}</small>}
              </div>
            </div>
          </div>
        </details>
        {measured && (
          <div role="status" className="delivery-meter">
            <span>
              Integrated <b>{level(measured.lufs)} LUFS</b>
            </span>
            <span>
              True peak{' '}
              <b className={measured.truePeakDb > 0 ? 'hot' : ''}>{level(measured.truePeakDb)} dBTP</b>
            </span>
            <span>
              Peak <b>{level(measured.peakDb)} dBFS</b>
            </span>
            <span>
              RMS <b>{level(measured.rmsDb)} dBFS</b>
            </span>
            {measured.limiter && (
              <span>
                Max limiting <b>{measured.limiter.reductionDb.toFixed(2)} dB</b>
              </span>
            )}
            {measured.truePeakDb > 0 && (
              <Btn title="Set ceiling to minus 1 dBTP" onClick={() => set({ ceiling: true, ceilingDb: -1 })}>
                Set ceiling
              </Btn>
            )}
          </div>
        )}
        {problem && (
          <p role="alert" className="delivery-warning">
            {problem}
          </p>
        )}
        {needsFile && (
          <p role="alert" className="delivery-warning">
            Large render.{' '}
            {picker ? 'Use Save as to write directly to disk.' : 'Choose a shorter range in this browser.'}
          </p>
        )}
        <div className="delivery-actions">
          <div className="delivery-summary">
            {plan?.zip ? <FileArchive /> : <AudioLines />}
            <div>
              <strong title={filename}>{filename}</strong>
              {plan && (
                <small>
                  {plan.files.length > 1 && plan.files.length + ' files · '}
                  {clock(Math.round((frames * RATE) / rate))} · {frames.toLocaleString('en-US')} frames · ~
                  {bytes(plan.bytes)}
                </small>
              )}
            </div>
          </div>
          <div className="actions">
            {!stem && mode !== 'markers' && (
              <Btn title="Analyze mix" disabled={!!problem || checking} onClick={() => begin(false, true)}>
                Analyze
              </Btn>
            )}
            {picker && (
              <Btn title="Save as" disabled={!!problem || checking} onClick={() => begin(true)}>
                <FolderOpen />
                Save as…
              </Btn>
            )}
            <Btn
              title={action[mode]}
              className="primary"
              disabled={!!problem || !!needsFile || checking}
              onClick={() => begin(false)}
            >
              <Download />
              {action[mode]}
            </Btn>
          </div>
        </div>
      </div>
    </Dialog>
  )
}
