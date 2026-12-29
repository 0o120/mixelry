import { useEffect, useMemo, useRef, useState } from 'react'
import { Blocks, Download, FileUp, Headphones, Plus, Square } from 'lucide-react'
import { cleanName } from '../domain'
import { recording } from '../media'
import { RATE, type Job } from '../model'
import { download } from '../session'
import { Btn, Dialog, Num, type Props } from '../ui/common'
import { webclapBytes } from './bundle'
import type { Controls, DeviceInfo } from './device'
import { request } from './jobs'
import { Parameters } from './Parameters'
import { prepare } from './prepare'
import { audition, canMute, checked, print, sources, type Stage } from './project'
import type { Loaded } from './run'
import { maxFrames, validateWebClap, type WebClapPrint } from './state'
import { vocalModule } from './vocal-built'
import { useAuditionSpace } from '../ui/audition-space'
import './webclap.css'

const standalone = () => new Blob([vocalModule], { type: 'application/octet-stream' })
const vocalName = 'mixelry-vocal-tune.wclap'
const message = (e: unknown) => (e instanceof Error ? e.message : 'This plug-in could not be loaded.')
type Module = Loaded & { name: string; file: Blob }
type Settings = { values: Controls; ramp: Controls }
const initial: Settings = { values: {}, ramp: {} }
function readableSeconds(frames: number) {
  return (frames / RATE).toFixed(2) + ' s'
}
function controls(info: DeviceInfo) {
  return Object.fromEntries(info.params.filter((p) => !p.readonly).map((p) => [p.id, p.value]))
}
export function WebClapPanel({ u }: Props) {
  const [chosen, pick] = useState<File>()
  const [loaded, setModule] = useState<Module>()
  const [selected, select] = useState('')
  const [info, setInfo] = useState<DeviceInfo>()
  const [settings, edit] = useState<Settings>(initial)
  const [clipId, chooseClip] = useState(u.selected[0])
  const [tail, setTail] = useState(0)
  const [mute, muteClip] = useState(true)
  const [stage, show] = useState<Stage>()
  const [error, fail] = useState('')
  const [state, setState] = useState<Uint8Array>()
  const [notice, announce] = useState('')
  const upload = useRef<HTMLInputElement>(null),
    preset = useRef<HTMLInputElement>(null),
    binary = useRef<HTMLInputElement>(null)
  const project = useRef(u.project)
  const active = useRef<AbortController | null>(null)
  const saved = u.clip?.kind === 'audio' ? u.clip.webclap : undefined
  const choices = useMemo(() => (info ? sources(u.song, info) : []), [info, u.song])
  const source = choices.find((v) => v.clip.id === clipId) ?? choices[0]
  const pair = useMemo(() => (stage ? audition(stage) : undefined), [stage])
  const comparing = u.pairOwner === 'webclap'
  const working = !!u.job || u.capture.busy || u.midi.recording || u.live.recording
  const plugin = loaded?.catalog.find((d) => d.id === selected)
  const block = !source
    ? info?.notes
      ? 'Select or create a MIDI clip for this instrument.'
      : 'Import an audio clip to process it.'
    : source.clip.length > maxFrames
      ? 'Split out a passage of up to 120 seconds.'
      : ''
  const keep = !!source && canMute(u.song, source)
  const switchable = !!saved && !!loaded && saved.digest === loaded.hash && saved.plugin === info?.plugin.id
  const name = cleanName((source?.clip.name ?? 'Clip') + ' · ' + (info?.plugin.name ?? 'WebCLAP')).slice(
    0,
    135,
  )
  function invalidate() {
    u.endAudition('webclap')
    show(undefined)
    fail('')
    announce('')
  }
  function change(values: Controls, ramp: Controls) {
    invalidate()
    edit({ values, ramp })
  }
  useEffect(
    () => () => {
      active.current?.abort()
      u.endAudition('webclap')
    },
    [u],
  )
  function run(label: string, action: (job: Job) => Promise<void>) {
    if (working) return
    u.endAudition('webclap')
    fail('')
    announce('')
    void u.work(label, async (task) => {
      const controller = (active.current = new AbortController())
      const cancel = () => controller.abort()
      task.signal?.addEventListener('abort', cancel, { once: true })
      try {
        task.signal?.throwIfAborted()
        await action({ ...task, signal: controller.signal })
      } catch (e) {
        if (!controller.signal.aborted) fail(message(e))
        else if (u.panel === 'webclap') announce('Cancelled. The original clip is unchanged.')
      } finally {
        task.signal?.removeEventListener('abort', cancel)
        active.current = null
      }
    })
  }
  function clear() {
    invalidate()
    setModule(undefined)
    setInfo(undefined)
    setState(undefined)
    select('')
    pick(undefined)
    edit(initial)
  }
  function local(file?: File) {
    if (!file) return
    clear()
    if (!file.size || file.size > webclapBytes) return fail('Choose a WebCLAP file up to 32 MiB.')
    if (/\.(?:clap|vst3?|dll|exe|component|so|dylib)$/i.test(file.name))
      return fail(
        'Desktop plug-ins require a native host. Choose a WebCLAP build (.wclap, .wasm or .wclap.tar.gz).',
      )
    pick(file)
  }
  function install(info: DeviceInfo) {
    setInfo(info)
    edit({ values: controls(info), ramp: {} })
    setTail(
      info.tail === undefined ? (info.notes ? 1 : 0) : Math.min(10, Math.ceil((10 * info.tail) / RATE) / 10),
    )
    const all = sources(u.song, info)
    const first =
      all.find((x) => x.clip.id === u.selected[0]) ??
      (info.notes ? all.find((x) => x.clip.kind === 'midi') : undefined) ??
      all[0]
    chooseClip(first?.clip.id ?? '')
  }
  function open(id: string) {
    if (!loaded) return
    invalidate()
    select(id)
    setInfo(undefined)
    setState(undefined)
    run('Inspect WebCLAP controls', async (job) => {
      const info = await request(loaded.file, { op: 'describe', id, params: {} }, job)
      job.signal?.throwIfAborted()
      install(info)
    })
  }
  function load(file: Blob, name: string) {
    clear()
    run('Load WebCLAP locally', async (job) => {
      // Snapshot once. A file replaced on disk cannot silently become the
      // executable behind an earlier approval.
      const data = new Blob([await file.arrayBuffer()])
      job.signal?.throwIfAborted()
      const result = await request(data, { op: 'scan' }, job)
      job.signal?.throwIfAborted()
      setModule({ ...result, file: data, name })
      const key =
        (saved?.digest === result.hash ? result.catalog.find((d) => d.id === saved.plugin) : undefined)?.id ??
        result.catalog.find((d) => d.features.includes('audio-effect') || d.features.includes('instrument'))
          ?.id ??
        result.catalog[0].id
      select(key)
      const info = await request(data, { op: 'describe', id: key, params: {} }, job)
      job.signal?.throwIfAborted()
      install(info)
    })
  }
  function recipe(): WebClapPrint {
    if (!info || !source || !loaded) throw Error('Load a device and choose a source clip.')
    const result: WebClapPrint = {
      version: 1,
      plugin: info.plugin.id,
      name: info.plugin.name,
      digest: loaded.hash,
      source: source.clip.id,
      params: settings.values,
      ramp: settings.ramp,
      tail,
    }
    validateWebClap(result)
    return result
  }
  function recall(data: WebClapPrint, fromClip = false) {
    validateWebClap(data)
    if (!info || !loaded || info.plugin.id !== data.plugin || data.digest !== loaded.hash)
      throw Error('Load the same WebCLAP file and device used for these settings.')
    change(checked(info, data.params), checked(info, data.ramp, true))
    setTail(data.tail)
    setState(undefined)
    const origin = choices.find((v) => v.clip.id === data.source)
    if (fromClip && origin) chooseClip(origin.clip.id)
    announce(
      fromClip && !origin
        ? 'Settings loaded. Choose the source clip manually.'
        : 'Controls and ramps restored. Review before rendering.',
    )
  }
  function build() {
    if (!loaded || !source || !info) return
    invalidate()
    run('Render WebCLAP', async (job) => {
      const output = await prepare(loaded.file, u.song, u.sources, source, info, recipe(), job, state)
      job.signal?.throwIfAborted()
      if (project.current !== u.project || u.panel !== 'webclap')
        throw Error('The project changed. Reopen WebCLAP plug-ins.')
      // A host can provide a raw slider while the device displays
      // frequency, decibels or another mapped unit. Refresh from the
      // actual configured values, never infer a display scale.
      const readback = output.rendered.info
      setInfo(readback)
      const observed = controls(readback)
      if (
        Object.entries(settings.values).some(
          ([id, v]) =>
            observed[+id] !== undefined && Math.abs(observed[+id] - v) > Math.max(1e-5, Math.abs(v) * 1e-5),
        )
      ) {
        announce(
          'The device adjusted some requested values. The controls show its starting values for this print.',
        )
        edit({ ...settings, values: observed })
        output.recipe = { ...output.recipe, params: observed }
      }
      show(output)
    })
  }
  function save(printTrack: boolean) {
    if (!stage) return
    run(printTrack ? 'Add WebCLAP print' : 'Save WebCLAP audio', async (job) => {
      const file = await recording(stage.rendered.pcm, name + '.wav', job)
      job.signal?.throwIfAborted()
      if (!printTrack) return download(file.blob, file.asset.name)
      if (project.current !== u.project || u.panel !== 'webclap')
        throw Error('The project changed. Render the plug-in again.')
      let result: ReturnType<typeof print> | undefined
      const before = u.song
      u.edit(
        'Print ' + stage.recipe.name,
        (s) => {
          result = print(s, stage, file.asset, mute && keep)
        },
        [file],
      )
      if (result && u.song !== before) {
        u.select(result.id, result.clip)
        u.open()
        u.alert('WebCLAP print added. The source clip stays in the project.')
      }
    })
  }
  function importPreset(file?: File) {
    if (!file) return
    run('Read WebCLAP settings', async (job) => {
      if (file.size > 64 * 1024) throw Error('Settings exceed the 64 KiB limit.')
      const text = await file.text()
      job.signal?.throwIfAborted()
      recall(JSON.parse(text))
    })
  }
  function saveState() {
    if (!loaded || !info) return
    run('Save device state', async (job) => {
      const bytes = await request(
        loaded.file,
        { op: 'save', id: selected, params: settings.values, state },
        job,
      )
      job.signal?.throwIfAborted()
      download(new Blob([bytes.slice()]), cleanName(info.plugin.name) + '.wclapstate')
    })
  }
  function restoreState(file?: File) {
    if (!file || !loaded || !info) return
    run('Read device state', async (job) => {
      if (!file.size || file.size > 1024 * 1024) throw Error('Choose device state up to 1 MiB.')
      const data = new Uint8Array(await file.arrayBuffer())
      const restored = await request(
        loaded.file,
        { op: 'describe', id: selected, params: {}, state: data },
        job,
      )
      job.signal?.throwIfAborted()
      invalidate()
      setState(data)
      setInfo(restored)
      edit({ values: controls(restored), ramp: {} })
      announce('Device state loaded for this session. Prints save numeric controls only.')
    })
  }
  const live = typeof AudioContext !== 'undefined' && typeof AudioWorkletNode !== 'undefined'
  useAuditionSpace(u, 'webclap', pair, pair && live ? (mode, frame) => void listen(mode, frame) : undefined)
  async function listen(mode: 'a' | 'b' | 'difference', frame?: number) {
    if (!pair) return
    try {
      await u.auditionPair(pair.a, pair.b, mode, 0, pair.range, 'webclap', pair.extra, frame)
    } catch (e) {
      fail(message(e))
    }
  }
  return (
    <Dialog
      u={u}
      title="WebCLAP plug-ins"
      wide
      footer={
        <div className="wc-footer">
          <div className="wc-row">
            {live && stage?.original && (
              <Btn
                title="A · Source"
                active={comparing && u.auditionMode === 'a'}
                onClick={() => void listen('a')}
              >
                A · Source
              </Btn>
            )}
            {stage && !live && <small>Playback unavailable here. Save a WAV to review it.</small>}
            {stage && live && (
              <Btn
                title={stage.original ? 'B · Print' : 'Play print'}
                active={comparing && u.auditionMode === 'b'}
                onClick={() => void listen('b')}
              >
                <Headphones size={14} />
                {stage.original ? 'B · Print' : 'Play print'}
              </Btn>
            )}
            {live && stage?.original && (
              <Btn
                title="Difference"
                active={comparing && u.auditionMode === 'difference'}
                onClick={() => void listen('difference')}
              >
                Difference
              </Btn>
            )}
            {comparing && (
              <Btn title="Stop WebCLAP preview" onClick={() => u.endAudition('webclap')}>
                <Square />
              </Btn>
            )}
            {!stage && <small>Local worker · No plug-in code stored in projects</small>}
          </div>
          <div className="wc-row">
            {!loaded ? (
              <Btn
                title="Choose WebCLAP file"
                className="primary"
                disabled={working}
                onClick={() => upload.current?.click()}
              >
                <FileUp size={15} />
                Choose WebCLAP file
              </Btn>
            ) : stage ? (
              <>
                <Btn title="Save WAV" onClick={() => save(false)} disabled={working}>
                  Save WAV
                </Btn>
                <Btn
                  title="Add print track"
                  className="primary"
                  disabled={working || u.files.readOnly}
                  onClick={() => save(true)}
                >
                  <Plus size={15} />
                  Add print track
                </Btn>
              </>
            ) : (
              <Btn
                title="Render preview"
                className="primary"
                onClick={build}
                disabled={!!block || !info || working}
              >
                Render preview
              </Btn>
            )}
          </div>
        </div>
      }
    >
      <div className="wc-shell">
        <input
          ref={upload}
          aria-label="WebCLAP file"
          type="file"
          hidden
          accept=".wclap,.wasm,.tar.gz,.gz"
          onChange={(e) => {
            local(e.target.files?.[0])
            e.target.value = ''
          }}
        />
        <input
          ref={preset}
          aria-label="WebCLAP settings file"
          type="file"
          hidden
          accept=".json"
          onChange={(e) => {
            importPreset(e.target.files?.[0])
            e.target.value = ''
          }}
        />
        <input
          ref={binary}
          aria-label="WebCLAP state file"
          type="file"
          hidden
          accept=".wclapstate"
          onChange={(e) => {
            restoreState(e.target.files?.[0])
            e.target.value = ''
          }}
        />
        {!loaded ? (
          <div className="wc-welcome">
            <section
              className="wc-load"
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault()
                e.stopPropagation()
                if (!working) local(e.dataTransfer.files[0])
              }}
            >
              <Blocks size={29} />
              <h3>{chosen?.name ?? 'Drop a WebCLAP file here'}</h3>
              {chosen ? (
                <>
                  <p>
                    Only load plug-ins you trust. Loading runs the WebAssembly module locally. It gets no
                    network, device or file access.
                  </p>
                  <div className="wc-row">
                    <Btn
                      title="Load in worker"
                      className="primary"
                      disabled={working}
                      onClick={() => load(chosen, chosen.name)}
                    >
                      Load in worker
                    </Btn>
                    <Btn title="Remove file" disabled={working} onClick={() => pick(undefined)}>
                      Remove file
                    </Btn>
                  </div>
                </>
              ) : (
                <>
                  <p>
                    Use an effect on an audio clip or play a MIDI clip through an instrument. Review the sound
                    before adding a separate audio track.
                  </p>
                  <small>.wclap · .wasm · .wclap.tar.gz · Up to 32 MiB</small>
                </>
              )}
            </section>
            <section>
              <h3>Try mixelry Vocal tune</h3>
              <p>
                Run our pitch processor as a WebCLAP effect. Download the same self-contained file for other
                compatible hosts.
              </p>
              <div className="wc-row">
                <Btn title="Load Vocal tune" disabled={working} onClick={() => load(standalone(), vocalName)}>
                  Load Vocal tune
                </Btn>
                <Btn title="Download Vocal tune" onClick={() => download(standalone(), vocalName)}>
                  <Download size={14} />
                  Download Vocal tune
                </Btn>
              </div>
              <Btn title="Open Vocal studio" onClick={() => u.open('vocal')}>
                Open Vocal studio
              </Btn>
              <small>For live input and mix automation, use the built-in insert in Vocal studio.</small>
            </section>
          </div>
        ) : (
          <>
            <div className="wc-toolbar">
              <label>
                Device{' '}
                <select
                  aria-label="WebCLAP device"
                  disabled={working}
                  value={selected}
                  onChange={(e) => open(e.target.value)}
                >
                  {loaded.catalog.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
              <small>
                {plugin?.vendor} · {plugin?.version || 'No version'}
              </small>
              <Btn title="Unload plug-in" disabled={working} onClick={clear}>
                Unload plug-in
              </Btn>
            </div>
            {info && (
              <div className="wc-grid">
                <section>
                  <h3>{info.notes ? 'Instrument and notes' : 'Audio effect'}</h3>
                  <small>
                    {loaded.name} · {loaded.hash.slice(0, 10)}
                    {loaded.legacy ? ' · Unversioned ABI' : ''}
                  </small>
                  <div className="wc-row">
                    <span>
                      {info.input || '–'} in · {info.output} out
                    </span>
                    <span>
                      {info.notes?.toUpperCase()} {info.notes ? 'notes · ' : ''}
                      {((1000 * info.latency) / RATE).toFixed(1)} ms delay
                    </span>
                  </div>
                  <label>
                    Source clip
                    <select
                      aria-label="WebCLAP source"
                      disabled={!choices.length}
                      value={source?.clip.id ?? ''}
                      onChange={(e) => {
                        invalidate()
                        chooseClip(e.target.value)
                      }}
                    >
                      {!choices.length && <option value="">No matching clip</option>}
                      {choices.map((v) => (
                        <option key={v.clip.id} value={v.clip.id}>
                          {v.clip.kind === 'midi' ? 'MIDI' : 'Audio'} · {v.track.name}
                          {v.track.name === v.clip.name ? '' : ' · ' + v.clip.name} ·{' '}
                          {(v.clip.start / RATE).toFixed(2)} s
                        </option>
                      ))}
                    </select>
                  </label>
                  {block ? (
                    <p className="wc-warn">{block}</p>
                  ) : (
                    <small>
                      {readableSeconds(source.clip.length)} ·{' '}
                      {source.clip.kind === 'midi' ? 'Timed note events' : 'Clip audio before track effects'}
                    </small>
                  )}
                  <label className="wc-tail">
                    Tail after clip{' '}
                    <Num
                      label="Tail seconds"
                      value={tail}
                      min={0}
                      max={10}
                      step={0.1}
                      digits={3}
                      onSet={(value) => {
                        invalidate()
                        setTail(value)
                      }}
                    />
                    s
                  </label>
                  {keep ? (
                    <label>
                      <input type="checkbox" checked={mute} onChange={(e) => muteClip(e.target.checked)} />{' '}
                      Mute source when adding print
                    </label>
                  ) : (
                    <small>The original clip keeps its current mute state.</small>
                  )}
                  <details>
                    <summary>Settings and device state</summary>
                    <div className="wc-row">
                      <Btn
                        title="Save settings"
                        disabled={working || !source}
                        onClick={() =>
                          download(
                            new Blob([JSON.stringify(recipe())], { type: 'application/json' }),
                            name + '.webclap.json',
                          )
                        }
                      >
                        Save settings
                      </Btn>
                      <Btn title="Load settings" disabled={working} onClick={() => preset.current?.click()}>
                        Load settings
                      </Btn>
                      {info.state && (
                        <>
                          <Btn title="Save device state" disabled={working} onClick={saveState}>
                            Save device state
                          </Btn>
                          <Btn
                            title="Load device state"
                            disabled={working}
                            onClick={() => binary.current?.click()}
                          >
                            Load device state
                          </Btn>
                        </>
                      )}
                    </div>
                    <small>
                      Settings hold numeric controls and ramps. Device state is optional and specific to this
                      plug-in. Only load state from trusted sources.
                    </small>
                  </details>
                </section>
                <section className="wc-control-panel">
                  <Parameters
                    key={selected}
                    params={info.params}
                    values={settings.values}
                    ramp={settings.ramp}
                    change={change}
                  />
                </section>
              </div>
            )}
          </>
        )}
        {!loaded && (
          <small>
            Use browser builds. Desktop .vst3, .dll and .clap files are unsupported. mixelry uses its own
            controls and ignores bundled interfaces.
          </small>
        )}
        {saved && (
          <div className="wc-row">
            <small>
              Selected print · {saved.name} · {saved.digest.slice(0, 10)}.{' '}
              {switchable ? '' : 'Load the matching device to reuse controls.'}
            </small>
            {switchable && (
              <Btn
                title="Use print settings"
                onClick={() => {
                  try {
                    recall(saved, true)
                  } catch (e) {
                    fail(message(e))
                  }
                }}
              >
                Use print settings
              </Btn>
            )}
          </div>
        )}
        {error && (
          <p role="alert" className="wc-warn">
            {error}
          </p>
        )}
        {notice && <p role="status">{notice}</p>}
        {stage && (
          <div className="wc-result" role="status">
            <strong>{stage.rendered.peak ? 'Print ready' : 'Silent print · review settings'}</strong>
            <span>
              {readableSeconds(stage.rendered.pcm.channels[0].length)} · {stage.rendered.latency} samples
              compensated · {Math.round(stage.rendered.spent)} ms render
            </span>
            <span>
              {stage.rendered.peak ? (20 * Math.log10(stage.rendered.peak)).toFixed(1) + ' dBFS' : 'Silent'}
              {stage.rendered.gainDb ? ' · New track trim ' + stage.rendered.gainDb + ' dB' : ''}
            </span>
          </div>
        )}
      </div>
    </Dialog>
  )
}
