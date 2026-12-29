import { useEffect, useRef, useState } from 'react'
import { Check, Download, FolderOpen, Headphones, LockKeyhole, Split } from 'lucide-react'
import { Btn, Dialog, type Props } from '../ui/common'
import { message, preference, remember } from '../studio'
import { offlineReady, offlineSeparationReady, setOfflineSeparation } from '../storage/offline'
import { spaceInfo } from '../storage'
import {
  MODEL_BYTES,
  MODEL_REVISION,
  PAIR,
  FOUR_BYTES,
  FOUR_REVISION,
  FOUR,
  fourRoles,
  checkSelection,
  sourceShape,
  type ModelInput,
  type SetName,
} from './model'
import { downloadModels, type DownloadProgress } from './download'
import { estimate, prepareSources, sourceInput, stillCurrent, type SourcePreview } from './project'
import { SourceReview } from './SourceReview'
import './separation.css'

// Never put models in the project, browser storage or service worker cache.
// Keep only a verified set or the user's last successful local selection.
let selectedInTab: ModelInput[] = []
const tabSet = (): SetName => (selectedInTab.length === 4 ? 'four' : 'pair')

export function SeparationPanel({ u }: Props) {
  const clip = u.clip
  const file = clip?.kind === 'audio' ? u.library.get(clip.assetId) : undefined
  const [set, setMode] = useState<SetName>(tabSet)
  const four = set === 'four'
  const modelBytes = four ? FOUR_BYTES : MODEL_BYTES
  const downloadSize = Math.round(modelBytes / 1024 ** 2) + ' MiB'
  const [models, setModels] = useState(selectedInTab)
  const [progress, setProgress] = useState<DownloadProgress>()
  const [preview, setPreview] = useState<SourcePreview>()
  const [preparing, setPreparing] = useState(false)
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

  if (preview) return <SourceReview u={u} preview={preview} back={() => setPreview(undefined)} />

  let problem = ''
  if (u.files.readOnly) problem = u.files.readOnlyReason
  else if (u.capture.busy || u.midi.recording || u.live.recording || (u.job && !request.current))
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

  const size = (file.asset.frames * file.asset.channels * 4 + 56) * (four ? 4 : 2)
  function changeSet(next: SetName) {
    if (next === set || request.current) return
    setMode(next)
    setModels(tabSet() === next ? selectedInTab : [])
    setError('')
  }
  const select = (files: File[]) => {
    if (!files.length) return
    setError('')
    try {
      checkSelection(files, set)
      setModels(files)
    } catch (error) {
      setModels([])
      setError(message(error))
    }
  }
  const start = (inputs: ModelInput[]) =>
    u.run(() =>
      estimate(u, inputs, gpu, () => {
        selectedInTab = inputs
      }),
    )

  const begin = async (review: boolean) => {
    if (working || request.current || !u.writable()) return
    const controller = new AbortController()
    request.current = controller
    const before = u.project
    setError('')
    try {
      const inputs = models.length ? models : await downloadModels(controller.signal, setProgress, set)
      controller.signal.throwIfAborted()
      if (u.panel !== 'separation') return
      if (u.project !== before || u.selected.length !== 1 || u.clip?.id !== clip.id)
        throw Error('The selection changed. Select the original clip and try again.')
      if (!models.length) selectedInTab = inputs
      setModels(inputs)
      setProgress(undefined)
      if (!review && !four) {
        await start(inputs)
        return
      }
      const input = sourceInput(u)
      setPreparing(true)
      await u.work('Preparing source preview', async (job) => {
        const cancel = () => controller.abort()
        job.signal?.addEventListener('abort', cancel, { once: true })
        try {
          controller.signal.throwIfAborted()
          const ready = await prepareSources(input, inputs, gpu, { ...job, signal: controller.signal }, set)
          controller.signal.throwIfAborted()
          if (u.panel !== 'separation') return
          if (!stillCurrent(u, input)) throw Error('The selection changed. Separate the current clip again.')
          selectedInTab = inputs
          setPreview(ready)
        } catch (error) {
          if (!controller.signal.aborted) setError(message(error))
        } finally {
          job.signal?.removeEventListener('abort', cancel)
        }
      })
    } catch (error) {
      if (!controller.signal.aborted) setError(message(error))
    } finally {
      if (request.current === controller) {
        request.current = undefined
        setProgress(undefined)
        setPreparing(false)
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
  const previewAction = four && !models.length ? 'Download & preview' : 'Preview & choose'
  const forgetAction = inMemory ? 'Forget models' : 'Forget model files'
  const cacheAction = working ? 'Updating…' : cached ? 'Remove separation cache' : 'Cache separation runtime'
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
        <div className="source-sets" role="group" aria-label="Separation model">
          <Btn
            title="Two parts"
            active={!four}
            disabled={working || !!progress || preparing}
            onClick={() => changeSet('pair')}
          >
            Two parts
          </Btn>
          <Btn
            title="Four parts · experimental"
            active={four}
            disabled={working || !!progress || preparing}
            onClick={() => changeSet('four')}
          >
            Four parts · experimental
          </Btn>
        </div>
        <p>
          {four
            ? 'Estimate vocals, drums, bass and other instruments from the full recording. Preview before inserting. Experimental results may bleed, particularly on vocals.'
            : 'Separate vocals and accompaniment from the full recording. Preview individual parts or add both muted in one step. Your original audio is kept.'}
        </p>
        <div className="source-model">
          <div className="between wrap">
            <h3>{four ? 'Spleeter 4stems · FP32' : 'Spleeter 2stems · FP32'}</h3>
            {inMemory ? (
              <span className="model-ready">
                <Check /> Ready in this tab
              </span>
            ) : (
              <small>{models.length ? models.length + ' files selected' : downloadSize}</small>
            )}
          </div>
          {four && <small>Best-Practice conversion · allow 600 MiB or more of working memory.</small>}
          {selectedInTab.length > 0 && tabSet() !== set && (
            <small>Loading a new set replaces the models currently in this tab.</small>
          )}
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
          {preparing ? (
            <div className="model-transfer">
              <span role="status">Preparing preview · {Math.round((u.job?.progress ?? 0) * 100)}%</span>
              <progress aria-label="Preparing source preview" value={u.job?.progress ?? 0} max={1} />
              <Btn title="Cancel separation" onClick={() => request.current?.abort()}>
                Cancel separation
              </Btn>
            </div>
          ) : progress ? (
            <div className="model-transfer">
              <div className="between wrap">
                <span role="status">{status}…</span>
                <small>
                  {(progress.received / 1024 ** 2).toFixed(1)} / {downloadSize}
                </small>
              </div>
              <progress aria-label="Model download" value={progress.received} max={modelBytes} />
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
                    ? 'All selected files will be verified before processing.'
                    : 'Hugging Face supplies the models on request. They stay in this tab until you forget them, reload or close it.'}
              </p>
              <Btn
                title={previewAction}
                className={four ? 'primary' : 'source-review-open'}
                disabled={working}
                onClick={() => void begin(true)}
              >
                {four && !models.length ? <Download /> : <Headphones />}
                {previewAction}
              </Btn>
              <div className="flex wrap model-actions">
                {!four &&
                  (models.length ? (
                    <Btn
                      title="Estimate sources"
                      className="primary"
                      disabled={working}
                      onClick={() => void begin(false)}
                    >
                      <Split /> Estimate sources
                    </Btn>
                  ) : (
                    <Btn
                      title="Download & separate"
                      className="primary"
                      disabled={working}
                      onClick={() => void begin(false)}
                    >
                      <Download /> Download &amp; separate
                    </Btn>
                  ))}
                {!inMemory && (
                  <Btn title="Choose model files" disabled={working} onClick={() => input.current?.click()}>
                    <FolderOpen />
                    Choose model files
                  </Btn>
                )}
                {!!models.length && (
                  <Btn
                    title={forgetAction}
                    disabled={working}
                    onClick={() => {
                      selectedInTab = []
                      setModels([])
                      setError('')
                    }}
                  >
                    {forgetAction}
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
              Choose the original FP32 files from revision{' '}
              {(four ? FOUR_REVISION : MODEL_REVISION).slice(0, 7)}. You can use local files without
              connecting to Hugging Face.
            </p>
            <code>
              {four ? 'Best-Practice/spleeter-4stems-onnx' : 'csukuangfj/sherpa-onnx-spleeter-2stems'}
            </code>
            {four ? (
              <>
                {fourRoles.map((role) => (
                  <code key={role}>
                    {role}.onnx · SHA-256 {FOUR[role].digest.slice(0, 12)}…
                  </code>
                ))}
                <p>
                  Deezer Spleeter weights · MIT. Best-Practice conversion based on sherpa-onnx · Apache 2.0.
                  The model estimates frequencies up to 11 kHz. Higher frequencies use the average mask. Real
                  music quality has not been independently assessed.
                </p>
              </>
            ) : (
              <>
                <p>Hugging Face · vocals.onnx and accompaniment.onnx</p>
                <small>
                  SHA-256 prefixes · {PAIR.vocals.digest.slice(0, 10)} and{' '}
                  {PAIR.accompaniment.digest.slice(0, 10)}
                </small>
                <p>
                  Deezer Spleeter · sherpa-onnx conversion. Estimates may contain bleed. Frequencies above 11
                  kHz stay in the accompaniment.
                </p>
              </>
            )}
            <p>Model files are excluded from projects and offline storage.</p>
          </details>
        </div>
        {typeof navigator.gpu !== 'undefined' && (
          <label>
            <input
              type="checkbox"
              checked={gpu}
              disabled={!!progress || preparing}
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
              title={cacheAction}
              disabled={working || !!progress || preparing}
              onClick={() => void install()}
            >
              {cached ? <Check /> : <Download />}
              {cacheAction}
            </Btn>
          </details>
        )}
      </div>
    </Dialog>
  )
}
