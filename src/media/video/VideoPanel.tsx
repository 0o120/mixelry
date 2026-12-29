import { memo, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import {
  ChevronLeft,
  ChevronRight,
  CopyPlus,
  Diamond,
  Eye,
  EyeOff,
  FileVideo,
  Link2,
  Scissors,
  Trash2,
  Type,
  Unlink,
} from 'lucide-react'
import { clamp, clock, extent } from '../../domain'
import { RATE } from '../../model'
import { Btn, drag, Field, Num, type Props } from '../../ui/common'
import {
  atKey,
  changeStyle,
  cutPicture,
  detachPicture,
  duplicatePicture,
  insertTitle,
  putKey,
  removePicture,
  resizePicture,
  shiftPicture,
} from './edit'
import { lastPicture } from './import'
import { interpolate, pictures, setFade, startOf, steppedFrame, timecode, type Item } from './items'
import { PictureRenderer } from './scene'
import { VideoExport } from './VideoExport'
import { openAlignedAudio } from '../ExportPanel'
import type { PictureControls, PictureStyle } from './types'
import './video.css'

const rates = [12, 15, 24000 / 1001, 24, 25, 30000 / 1001, 30, 48, 50, 60000 / 1001, 60]
function fpsText(value: number) {
  return Number(value.toFixed(3)).toString()
}
function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

function Screen({ u, items, fps, duration }: Props & { items: Item[]; fps: number; duration: number }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const position = useRef<HTMLOutputElement>(null)
  const slider = useRef<HTMLInputElement>(null)
  const [error, setError] = useState('')
  // Audio edits should not destroy active video decoders. A changed layer
  // list invalidates only the paint, while a different project replaces readers.
  const latest = useRef(items)
  useEffect(() => {
    latest.current = items
  }, [items])
  useEffect(() => {
    const display = canvas.current!
    const g = display.getContext('2d')
    const back = document.createElement('canvas')
    back.width = display.width
    back.height = display.height
    const ctx = back.getContext('2d')
    if (!g || !ctx) return
    const renderer = new PictureRenderer(u.project.assets, u.blobs)
    let shown: Item[] | undefined
    let closed = false,
      id = 0,
      painted = -1,
      busy = false
    function update() {
      if (closed) return
      id = requestAnimationFrame(update)
      const frame = u.cursor()
      const tick = Math.floor(((frame + 0.5) * fps) / RATE)
      const key = u.playing ? Math.round((tick * RATE) / fps) : frame
      const scene = latest.current
      if (busy || (painted === key && shown === scene)) return
      shown = scene
      painted = key
      if (position.current) position.current.textContent = timecode(frame, fps)
      if (slider.current) {
        slider.current.value = String(frame)
        slider.current.style.setProperty(
          '--value',
          clamp((100 * frame) / Number(slider.current.max), 0, 100) + '%',
        )
      }
      busy = true
      void renderer
        .paint(ctx!, scene, key)
        .then(() => {
          if (closed || latest.current !== scene) return
          g!.drawImage(back, 0, 0)
          setError('')
        })
        .catch((e) => {
          if (!closed) setError(errorText(e))
        })
        .finally(() => {
          busy = false
        })
    }
    update()
    return () => {
      closed = true
      cancelAnimationFrame(id)
      renderer.close()
    }
  }, [u, u.project.assets, u.blobs, fps])
  function step(direction: number) {
    if (u.playing) u.stop()
    u.seekVisible(steppedFrame(u.cursor(), fps, direction))
  }
  return (
    <section className="picture-screen" aria-label="Picture preview">
      <div className="picture-display">
        <canvas width={640} height={360} aria-label="Project picture" ref={canvas} />
        {error && <p role="alert">{error}</p>}
        {!items.length && (
          <Btn title="Add video or still" onClick={() => u.files.choose()}>
            <FileVideo />
            Add video or still
          </Btn>
        )}
      </div>
      <input
        type="range"
        min={0}
        max={duration}
        step={1}
        defaultValue={u.cursor()}
        ref={slider}
        aria-label="Picture position"
        onChange={(e) => {
          if (u.playing) u.stop()
          u.seekVisible(+e.target.value)
        }}
      />
      <div className="between">
        <Btn title="Previous frame" onClick={() => step(-1)}>
          <ChevronLeft />
        </Btn>
        <output
          ref={position}
          className="mono"
          aria-label="Picture timecode"
          title="Non-drop project timecode"
          aria-live="off"
        />
        <Btn title="Next frame" onClick={() => step(1)}>
          <ChevronRight />
        </Btn>
      </div>
    </section>
  )
}

const waiting = new Set<() => void>()
let running = 0
const Thumbnail = memo(
  function Thumbnail({ u, item }: Props & { item: Item }) {
    const canvas = useRef<HTMLCanvasElement>(null)
    const [failed, setFailed] = useState(false)
    useEffect(() => {
      const node = canvas.current!
      const ctx = node.getContext('2d')
      if (!ctx) return
      let closed = false,
        started = false
      const reader = new PictureRenderer(u.project.assets, u.blobs)
      function start() {
        if (closed || started) return
        if (running >= 2) {
          waiting.add(start)
          return
        }
        waiting.delete(start)
        started = true
        running++
        const point = startOf(item) + Math.min(RATE / 2, Math.floor(item.length * 0.35))
        void reader
          .paint(ctx!, [{ ...item, muted: false, fadeIn: 0, fadeOut: 0 }], point)
          .then(() => {
            if (!closed) setFailed(false)
          })
          .catch(() => {
            if (!closed) setFailed(true)
          })
          .finally(() => {
            reader.close()
            running--
            waiting.values().next().value?.()
          })
      }
      const observer = new IntersectionObserver(([entry]) => {
        if (entry.isIntersecting) {
          observer.disconnect()
          start()
        }
      })
      observer.observe(node)
      return () => {
        closed = true
        observer.disconnect()
        waiting.delete(start)
        reader.close()
      }
    }, [u, item, u.blobs, u.project.assets])
    return (
      <canvas
        ref={canvas}
        width={96}
        height={54}
        aria-label={failed ? 'Thumbnail unavailable' : 'Picture thumbnail'}
      />
    )
  },
  (a, b) => a.item === b.item || (!!a.item.audio && a.item.audio === b.item.audio),
)

type ControlsProps = Props & { item: Item; select: (id: string) => void }
function PictureControlsPanel({ u, item, select }: ControlsProps) {
  const meta = item.kind === 'title' ? undefined : u.project.assets[item.assetId]?.metadata
  const localFrame = () => clamp(Math.round(u.cursor() - startOf(item)), 0, item.length - 1)
  const local = localFrame()
  const values = interpolate(item, local)
  const onKey = item.keys?.some((key) => key.frame === local)
  function adjust(label: string, fn: (style: PictureStyle) => void) {
    u.edit(label, (song) => changeStyle(song, item.id, fn))
  }
  function scalar(key: keyof PictureControls, label: string, min: number, max: number) {
    return (
      <Field label={label + ' %'}>
        <Num
          label={'Picture ' + label}
          value={100 * values[key]}
          min={min}
          max={max}
          step={0.1}
          digits={2}
          onSet={(v) =>
            adjust('Adjust picture ' + label, (style) => atKey(style, localFrame(), { [key]: v / 100 }))
          }
        />
      </Field>
    )
  }
  function editTitle(
    patch: Partial<{ text: string; background: string; color: string; size: number }>,
    clear = false,
  ) {
    u.edit('Edit title', (song) => {
      const clip = song.picture?.find((p) => p.id === item.id)
      if (clip?.kind !== 'title') return
      Object.assign(clip, patch)
      if (clear) delete clip.background
    })
  }
  return (
    <section className="picture-edit" aria-label="Picture inspector">
      <div className="between">
        <strong>{item.name}</strong>
        {item.owner && <Link2 aria-label="Audio linked" />}
      </div>
      {meta && (
        <small>
          {meta.videoCodec ?? 'Still'} · {meta.width} × {meta.height}
          {meta.fps && ' · ' + fpsText(+meta.fps) + ' fps'}
          {meta.variableRate === 'true' && ' · variable'}
        </small>
      )}
      {item.locked ? (
        <p>Unlock the source track to edit this picture.</p>
      ) : (
        <>
          <div className="flex wrap">
            <Btn title="Split picture" onClick={() => select(cutPicture(u, item, 'split'))}>
              <Scissors />
              Split
            </Btn>
            <Btn title="Trim in at playhead" onClick={() => select(cutPicture(u, item, 'in'))}>
              Trim in
            </Btn>
            <Btn title="Trim out at playhead" onClick={() => select(cutPicture(u, item, 'out'))}>
              Trim out
            </Btn>
            <Btn title="Duplicate picture" onClick={() => select(duplicatePicture(u, item))}>
              <CopyPlus />
            </Btn>
          </div>
          {item.owner && (
            <small>Timing edits also move or cut the linked audio. Delay changes only the picture.</small>
          )}
          {item.kind === 'title' && (
            <>
              <Field label="Title text">
                <textarea
                  key={item.text}
                  aria-label="Title text"
                  maxLength={4096}
                  rows={2}
                  defaultValue={item.text}
                  onBlur={(e) => {
                    if (e.currentTarget.value !== item.text) editTitle({ text: e.currentTarget.value })
                  }}
                />
              </Field>
              <div className="picture-pair">
                <Field label="Text size %">
                  <Num
                    label="Text size"
                    min={1}
                    max={50}
                    step={0.1}
                    value={100 * item.size}
                    onSet={(v) => editTitle({ size: v / 100 })}
                  />
                </Field>
                <Field label="Text color">
                  <input
                    type="color"
                    value={item.color}
                    onChange={(e) => editTitle({ color: e.target.value })}
                  />
                </Field>
                <label>
                  <input
                    type="checkbox"
                    checked={!!item.background}
                    onChange={(e) =>
                      editTitle(e.target.checked ? { background: '#101318' } : {}, !e.target.checked)
                    }
                  />
                  Backplate
                </label>
                {item.background && (
                  <Field label="Plate color">
                    <input
                      type="color"
                      value={item.background}
                      onChange={(e) => editTitle({ background: e.target.value })}
                    />
                  </Field>
                )}
              </div>
            </>
          )}
          <div className="picture-pair">
            <Field label="Start · samples">
              <Num
                label="Picture start"
                value={startOf(item)}
                min={0}
                onSet={(n) => shiftPicture(u, item, n)}
              />
            </Field>
            <Field label="Length · samples">
              <Num
                label="Picture length"
                value={item.length}
                min={1}
                onSet={(n) => resizePicture(u, item, n)}
              />
            </Field>
            <Field label="Delay · samples">
              <Num
                label="Picture delay"
                value={item.sync}
                min={-item.start}
                onSet={(n) =>
                  adjust('Offset picture', (p) => {
                    p.sync = n
                  })
                }
              />
            </Field>
            <Field label="Layer">
              <Num
                label="Picture layer"
                value={item.layer + 1}
                min={1}
                max={1025}
                onSet={(n) =>
                  adjust('Reorder picture', (p) => {
                    p.layer = n - 1
                  })
                }
              />
            </Field>
            <Field label="Transition">
              <select
                aria-label="Transition"
                value={item.transition}
                onChange={(e) =>
                  adjust('Set transition', (p) => {
                    p.transition = e.target.value as PictureStyle['transition']
                  })
                }
              >
                <option value="dissolve">Dissolve</option>
                <option value="wipe">Wipe</option>
                <option value="slide">Slide</option>
              </select>
            </Field>
            {item.kind !== 'title' && (
              <Field label="Image fit">
                <select
                  value={item.fit}
                  onChange={(e) =>
                    adjust('Fit picture', (p) => {
                      p.fit = e.target.value as PictureStyle['fit']
                    })
                  }
                >
                  <option value="contain">Fit</option>
                  <option value="cover">Fill</option>
                </select>
              </Field>
            )}
            <Field label="Fade in · seconds">
              <Num
                label="Picture fade in"
                value={item.fadeIn / RATE}
                min={0}
                max={item.length / RATE}
                step={0.01}
                onSet={(n) =>
                  adjust('Fade picture in', (p) => {
                    setFade(p, true, Math.round(n * RATE))
                  })
                }
              />
            </Field>
            <Field label="Fade out · seconds">
              <Num
                label="Picture fade out"
                value={item.fadeOut / RATE}
                min={0}
                max={item.length / RATE}
                step={0.01}
                onSet={(n) =>
                  adjust('Fade picture out', (p) => {
                    setFade(p, false, Math.round(n * RATE))
                  })
                }
              />
            </Field>
          </div>
          <div className="between">
            <Btn
              title={onKey ? 'Remove picture keyframe' : 'Add picture keyframe'}
              active={!!onKey}
              onClick={() =>
                adjust('Edit visual keyframe', (p) => {
                  const at = localFrame()
                  if (p.keys?.some((key) => key.frame === at))
                    p.keys = p.keys.filter((key) => key.frame !== at)
                  else putKey(p, at)
                })
              }
            >
              <Diamond />
              {onKey ? 'Remove key' : 'Add key'}
            </Btn>
            {!!item.keys?.length && (
              <select
                aria-label="Jump to keyframe"
                value={onKey ? local : ''}
                onChange={(e) => {
                  if (e.target.value !== '') u.seekVisible(startOf(item) + +e.target.value)
                }}
              >
                <option value="">Go to key</option>
                {item.keys.map((point) => (
                  <option key={point.frame} value={point.frame}>
                    {clock(point.frame)}
                  </option>
                ))}
              </select>
            )}
          </div>
          <small>
            {item.keys?.length
              ? 'Edits write a key at the playhead.'
              : 'Add keys to animate values over time.'}
          </small>
          <div className="picture-pair">
            {scalar('opacity', 'Opacity', 0, 100)}
            {scalar('zoom', 'Zoom', 1, 1600)}
            {scalar('x', 'X', -300, 400)}
            {scalar('y', 'Y', -300, 400)}
            {scalar('brightness', 'Brightness', 0, 400)}
            {scalar('saturation', 'Saturation', 0, 400)}
          </div>
          <div className="flex wrap">
            {item.audio && (
              <Btn title="Detach picture from audio" onClick={() => select(detachPicture(u, item))}>
                <Unlink />
                Detach
              </Btn>
            )}
            <Btn
              title={item.muted ? 'Show picture' : 'Hide picture'}
              active={!!item.muted}
              onClick={() =>
                adjust('Toggle picture', (p) => {
                  p.muted = !p.muted
                })
              }
            >
              {item.muted ? <EyeOff /> : <Eye />}
              {item.muted ? 'Show' : 'Hide'}
            </Btn>
            <Btn title="Remove picture" onClick={() => removePicture(u, item)}>
              <Trash2 />
              Remove
            </Btn>
          </div>
        </>
      )}
    </section>
  )
}

function PictureRow({
  u,
  item,
  select,
  active,
  duration,
  fps,
}: ControlsProps & {
  active: boolean
  duration: number
  fps: number
}) {
  const [ghost, setGhost] = useState<number>()
  const suppress = useRef(false)
  const source = startOf(item)
  const visible = ghost ?? source
  const name = item.kind === 'title' ? item.text || 'Empty title' : item.name
  const activate = (at: number) => {
    select(item.id)
    if (item.owner) u.select(item.owner, item.id)
    u.seekVisible(at)
  }
  const shift = (at: number) => {
    const time = Math.max(0, item.sync, at)
    if (time !== source) shiftPicture(u, item, time)
    activate(time)
  }
  function begin(event: ReactPointerEvent<HTMLElement>) {
    if (event.button !== 0 || item.locked || u.capture.busy) return
    const width = Math.max(1, event.currentTarget.getBoundingClientRect().width)
    const anchor = event.clientX
    let target = source,
      moved = false
    const clear = () => {
      setGhost(undefined)
      suppress.current = moved
      setTimeout(() => {
        suppress.current = false
      }, 0)
    }
    drag(
      event,
      (e) => {
        if (!moved && Math.abs(e.clientX - anchor) < 3) return
        moved = true
        const point = source + ((e.clientX - anchor) * duration) / width
        const snapped = e.altKey ? point : (Math.round((point * fps) / RATE) * RATE) / fps
        target = Math.max(0, item.sync, Math.round(snapped))
        setGhost(target)
      },
      () => {
        clear()
        if (moved) shift(target)
      },
      clear,
    )
  }
  return (
    <button
      className="picture-row"
      aria-pressed={active}
      title={
        item.locked
          ? 'Source track locked'
          : 'Drag the time bar to move · Alt for samples · Shift + arrows to nudge a frame'
      }
      onClick={() => {
        if (!suppress.current) activate(source)
      }}
      onKeyDown={(event) => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
        event.preventDefault()
        event.stopPropagation()
        if (u.capture.busy) return
        const direction = event.key === 'ArrowLeft' ? -1 : 1
        if (event.shiftKey && !item.locked) shift(steppedFrame(source, fps, direction))
        else u.seekVisible(steppedFrame(u.cursor(), fps, direction))
      }}
    >
      <Thumbnail u={u} item={item} />
      <span>
        <strong>{name}</strong>
        <small>
          {item.muted ? 'Hidden · ' : ''}Layer {item.layer + 1} · {clock(visible)} –{' '}
          {clock(visible + item.length)}
        </small>
        <i className={item.locked ? 'picture-locked' : ''} onPointerDown={begin}>
          <b
            style={{ left: (100 * visible) / duration + '%', width: (100 * item.length) / duration + '%' }}
          />
          {item.keys?.map((point) => (
            <em key={point.frame} style={{ left: (100 * (visible + point.frame)) / duration + '%' }} />
          ))}
        </i>
      </span>
    </button>
  )
}

export function VideoPanel({ u }: Props) {
  const items = useMemo(() => pictures(u.song), [u.song])
  const fps = u.song.pictureRate ?? 30
  const duration = Math.max(1, extent(u.song))
  const [selected, setSelected] = useState(lastPicture.get(u) || '')
  const priorSelection = useRef(u.selected[0])
  const [exporting, setExporting] = useState(false)
  const current =
    items.find((p) => p.id === selected) ?? items.find((p) => p.id === u.selected[0]) ?? items[0]
  const select = (id: string) => {
    lastPicture.set(u, id)
    setSelected(id)
  }
  useEffect(() => {
    if (priorSelection.current !== u.selected[0]) {
      priorSelection.current = u.selected[0]
      const linked = items.find((p) => p.id === u.selected[0])
      if (linked) {
        lastPicture.set(u, linked.id)
        setSelected(linked.id)
        return
      }
    }
    const recent = lastPicture.get(u)
    if (recent) setSelected(recent)
  }, [u, u.selected, items])
  const rateList = rates.includes(fps) ? rates : [fps, ...rates]
  return (
    <div className="picture-dock">
      <Screen u={u} items={items} fps={fps} duration={duration} />
      <section className="picture-list" aria-label="Picture arrangement">
        <div className="flex wrap picture-tools">
          <Btn title="Import picture" onClick={() => u.files.choose()}>
            <FileVideo />
            Import
          </Btn>
          <Btn title="Add title" onClick={() => select(insertTitle(u))}>
            <Type />
            Title
          </Btn>
          <Btn title="Dialogue and effects" onClick={() => u.open('adr')}>
            Dialogue and effects
          </Btn>
          <Btn title="Picture changes" onClick={() => u.open('conform')}>
            Picture changes
          </Btn>
          <select
            value={fps}
            aria-label="Picture frame rate"
            onChange={(e) =>
              u.edit('Set picture frame rate', (s) => {
                s.pictureRate = +e.target.value
              })
            }
          >
            {rateList.map((f) => (
              <option key={f} value={f}>
                {fpsText(f)} fps
              </option>
            ))}
          </select>
          {items.length > 0 && (
            <Btn title="Export video" onClick={() => setExporting(true)}>
              Export video
            </Btn>
          )}
          {u.song.tracks.some((t) => t.clips.length) && (
            <Btn title="Audio only · aligned export" onClick={() => openAlignedAudio(u, 0, duration)}>
              Audio only
            </Btn>
          )}
        </div>
        <div className="picture-rows">
          {items.length ? (
            items.map((item) => (
              <PictureRow
                key={item.id}
                u={u}
                item={item}
                select={select}
                active={current?.id === item.id}
                duration={duration}
                fps={fps}
              />
            ))
          ) : (
            <p>Drop a video, add a still image or write a title. The preview follows the audio playhead.</p>
          )}
        </div>
      </section>
      {current && <PictureControlsPanel key={current.id} u={u} item={current} select={select} />}
      {exporting && <VideoExport u={u} close={() => setExporting(false)} />}
    </div>
  )
}
