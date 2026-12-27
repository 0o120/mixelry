import { useEffect, useRef, useState } from 'react'
import { Download, X } from 'lucide-react'
import { clock, extent } from '../../domain'
import { endFrame } from '../../engine/graph'
import { RATE } from '../../model'
import { download, pickers } from '../../session'
import { FALLBACK_LIMIT } from '../cache'
import { Btn, Field, Num, type Props } from '../../ui/common'
import { safeName } from '../delivery'
import { openAlignedAudio } from '../ExportPanel'
import {
  renderPicture,
  renderPictureToHandle,
  resetVideoChoices,
  videoChoices,
  type Container,
  type MovieOptions,
  type VideoChoice,
} from './jobs'
import { pictureCount } from './items'

const labels = { mp4: 'MP4 · H.264', webm: 'WebM · VP9' }
const sound = { mp4: 'AAC', webm: 'Opus' }

export function VideoExport({ u, close }: Props & { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [options, setOptions] = useState<VideoChoice[]>()
  const [preferred, setPreferred] = useState<Container>('mp4')
  const [error, setError] = useState('')
  const [width, setWidth] = useState<MovieOptions['width']>(1280)
  const [bitrate, setBitrate] = useState(6)
  const [span, setSpan] = useState('full')
  const [tail, setTail] = useState(false)
  const [name, setName] = useState(safeName(u.song.name))
  const [testing, setTesting] = useState(true)
  const [retry, setRetry] = useState(0)
  const hasAudio = u.song.tracks.some((t) => t.clips.length)
  const fps = u.song.pictureRate || 30
  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  useEffect(() => {
    const controller = new AbortController()
    setTesting(true)
    setError('')
    void videoChoices(
      { width, fps, bitrate: Math.round(bitrate * 1e6), withAudio: hasAudio },
      { signal: controller.signal },
    )
      .then((choices) => {
        if (!controller.signal.aborted) setOptions(choices)
      })
      .catch((e) => {
        if (!controller.signal.aborted) {
          setOptions(undefined)
          setError(e instanceof Error ? e.message : String(e))
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setTesting(false)
      })
    return () => controller.abort()
  }, [width, fps, bitrate, hasAudio, retry])
  const choices = options?.filter((option) => option.ok) ?? []
  const format = choices.find((option) => option.format === preferred)?.format ?? choices[0]?.format
  const last = hasAudio && tail ? endFrame(u.song, u.sources) : extent(u.song)
  const range =
    span === 'selection' && u.range ? u.range : span === 'loop' ? u.song.loop : { start: 0, end: last }
  const duration = range.end - range.start
  const frames = pictureCount(duration, fps)
  const estimatedBytes = Math.ceil(((bitrate * 1e6 + (hasAudio ? 192000 : 0)) * duration) / RATE / 8)
  const estimate = Math.ceil(estimatedBytes / 1e6)
  const large = estimatedBytes > FALLBACK_LIMIT
  const direct = !!pickers.showSaveFilePicker
  const blocked = testing || !name.trim() || duration <= 0 || !!u.audition
  const print = (native: boolean) => {
    if (!format || blocked) return
    const { song, sources, project, blobs } = u
    const filename = safeName(name.replace(/\.(webm|mp4)$/i, '')) + '.' + format
    close()
    void u.work('Render video', async (job) => {
      const settings: MovieOptions = {
        range,
        format,
        width,
        fps,
        bitrate: Math.round(bitrate * 1e6),
      }
      const handle = native ? await pickers.showSaveFilePicker?.({ suggestedName: filename }) : undefined
      const movie = handle
        ? await renderPictureToHandle(song, sources, project.assets, blobs, settings, handle, job)
        : await renderPicture(song, sources, project.assets, blobs, settings, job)
      job.signal?.throwIfAborted()
      if ('blob' in movie && movie.blob instanceof Blob) download(movie.blob, filename)
      const clipped = movie.report?.clipped
      u.alert(
        (handle ? 'Video saved · ' : 'Video download requested · ') +
          movie.videoFrames +
          ' frames' +
          (clipped ? ' · ' + clipped + ' audio samples above 0 dBFS' : ''),
        !!clipped,
      )
    })
  }
  return (
    <dialog
      aria-label="Export video"
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <div className="dialog-title">
        <h2>Export video</h2>
        <Btn title="Close video export" onClick={close}>
          <X />
        </Btn>
      </div>
      <div className="dialog-content">
        {error && <p role="alert">{error}</p>}
        {testing && <p role="status">Testing local encoders and decoders…</p>}
        {!testing && options && !choices.length && (
          <p role="alert">
            Local video encoding is unavailable. Try a smaller size or another browser.
            {hasAudio && ' You can save an aligned Broadcast Wave file.'}
          </p>
        )}
        <div className="picture-pair">
          <Field label="Range">
            <select aria-label="Video range" value={span} onChange={(e) => setSpan(e.target.value)}>
              <option value="full">Entire project</option>
              {u.range && <option value="selection">Selection</option>}
              <option value="loop">Loop</option>
            </select>
          </Field>
          {span === 'full' && hasAudio && (
            <label>
              <input type="checkbox" checked={tail} onChange={(e) => setTail(e.target.checked)} /> Include
              effect tails
            </label>
          )}
        </div>
        {format && (
          <>
            <Field label="File name">
              <input value={name} maxLength={90} onChange={(e) => setName(e.target.value)} />
            </Field>
            <Field label="Video format">
              <select
                aria-label="Video format"
                value={format}
                onChange={(e) => setPreferred(e.target.value as Container)}
              >
                {choices.map(({ format: f }) => (
                  <option key={f} value={f}>
                    {labels[f]}
                    {hasAudio ? ' + ' + sound[f] : ' · silent'}
                  </option>
                ))}
              </select>
            </Field>
          </>
        )}
        <div className="picture-pair">
          <Field label="Resolution">
            <select
              aria-label="Resolution"
              value={width}
              onChange={(e) => {
                const value = +e.target.value as MovieOptions['width']
                setWidth(value)
                setBitrate(value === 640 ? 2 : value === 1280 ? 6 : 12)
              }}
            >
              {[640, 1280, 1920].map((w) => (
                <option key={w} value={w}>
                  {w} × {(w * 9) / 16}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Video bitrate · Mbps">
            <Num label="Video bitrate" value={bitrate} min={0.3} max={30} step={0.1} onSet={setBitrate} />
          </Field>
        </div>
        <p>
          {clock(duration)} · {frames.toLocaleString('en-US')} frames at {Number(fps.toFixed(3))} fps · ~
          {estimate} MB
        </p>
        <small>
          {hasAudio
            ? 'Uses the master mix at 48 kHz stereo. Leave headroom for encoding.'
            : 'This project has no soundtrack. The output contains only picture.'}
        </small>
        {!testing &&
          options
            ?.filter((o) => !o.ok)
            .map((o) => (
              <small key={o.format}>
                {labels[o.format]} · {o.error}
              </small>
            ))}
        {!testing && (!choices.length || error) && (
          <Btn
            title="Retry video codecs"
            onClick={() => {
              resetVideoChoices()
              setRetry((n) => n + 1)
            }}
          >
            Retry video codecs
          </Btn>
        )}
        {large && (
          <p role="alert">
            {direct
              ? 'Choose Save video as to stream directly.'
              : 'Use a shorter range or lower bitrate for a browser download.'}
          </p>
        )}
        {u.audition && <p role="alert">End the current comparison before exporting.</p>}
        <div className="actions">
          {hasAudio && (
            <Btn
              title="Export aligned WAV"
              onClick={() => {
                close()
                openAlignedAudio(u, range.start, range.end)
              }}
            >
              Export aligned WAV
            </Btn>
          )}
          {format && (
            <>
              {direct && (
                <Btn title="Save video as" disabled={blocked} onClick={() => print(true)}>
                  Save video as
                </Btn>
              )}
              <Btn
                title="Render video"
                className="primary"
                disabled={blocked || large}
                onClick={() => print(false)}
              >
                <Download /> Render video
              </Btn>
            </>
          )}
        </div>
      </div>
    </dialog>
  )
}
