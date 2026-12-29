import { useEffect, useMemo, useRef, useState } from 'react'
import { Cpu, FileUp, Headphones, Plus, Power, Square } from 'lucide-react'
import { cleanName } from '../domain'
import { recording } from '../media'
import { RATE, type AudioClip, type Job } from '../model'
import { download, part } from '../session'
import { Btn, Dialog, type Props } from '../ui/common'
import { useAuditionSpace } from '../ui/audition-space'
import { audition, canMute, checked, print, type Stage } from '../webclap/project'
import { clipAudio } from '../webclap/prepare'
import type { Controls as Values } from '../webclap/device'
import { type WebClapPrint } from '../webclap/state'
import { Lab } from './client'
import { defaults, Controls } from './Controls'
import { id, effectDigest, maxSeconds, runtimeSize } from './kit'
import type { LabInfo } from './packets'
import '../webclap/webclap.css'
import './lab.css'

const title = 'Windows VST3 lab'
function Picker({
  file,
  accept,
  name,
  hint,
  disabled,
  assign,
}: {
  file?: File
  name: string
  hint: string
  accept: string
  disabled: boolean
  assign: (file: File) => void
}) {
  const input = useRef<HTMLInputElement>(null)
  return (
    <div className="lab-picker">
      <input
        hidden
        type="file"
        ref={input}
        accept={accept}
        aria-label={name + ' file'}
        disabled={disabled}
        onChange={(e) => {
          const file = e.target.files?.[0]
          if (file) assign(file)
          e.target.value = ''
        }}
      />
      <Btn title={name} onClick={() => input.current?.click()} disabled={disabled}>
        <FileUp size={14} />
        {name}
      </Btn>
      {file ? <span title={file.name}>{file.name}</span> : <small>{hint}</small>}
    </div>
  )
}
function Elapsed() {
  const [seconds, set] = useState(0)
  useEffect(() => {
    const start = performance.now()
    const timer = setInterval(() => set(Math.floor((performance.now() - start) / 1000)), 500)
    return () => clearInterval(timer)
  }, [])
  return (
    <span>
      {Math.floor(seconds / 60)}m {String(seconds % 60).padStart(2, '0')}s
    </span>
  )
}
export function LabPanel({ u }: Props) {
  const [lab] = useState(() => new Lab())
  const [kit, setKit] = useState<File>()
  const [device, setDevice] = useState<File>()
  const [error, fail] = useState('')
  const [opening, progress] = useState('')
  const [message, notify] = useState('')
  const [info, ready] = useState<LabInfo>()
  const [values, adjust] = useState<Values>({})
  const [ramp, automate] = useState<Values>({})
  const [stage, setStage] = useState<Stage>()
  const [mute, replace] = useState(true)
  const [keep, stay] = useState(false)
  const [selection, select] = useState(u.selected[0])
  const [boot, startTime] = useState(0)
  const handle = useRef<AbortController | undefined>(undefined)
  const project = useRef(u.project)
  const choices = useMemo(
    () =>
      u.song.tracks.flatMap((track) =>
        track.clips
          .filter((clip): clip is AudioClip => clip.kind === 'audio')
          .map((clip) => ({ track, clip })),
      ),
    [u.song],
  )
  const source = choices.find((c) => c.clip.id === selection) ?? choices[0]
  const clip = source?.clip,
    blocked = !!u.job || u.capture.busy || u.midi.recording || u.live.recording
  const reason = !clip
    ? 'Select an audio clip before rendering.'
    : clip.length > maxSeconds * RATE
      ? 'Split out up to 60 seconds of audio.'
      : ''
  const allowed = source && canMute(u.song, source)
  const saved = u.clip?.kind === 'audio' ? u.clip.vstPrint : undefined
  const pair = useMemo(() => (stage ? audition(stage) : undefined), [stage])
  const live = typeof AudioWorkletNode !== 'undefined' && typeof AudioContext !== 'undefined'
  const playing = u.pairOwner === 'vst3'
  const name = cleanName((clip?.name ?? 'Audio') + ' · Open Utility').slice(0, 135)
  useEffect(
    () => () => {
      handle.current?.abort()
      lab.close()
      u.endAudition('vst3')
    },
    [u, lab],
  )
  function clear() {
    u.endAudition('vst3')
    setStage(undefined)
    fail('')
    notify('')
  }
  function release() {
    clear()
    handle.current?.abort()
    handle.current = undefined
    lab.close()
    progress('')
    ready(undefined)
    adjust({})
    automate({})
    notify('Guest released. No Windows processing is running.')
  }
  function setFiles(files: File[]) {
    if (info || opening) return
    clear()
    for (const file of files) {
      if (file.name.toLowerCase().endsWith('.mxvm')) setKit(file)
      else if (/\.(vst3|zip)$/i.test(file.name)) setDevice(file)
      else fail('Drop the reviewed .mxvm kit and the Open Utility Windows plug-in ZIP.')
    }
  }
  function choose(k: 'kit' | 'device', file: File) {
    clear()
    if (k === 'kit') setKit(file)
    else setDevice(file)
  }
  async function launch() {
    if (!kit || !device || blocked || opening || info) return
    clear()
    if (u.playing) u.stop()
    const token = (handle.current = new AbortController())
    progress('Checking the selected files')
    try {
      const result = await lab.start(kit, device, token.signal, progress)
      if (token.signal.aborted) return
      startTime(result.elapsed)
      ready(result.info)
      adjust(defaults(result.info))
      automate({})
    } catch (e) {
      if (!token.signal.aborted) fail(e instanceof Error ? e.message : 'Could not open the test host.')
    } finally {
      if (handle.current === token) {
        progress('')
        handle.current = undefined
      }
    }
  }
  function change(next: Values, end: Values) {
    clear()
    adjust(next)
    automate(end)
  }
  function restore(recipe: WebClapPrint) {
    if (!info) return
    try {
      if (recipe.plugin !== id || recipe.digest !== effectDigest)
        throw Error('The print was made by a different build.')
      change({ ...defaults(info), ...checked(info, recipe.params) }, checked(info, recipe.ramp, true))
      if (choices.some((c) => c.clip.id === recipe.source)) select(recipe.source)
      else notify('Restored the settings. Choose a replacement source clip.')
    } catch (e) {
      fail(e instanceof Error ? e.message : 'Review the controls.')
    }
  }
  function work(label: string, fn: (job: Job) => Promise<void>) {
    if (blocked) return
    u.endAudition('vst3')
    fail('')
    notify('')
    void u.work(label, async (job) => {
      try {
        await fn(job)
      } catch (e) {
        if (!lab.remaining) ready(undefined)
        if (job.signal?.aborted) notify('Render cancelled. Your original clip is unchanged.')
        else fail(e instanceof Error ? e.message : 'Processing failed.')
      }
    })
  }
  function render() {
    if (!info || !source || !clip || reason) return
    setStage(undefined)
    work('Render Open Utility locally', async (job) => {
      if (!job.signal) throw Error('A cancellable render is required.')
      const original = await clipAudio(u.song, u.sources, clip, part(job, 0, 3))
      job.signal.throwIfAborted()
      const out = await lab.render(original.channels, values, ramp, job.signal)
      job.signal.throwIfAborted()
      if (u.project !== project.current || u.panel !== 'vst3')
        throw Error('The source changed. Reopen the lab.')
      setStage({
        item: source,
        original,
        rendered: { ...out, latency: 0, info },
        recipe: {
          version: 1,
          plugin: id,
          name: 'Open Utility',
          source: clip.id,
          digest: effectDigest,
          params: values,
          ramp,
          tail: 0,
        },
      })
    })
  }
  function save(add: boolean) {
    if (!stage) return
    work(add ? 'Add Windows VST3 print' : 'Save VST3 WAV', async (job) => {
      const media = await recording(stage.rendered.pcm, name + '.wav', job)
      job.signal?.throwIfAborted()
      if (!add) return download(media.blob, media.asset.name)
      if (u.project !== project.current || u.panel !== 'vst3')
        throw Error('The source changed. Reopen the lab.')
      const old = u.song
      let result: ReturnType<typeof print> | undefined
      u.edit(
        'Print Open Utility',
        (s) => {
          result = print(s, stage, media.asset, !!allowed && mute, 'vstPrint')
        },
        [media],
      )
      if (u.song === old || !result) return
      if (!keep) {
        u.select(result.id, result.clip)
        u.open()
        u.alert('Open Utility print added. The original remains available.')
      } else {
        project.current = u.project
        select(stage.item.clip.id)
        setStage(undefined)
        notify('Print added. The guest is ready for another clip.')
      }
    })
  }
  function listen(mode: 'a' | 'b' | 'difference', frame?: number) {
    if (pair) void u.run(() => u.auditionPair(pair.a, pair.b, mode, 0, pair.range, 'vst3', pair.extra, frame))
  }
  useAuditionSpace(u, 'vst3', pair, live && pair ? listen : undefined)
  const unsupported =
    typeof WebAssembly === 'undefined' || typeof Worker === 'undefined' || !globalThis.crypto?.subtle
  return (
    <Dialog
      u={u}
      title={title}
      wide
      footer={
        <div className="wc-footer">
          {info ? (
            <>
              <div className="wc-row">
                {stage && live ? (
                  <>
                    <Btn
                      title="A · Source"
                      active={playing && u.auditionMode === 'a'}
                      onClick={() => listen('a')}
                    >
                      A · Source
                    </Btn>
                    <Btn
                      title="B · Print"
                      active={playing && u.auditionMode === 'b'}
                      onClick={() => listen('b')}
                    >
                      <Headphones size={14} />B · Print
                    </Btn>
                    <Btn
                      title="Difference"
                      active={playing && u.auditionMode === 'difference'}
                      onClick={() => listen('difference')}
                    >
                      Difference
                    </Btn>
                    {playing && (
                      <Btn title="Stop VST3 preview" onClick={() => u.endAudition('vst3')}>
                        <Square />
                      </Btn>
                    )}
                  </>
                ) : (
                  <small>{!stage ? 'Active only in this dialog' : 'Save WAV to review the result.'}</small>
                )}
              </div>
              <div className="wc-row">
                {stage ? (
                  <>
                    <Btn title="Save WAV" onClick={() => save(false)} disabled={blocked}>
                      Save WAV
                    </Btn>
                    <Btn
                      title="Add print track"
                      onClick={() => save(true)}
                      disabled={blocked || u.files.readOnly}
                      className="primary"
                    >
                      <Plus size={15} />
                      Add print track
                    </Btn>
                  </>
                ) : (
                  <Btn
                    title="Render preview"
                    onClick={render}
                    disabled={blocked || !!reason || !lab.remaining}
                    className="primary"
                  >
                    Render preview
                  </Btn>
                )}
              </div>
            </>
          ) : (
            <>
              <small>
                {opening
                  ? 'No project audio is sent during startup.'
                  : 'Both files are checked locally before startup.'}
              </small>
              {opening ? (
                <Btn title="Cancel startup" onClick={release}>
                  Cancel startup
                </Btn>
              ) : (
                <Btn
                  title="Start local lab"
                  disabled={!kit || !device || blocked || unsupported}
                  className="primary"
                  onClick={() => void launch()}
                >
                  Start local lab
                </Btn>
              )}
            </>
          )}
        </div>
      }
    >
      <div className="wc-shell lab-shell">
        {info ? (
          <>
            <div className="wc-toolbar">
              <div className="wc-row">
                <span className="lab-ok">Ready</span>
                <small>
                  Windows x64 · Started in {(boot / 1000).toFixed(1)} s · CPU paused between renders
                </small>
              </div>
              <Btn title="Stop lab" disabled={blocked} onClick={release}>
                <Power size={14} />
                Stop lab
              </Btn>
            </div>
            <div className="wc-grid">
              <section className="lab-clip">
                <h3>Offline print</h3>
                <label>
                  Source clip
                  <select
                    aria-label="VST3 source clip"
                    value={clip?.id ?? ''}
                    onChange={(e) => {
                      clear()
                      select(e.target.value)
                    }}
                  >
                    {!clip && <option value="">No audio clips</option>}
                    {choices.map((c) => (
                      <option key={c.clip.id} value={c.clip.id}>
                        {c.track.name}
                        {c.track.name === c.clip.name ? '' : ' · ' + c.clip.name} ·{' '}
                        {(c.clip.start / RATE).toFixed(2)} s
                      </option>
                    ))}
                  </select>
                </label>
                {reason ? (
                  <small className="wc-warn">{reason}</small>
                ) : (
                  <small>{(clip.length / RATE).toFixed(2)} s · 48 kHz stereo · Before track effects</small>
                )}
                {allowed && (
                  <label>
                    <input type="checkbox" checked={mute} onChange={(e) => replace(e.target.checked)} /> Mute
                    source on print
                  </label>
                )}
                <label>
                  <input type="checkbox" checked={keep} onChange={(e) => stay(e.target.checked)} /> Keep lab
                  open after printing
                </label>
                {saved && (
                  <Btn title="Use VST3 print settings" onClick={() => restore(saved)}>
                    Use VST3 print settings
                  </Btn>
                )}
                <small>
                  The print stays playable after closing. Only numeric controls are stored with it. Closing
                  the lab releases the guest.
                </small>
                {!lab.remaining && <small className="wc-warn">Restart after 128 passes to continue.</small>}
              </section>
              <Controls info={info} values={values} ramp={ramp} set={change} />
            </div>
            {stage && (
              <div className="wc-result" role="status">
                <strong>{stage.rendered.peak ? 'Print ready' : 'Silent output'}</strong>
                <span>
                  {Math.round(stage.rendered.spent)} ms in guest · {stage.rendered.pcm.channels[0].length}{' '}
                  frames
                </span>
                <span>
                  {stage.rendered.peak
                    ? (20 * Math.log10(stage.rendered.peak)).toFixed(1) + ' dBFS'
                    : 'Silence'}
                  {stage.rendered.gainDb ? ' · Trim ' + stage.rendered.gainDb + ' dB' : ''}
                </span>
              </div>
            )}
          </>
        ) : (
          <>
            <div className="lab-intro">
              <Cpu aria-hidden="true" size={25} />
              <div>
                <h3>Open Utility · Windows x64</h3>
                <p>
                  Experimental offline rendering of a single verified VST3 effect. Process up to one minute of
                  stereo audio, compare the result and add a separate track.
                </p>
              </div>
            </div>
            <section
              className="lab-files"
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.stopPropagation()
                e.preventDefault()
                setFiles(Array.from(e.dataTransfer.files))
              }}
            >
              <h3>Choose the two local files</h3>
              <Picker
                name="Choose runtime"
                file={kit}
                disabled={!!opening}
                accept=".mxvm"
                assign={(file) => choose('kit', file)}
                hint={'mixelry-x64.mxvm · ' + (runtimeSize / 1024 ** 2).toFixed(1) + ' MiB · developer kit'}
              />
              <Picker
                name="Choose effect"
                file={device}
                disabled={!!opening}
                accept=".zip,.vst3"
                assign={(file) => choose('device', file)}
                hint="Open Utility 0.5.0 · Windows plug-in ZIP or the inner x64 .vst3 file"
              />
              <small>
                Drop both files here or choose them individually. The runtime is built locally from the
                developer sources. Other VST versions, arbitrary DLLs and plug-in windows are unsupported.
              </small>
            </section>
            {opening ? (
              <div className="lab-progress" role="status">
                <progress aria-label="Guest startup" />
                <strong>{opening}</strong>
                <Elapsed />
              </div>
            ) : (
              <small>
                Allow about 90–120 seconds for first launch and at least 1 GiB of free memory plus browser
                overhead. Each render reuses the open guest. Nothing starts until you choose Start local lab.
              </small>
            )}
            {unsupported && (
              <p className="wc-warn">
                Use a recent desktop browser with WebAssembly, workers and a secure context.
              </p>
            )}
          </>
        )}
        {message && <p role="status">{message}</p>}
        {error && (
          <p role="alert" className="wc-warn">
            {error}
          </p>
        )}
      </div>
    </Dialog>
  )
}
