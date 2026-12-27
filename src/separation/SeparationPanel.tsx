import { useEffect, useRef, useState } from 'react'
import { Check, Download, FolderOpen, LockKeyhole, Split } from 'lucide-react'
import { Btn, Dialog, type Props } from '../ui/common'
import { message, preference, remember } from '../studio'
import { offlineReady, offlineSeparationReady, setOfflineSeparation } from '../storage/offline'
import { spaceInfo } from '../storage'
import { PAIR, selectModels, sourceShape } from './model'
import { estimate } from './project'
import './separation.css'

// A successful, explicitly selected pair can be reused within this tab.
// Files are reverified for every request. No permission or weight is persisted.
let selectedInTab: File[] = []

export function SeparationPanel({ u }: Props) {
  const clip = u.clip
  const file = clip?.kind === 'audio' ? u.library.get(clip.assetId) : undefined
  const [models, setModels] = useState<File[]>(selectedInTab)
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
    }
  }, [])

  let problem = ''
  if (u.files.readOnly) problem = u.files.readOnlyReason
  else if (u.capture.busy || u.job)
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
  if (!file || problem)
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
          Estimate vocals and accompaniment from the complete original file. Two new muted tracks follow this
          clip’s timing, edits and fades. The original stays unchanged.
        </p>
        <div className="source-model">
          <h3>Spleeter 2stems · FP32</h3>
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
          <p>
            {models.length
              ? 'Both files selected. Their checksums are verified before inference.'
              : 'Choose the two ONNX files you have permission to use. Keep them on this device for future sessions.'}
          </p>
          <div className="flex wrap">
            <Btn title="Choose model files" disabled={working} onClick={() => input.current?.click()}>
              <FolderOpen />
              {models.length ? 'Change model files' : 'Choose both files'}
            </Btn>
            {!!models.length && (
              <Btn
                title="Forget model files"
                onClick={() => {
                  selectedInTab = []
                  setModels([])
                }}
              >
                Forget files
              </Btn>
            )}
          </div>
          <details>
            <summary>Which files work?</summary>
            <p>
              Use the FP32 pair from this model repository at revision 7001ba3. The combined download is 75
              MiB.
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
                ? 'The separation runtime is available offline. Keep your two model files separately.'
                : 'Cache the optional 27.6 MiB runtime' +
                  (core ? '' : ' and the offline studio') +
                  '. Reopen the studio before disconnecting.'}
            </p>
            <Btn
              title={cached ? 'Remove separation cache' : 'Cache separation runtime'}
              disabled={working}
              onClick={() => void install()}
            >
              {cached ? <Check /> : <Download />}
              {working ? 'Updating…' : cached ? 'Remove optional runtime' : 'Cache for offline use'}
            </Btn>
          </details>
        )}
        {error && (
          <p className="hot" role="alert">
            {error}
          </p>
        )}
        {!!models.length && (
          <div className="actions">
            <Btn
              title="Estimate sources"
              className="primary"
              disabled={working}
              onClick={() =>
                void u.run(() =>
                  estimate(u, models, gpu, () => {
                    selectedInTab = models
                  }),
                )
              }
            >
              <Split />
              Estimate sources
            </Btn>
          </div>
        )}
      </div>
    </Dialog>
  )
}
