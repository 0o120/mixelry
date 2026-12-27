import { useEffect, useRef, useState } from 'react'
import { Check, Download, FolderOpen, LockKeyhole, Split } from 'lucide-react'
import { Btn, Dialog, type Props } from '../ui/common'
import { message, preference, remember } from '../studio'
import { offlineReady, offlineSeparationReady, setOfflineSeparation } from '../storage/offline'
import { spaceInfo } from '../storage'
import { MODEL_BYTES, MODEL_REVISION, PAIR, selectModels, sourceShape, type ModelInput } from './model'
import { downloadModels, type DownloadProgress } from './download'
import { estimate } from './project'
import './separation.css'

// Never put models in the project, browser storage or service worker cache.
// Keep only a verified pair or the user's last successful local selection.
let selectedInTab: ModelInput[] = []
const downloadSize = Math.round(MODEL_BYTES / 1024 ** 2) + ' MiB'

export function SeparationPanel({ u }: Props) {
  const clip = u.clip
  const file = clip?.kind === 'audio' ? u.library.get(clip.assetId) : undefined
  const [models, setModels] = useState(selectedInTab)
  const [progress, setProgress] = useState<DownloadProgress>()
  const request = useRef<AbortController | undefined>(undefined)
  const [error, setError] = useState('')
  const [gpu, setGpu] = useState(preference('separationGpu', false))
  const [cached, setCached] = useState<boolean>()
  const [core, setCore] = useState(false)
  const [space, setSpace] = useState(0)
  const [working, setWorking] = useState(false)
  const input = useRef<HTMLInputElement>(null)

  useEffect(() => {
    let live = true
    void Promise.all([offlineReady(), offlineSeparationReady(), spaceInfo()]).then(
      ([enabled, extra, info]) => {
        if (!live) return
        setCached(extra)
        setCore(enabled)
        setSpace(info.quota ? Math.max(1, info.quota - info.usage) : 0)
      },
    )
    return () => {
      live = false
      request.current?.abort()
      request.current = undefined
    }
  }, [])

  let problem = ''
  if (u.files.readOnly) problem = u.files.readOnlyReason
  else if (u.capture.busy || u.midi.recording || u.live.recording || u.job)
    problem = 'Finish recording or rendering before starting source separation.'
  else if (u.selected.length !== 1 || !file) problem = 'Select a single audio clip in the arrangement first.'
  else if (u.audition) problem = 'End the version comparison before editing.'
  else {
    try {
      sourceShape(file.pcm)
    } catch (error) {
      problem = message(error)
    }
  }
  if (!file || !clip || problem)
    return (
      <Dialog title="Separate source" u={u}>
        <p>{problem}</p>
        <div className="actions">
          <Btn title="Return to arrangement" onClick={() => u.open()}>
            Return to arrangement
          </Btn>
        </div>
      </Dialog>
    )

  const size = file.asset.frames * file.asset.channels * 8 + 112
  const select = (files: File[]) => {
    if (!files.length) return
    setError('')
    try {
      selectModels(files)
      setModels(files)
    } catch (error) {
      setModels([])
      setError(message(error))
    }
  }
  const start = (pair: ModelInput[]) =>
    u.run(() =>
      estimate(u, pair, gpu, () => {
        selectedInTab = pair
      }),
    )

  const download = async () => {
    if (working || request.current || !u.writable()) return
    const controller = new AbortController()
    request.current = controller
    const before = u.project
    setError('')
    try {
      const pair = await downloadModels(controller.signal, setProgress)
      controller.signal.throwIfAborted()
      if (u.panel !== 'separation') return
      if (u.project !== before || u.selected.length !== 1 || u.clip?.id !== clip.id)
        throw Error('The selection changed. Select the original clip and try again.')
      selectedInTab = pair
      setModels(pair)
      await start(pair)
    } catch (error) {
      if (!controller.signal.aborted) setError(message(error))
    } finally {
      if (request.current === controller) {
        request.current = undefined
        setProgress(undefined)
      }
    }
  }

  const install = async () => {
    setWorking(true)
    setError('')
    try {
      await setOfflineSeparation(!cached)
      setCached(await offlineSeparationReady())
      setCore(await offlineReady())
    } catch (error) {
      setError(message(error))
    } finally {
      setWorking(false)
    }
  }

  const inMemory = models[0] instanceof ArrayBuffer
  const status = progress && (progress.checking ? 'Verifying ' : 'Downloading ') + progress.role + ' model'
  return (
    <Dialog title="Separate source" u={u}>
      <div className="source-estimator">
        <div className="source-original">
          <Split />
          <div>
            <strong>{file.asset.name}</strong>
            <small>
              {(file.asset.frames / file.asset.rate).toFixed(2)} s ·{' '}
              {file.asset.channels === 1 ? 'Mono' : 'Stereo'} · {file.asset.rate.toLocaleString()} Hz
            </small>
          </div>
        </div>
        <p>
          Separate the full recording into vocals and accompaniment. Both tracks start muted and follow the
          selected clip’s timing. The original stays unchanged.
        </p>
        <div className="source-model">
          <div className="between wrap">
            <h3>Spleeter 2stems · FP32</h3>
            {inMemory ? (
              <span className="model-ready">
                <Check /> Ready in this tab
              </span>
            ) : (
              <small>{models.length ? '2 files selected' : downloadSize}</small>
            )}
          </div>
          <input
            ref={input}
            type="file"
            multiple
            hidden
            aria-label="Local ONNX model files"
            accept=".onnx"
            onChange={(event) => {
              select([...(event.currentTarget.files ?? [])])
              event.currentTarget.value = ''
            }}
          />
          {progress ? (
            <div className="model-transfer">
              <div className="between wrap">
                <span role="status">{status}…</span>
                <small>
                  {(progress.received / 1024 ** 2).toFixed(1)} / {downloadSize}
                </small>
              </div>
              <progress aria-label="Model download" value={progress.received} max={MODEL_BYTES} />
              <Btn title="Cancel download" onClick={() => request.current?.abort()}>
                Cancel download
              </Btn>
            </div>
          ) : (
            <>
              <p>
                {inMemory
                  ? 'The models are in memory. Reloading or closing this tab clears them.'
                  : models.length
                    ? 'Both files will be verified before processing.'
                    : 'Download both models from Hugging Face and start separating. They stay in memory until you reload or close this tab.'}
              </p>
              <div className="flex wrap model-actions">
                {models.length ? (
                  <Btn
                    title="Estimate sources"
                    className="primary"
                    disabled={working}
                    onClick={() => void start(models)}
                  >
                    <Split /> Estimate sources
                  </Btn>
                ) : (
                  <Btn
                    title="Download & separate"
                    className="primary"
                    disabled={working}
                    onClick={() => void download()}
                  >
                    <Download /> Download &amp; separate
                  </Btn>
                )}
                {!inMemory && (
                  <Btn title="Choose model files" disabled={working} onClick={() => input.current?.click()}>
                    <FolderOpen />
                    {models.length ? 'Change files' : 'Choose local files'}
                  </Btn>
                )}
                {!!models.length && (
                  <Btn
                    title={inMemory ? 'Forget models' : 'Forget model files'}
                    disabled={working}
                    onClick={() => {
                      selectedInTab = []
                      setModels([])
                      setError('')
                    }}
                  >
                    {inMemory ? 'Forget models' : 'Forget files'}
                  </Btn>
                )}
              </div>
            </>
          )}
          {error && (
            <p className="hot" role="alert">
              {error}
            </p>
          )}
          <details>
            <summary>Which files work?</summary>
            <p>
              Choose the FP32 pair from revision {MODEL_REVISION.slice(0, 7)}. You can use local files without
              connecting to Hugging Face.
            </p>
            <code>csukuangfj/sherpa-onnx-spleeter-2stems</code>
            <p>Hugging Face · vocals.onnx and accompaniment.onnx</p>
            <small>
              SHA-256 prefixes · {PAIR.vocals.digest.slice(0, 10)} and{' '}
              {PAIR.accompaniment.digest.slice(0, 10)}
            </small>
            <p>
              Model parameters remain outside the project. Estimates may contain bleed. Frequencies above 11
              kHz stay in the accompaniment.
            </p>
          </details>
        </div>
        {typeof navigator.gpu !== 'undefined' && (
          <label>
            <input
              type="checkbox"
              checked={gpu}
              disabled={!!progress}
              onChange={(e) => {
                setGpu(e.target.checked)
                remember('separationGpu', e.target.checked)
              }}
            />{' '}
            Try WebGPU with automatic CPU fallback
          </label>
        )}
        <small className="flex">
          <LockKeyhole />
          Local processing · no uploads · {(size / 1024 ** 2).toFixed(1)} MiB of new audio
        </small>
        {space > 0 && space < size && (
          <p role="alert" className="hot">
            Low browser storage. Back up this project and free space before separating.
          </p>
        )}
        {cached !== undefined && navigator.serviceWorker && (
          <details>
            <summary>Offline runtime{cached ? ' · installed' : ''}</summary>
            <p>
              {cached
                ? 'The runtime is ready offline. To start offline after reloading, choose your own local model files.'
                : 'Cache the optional 27.6 MiB runtime' +
                  (core ? '' : ' and the offline studio') +
                  '. Models are separate. Keep your own model files for offline starts.'}
            </p>
            <Btn
              title={cached ? 'Remove separation cache' : 'Cache separation runtime'}
              disabled={working || !!progress}
              onClick={() => void install()}
            >
              {cached ? <Check /> : <Download />}
              {working ? 'Updating…' : cached ? 'Remove optional runtime' : 'Cache for offline use'}
            </Btn>
          </details>
        )}
      </div>
    </Dialog>
  )
}
