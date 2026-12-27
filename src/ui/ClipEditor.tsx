import { replaceClip } from '../clip-replace'
import { trimWindow } from '../stretch-edit'
import { slide, type EditEdge } from '../slide'
import { matchedClips } from '../folders'
import { setChannels } from '../channels'
import { detectGuides } from '../snapping'
import { makeSampler } from '../soundbank'
import { useState } from 'react'
import {
  AudioLines,
  ChevronLeft,
  ChevronRight,
  Flag,
  FlipHorizontal,
  Maximize2,
  Scissors,
  Trash2,
} from 'lucide-react'
import { Btn, Field, Num, TextBox, color, type Props, useSize } from './common'
import { clamp, clock, findClip, mapSource, sliceClip, slip, reverseClip } from '../domain'
import { RATE, type AudioClip, type Track } from '../model'
import { compSelection, passes, selectPass } from '../takes'
import { normalizeClip, processStretch, retuneLength, setAnchor, zeroCrossing } from '../clip'
import { Waveform } from './waveform'
import { consolidate, printTrack } from '../print'

type AudioProps = Props & { c: AudioClip; t: Track }
function TakeLanes({ u, c, t }: AudioProps) {
  const [fade, setFade] = useState(240)
  const list = passes(t, c.take!.group)
  const comp = t.clips.find(
    (v): v is AudioClip => v.kind === 'audio' && v.take?.group === c.take!.group && v.take.index === 0,
  )
  function choose(v: AudioClip, range = false) {
    let next = v.id
    u.trackEdit(t.id, range ? 'Comp selection' : 'Choose take', (d, s) => {
      if (range && u.range) next = compSelection(s, d, v, u.range, fade, u.project.assets)
      else selectPass(d, v)
    })
    u.select(t.id, next)
  }
  return (
    <div className="takes">
      <div className="flex wrap">
        {comp && (
          <Btn title="Choose edited comp" active={!comp.muted} onClick={() => choose(comp)}>
            Edited comp
          </Btn>
        )}
        <p>Select a time range, then comp from any pass.</p>
        <label>
          Crossfade <Num label="Comp fade frames" value={fade} min={0} max={48000} onSet={setFade} /> frames
        </label>
      </div>
      {list.map((v) => (
        <div key={v.id} className="take-row">
          <Btn title={'Choose take ' + v.take!.index} active={!v.muted} onClick={() => choose(v)}>
            Take {v.take!.index}
          </Btn>
          <Waveform
            c={v}
            pcm={u.sources[v.assetId]}
            w={245}
            h={35}
            pps={(245 * RATE) / v.length}
            map={u.map}
            offset={0}
            tint={t.color}
          />
          <small>{clock(v.length)}</small>
          <select
            aria-label={'Rate take ' + v.take!.index}
            value={v.take!.rating}
            onChange={(e) =>
              u.trackEdit(t.id, 'Rate take', (d) => {
                const clip = d.clips.find((o) => o.id === v.id)
                if (clip?.kind === 'audio' && clip.take) clip.take.rating = +e.target.value
              })
            }
          >
            {[0, 1, 2, 3, 4, 5].map((n) => (
              <option key={n} value={n}>
                {n ? '★'.repeat(n) : 'Rate'}
              </option>
            ))}
          </select>
          <Btn title={'Comp from take ' + v.take!.index} disabled={!u.range} onClick={() => choose(v, true)}>
            Comp range
          </Btn>
        </div>
      ))}
    </div>
  )
}

function Warp({ u, c }: AudioProps) {
  const asset = u.project.assets[c.assetId]
  const [length, setLength] = useState(c.length),
    [semi, setSemi] = useState(0),
    [preserve, setPreserve] = useState(true),
    [formant, setFormant] = useState(0)
  const [quality, setQuality] = useState<'studio' | 'draft'>('studio')
  const [pitch, setPitch] = useState<{ frame: number; semitones: number }[]>([])
  const local = () => clamp(u.cursor() - c.start, 0, c.length)
  const edit = (fn: (a: AudioClip) => void) =>
    u.edit('Warp anchors', (s) => {
      const v = findClip(s, c.id)?.clip
      if (v?.kind === 'audio') fn(v)
    })
  const render = () => {
    if (!u.writable()) return
    void u.work('Stretch and pitch', (job) =>
      processStretch(
        u,
        c,
        {
          length,
          semitones: semi,
          formant: preserve ? formant : undefined,
          quality,
          pitch: pitch.length ? pitch : undefined,
        },
        job,
      ),
    )
  }
  return (
    <div className="warp-panel">
      <section className="stack">
        <h3>Elastic timing</h3>
        <p>
          Place anchors at the playhead. Moving a clip frame changes playback speed between neighboring source
          positions.
        </p>
        <div className="flex">
          <Btn
            title="Add warp anchor"
            onClick={() => {
              const frame = local()
              edit((a) => setAnchor(a, asset, frame, mapSource(c, asset.rate, frame)))
            }}
          >
            <Flag />
            Add anchor
          </Btn>
          <Btn
            title="Reset anchors"
            disabled={!c.warp}
            onClick={() =>
              edit((a) => {
                delete a.hits
                delete a.warp
              })
            }
          >
            Reset
          </Btn>
        </div>
        {c.warp?.slice(1, -1).map((p, index) => (
          <div key={index} className="flex anchor">
            <Field label="Clip frame">
              <Num
                label={'Warp frame ' + (index + 1)}
                value={p.frame}
                max={c.length - 1}
                min={1}
                onSet={(n) => edit((a) => setAnchor(a, asset, n, p.source, index + 1))}
              />
            </Field>
            <Field label="Source sample">
              <Num
                label={'Warp source ' + (index + 1)}
                min={0}
                max={asset.frames - 1}
                value={p.source}
                onSet={(n) => edit((a) => setAnchor(a, asset, p.frame, n, index + 1))}
              />
            </Field>
            <Btn
              title="Remove anchor"
              onClick={() =>
                edit((a) => {
                  delete a.hits
                  a.warp?.splice(index + 1, 1)
                  if (a.warp?.length === 2) delete a.warp
                })
              }
            >
              <Trash2 />
            </Btn>
          </div>
        ))}
      </section>
      <section className="stack">
        <h3>Independent pitch and length</h3>
        <div className="flex wrap">
          <Field label="Length (frames)">
            <Num label="Stretched length" min={1} value={length} onSet={setLength} />
          </Field>
          <Field label="Semitones">
            <Num label="Pitch shift" min={-24} max={24} value={semi} step={0.01} onSet={setSemi} />
          </Field>
          <Field label="Quality">
            <select value={quality} onChange={(e) => setQuality(e.target.value as typeof quality)}>
              <option value="studio">Studio</option>
              <option value="draft">Draft</option>
            </select>
          </Field>
          <label>
            <input type="checkbox" checked={preserve} onChange={(e) => setPreserve(e.target.checked)} /> Set
            formant
          </label>
          {preserve && (
            <Field label="Formant shift">
              <Num label="Formant shift" value={formant} min={-24} max={24} step={0.01} onSet={setFormant} />
            </Field>
          )}
        </div>
        <div className="flex wrap">
          <Btn
            title="Add pitch at playhead"
            onClick={() => {
              const frame = local()
              setPitch(
                [...pitch.filter((p) => p.frame !== frame), { frame, semitones: semi }].sort(
                  (a, b) => a.frame - b.frame,
                ),
              )
            }}
          >
            + Pitch point
          </Btn>
          {pitch.map((p) => (
            <Btn
              key={p.frame}
              title={'Remove pitch at ' + p.frame}
              onClick={() => setPitch(pitch.filter((a) => a !== p))}
            >
              {p.frame} · {p.semitones} st ×
            </Btn>
          ))}
        </div>
        <p>
          {pitch.length ? 'Pitch points override the constant shift. ' : ''}Rendering prints the warp and
          pitch to a new lossless source. Undo restores the original.
        </p>
        <div className="actions">
          <Btn className="primary" title="Render stretch" onClick={render}>
            Render stretch
          </Btn>
        </div>
      </section>
    </div>
  )
}

function AudioTools({ u, c, t }: AudioProps) {
  const asset = u.project.assets[c.assetId],
    pcm = u.sources[c.assetId]
  const [mode, setMode] = useState(c.take ? 'takes' : 'clip')
  const { ref, w, h } = useSize<HTMLDivElement>()
  const edit = (label: string, fn: (a: AudioClip) => void) =>
    u.trackEdit(t.id, label, (d) => {
      const clip = d.clips.find((o) => o.id === c.id)
      if (clip?.kind === 'audio' && !d.locked) fn(clip)
    })
  const beats = c.startTick !== undefined
  const [slices, setSlices] = useState(8)
  const [edge, setEdge] = useState<EditEdge>('slide')
  const [delta, setDelta] = useState(1)
  function pads() {
    let next = ''
    u.edit('Slice to pads', (s) => {
      const item = findClip(s, c.id)
      if (item?.clip.kind === 'audio') next = makeSampler(s, item.clip, u.project.assets, slices).id
    })
    if (next) {
      u.trackId = next
      u.dock = 'piano'
      u.select(next, u.track?.clips[0]?.id)
    }
  }
  return (
    <div className="source-editor" style={color(c.color ?? t.color)}>
      <div className="piano-tools">
        <Btn title="Audio clip" active={mode === 'clip'} onClick={() => setMode('clip')}>
          <AudioLines />
          Clip
        </Btn>
        <Btn title="Warp and tune" active={mode === 'warp'} onClick={() => setMode('warp')}>
          Warp &amp; pitch
        </Btn>
        {c.take && (
          <Btn title="Takes and comping" active={mode === 'takes'} onClick={() => setMode('takes')}>
            Takes
          </Btn>
        )}
        <TextBox
          label="Clip name"
          value={c.name}
          onSet={(name) =>
            edit('Rename clip', (v) => {
              v.name = name || v.name
            })
          }
        />
        <span className="spacer" />
        <small>
          {asset.codec} · {asset.rate.toLocaleString()} Hz · {asset.channels} ch · {clock(c.length)}
        </small>
        <Btn title="Source details" onClick={() => u.open('source')}>
          Source
        </Btn>
        <Btn title="Fit clip" onClick={() => u.fit({ start: c.start, end: c.start + c.length })}>
          <Maximize2 />
        </Btn>
      </div>
      {mode === 'warp' ? (
        <Warp u={u} c={c} t={t} />
      ) : mode === 'takes' && c.take ? (
        <TakeLanes u={u} c={c} t={t} />
      ) : (
        <>
          <div className="clip-parameters">
            <Field label="Start frame">
              <Num label="Clip start" min={0} value={c.start} onSet={(n) => u.nudge(n - c.start)} />
            </Field>
            <Field label="Length">
              <Num
                label="Clip length"
                min={1}
                value={c.length}
                onSet={(n) => {
                  if (c.stretchSource || u.stretches.has(c.id)) {
                    try {
                      const next = trimWindow(c, 'end', c.start + n, u.map, u.project.assets)
                      if (next.length !== n)
                        throw Error('The requested length exceeds the available original audio.')
                      void u.stretches.submit([c], {
                        clips: new Map([[c.id, next]]),
                        ratio: 1,
                        length: next.length,
                        side: 'end',
                        x: 0,
                        y: 0,
                        trim: true,
                      })
                    } catch (error) {
                      u.warn(error)
                    }
                    return
                  }
                  edit('Trim clip', (d) =>
                    replaceClip(
                      d,
                      sliceClip(c, { start: c.start, end: c.start + n }, u.map, u.project.assets),
                    ),
                  )
                }}
              />
            </Field>
            <Field label="Source offset">
              <Num
                label="Source offset"
                min={0}
                value={c.offset}
                step={0.001}
                onSet={(n) => edit('Slip clip', (d) => slip(d, n - c.offset, asset))}
              />
            </Field>
            <Field label="Gain (dB)">
              <Num
                label="Clip gain"
                min={-120}
                max={48}
                step={0.1}
                value={c.gainDb}
                onSet={(n) =>
                  u.clipEdit('Clip gain', (d) => {
                    d.gainDb = n
                  })
                }
              />
            </Field>
            <Field label="Fade in">
              <Num
                label="Fade in"
                min={0}
                max={c.length}
                value={c.fadeIn}
                onSet={(n) =>
                  u.clipEdit('Fade in', (d) => {
                    delete d.fadeRange
                    d.fadeIn = Math.min(d.length, n)
                  })
                }
              />
            </Field>
            <Field label="Fade out">
              <Num
                label="Fade out"
                min={0}
                max={c.length}
                value={c.fadeOut}
                onSet={(n) =>
                  u.clipEdit('Fade out', (d) => {
                    delete d.fadeRange
                    d.fadeOut = Math.min(d.length, n)
                  })
                }
              />
            </Field>
            <Field label="Shape">
              <select
                value={c.fadeShape ?? 'linear'}
                onChange={(e) =>
                  u.clipEdit('Fade shape', (d) => {
                    d.fadeShape = e.target.value as typeof d.fadeShape
                  })
                }
              >
                <option value="linear">Linear</option>
                <option value="power">Power</option>
                <option value="smooth">Smooth</option>
              </select>
            </Field>
            <Field label="Speed">
              <Num
                label="Varispeed"
                min={0.0625}
                max={16}
                value={c.speed}
                step={0.01}
                onSet={(n) => edit('Varispeed', (d) => retuneLength(d, Math.round((c.length * c.speed) / n)))}
              />
            </Field>
            <Field label="Channel">
              <select
                value={c.channelRight !== undefined ? 'mapped' : (c.channel ?? 'auto')}
                onChange={(e) => {
                  if (e.target.value === 'map' || e.target.value === 'mapped') {
                    u.open('source')
                    return
                  }
                  edit('Source channel', (d) =>
                    setChannels(d, asset.channels, e.target.value === 'auto' ? undefined : +e.target.value),
                  )
                }}
              >
                <option value="auto">{asset.channels > 1 ? '1–2 stereo' : 'Mono'}</option>
                {c.channelRight !== undefined && (
                  <option value="mapped">
                    Stereo {c.channel! + 1} / {c.channelRight + 1}
                  </option>
                )}
                {Array.from({ length: asset.channels }, (_, i) => (
                  <option key={i} value={i}>
                    Mono {i + 1}
                  </option>
                ))}
                {asset.channels > 1 && <option value="map">Map a pair…</option>}
              </select>
            </Field>
          </div>
          <div
            className="clip-preview"
            ref={ref}
            onPointerDown={(e) => {
              const rect = e.currentTarget.getBoundingClientRect()
              u.seekVisible(
                c.start +
                  clamp(Math.round(((e.clientX - rect.left) / rect.width) * c.length), 0, c.length - 1),
              )
            }}
          >
            <Waveform
              w={w}
              h={h}
              map={u.map}
              c={c}
              pcm={pcm}
              tint={c.color ?? t.color}
              pps={(w * RATE) / c.length}
              offset={0}
            />
            {c.warp?.map((p, i) => (
              <i key={i} className="pin" style={{ left: (p.frame / c.length) * 100 + '%' }} />
            ))}
            <i className="clip-cursor" data-clip-cursor={c.start} data-length={c.length} />
          </div>
          <div className="piano-tools">
            <Btn title="Move one frame earlier" onClick={() => u.nudge(-1)}>
              <ChevronLeft />
            </Btn>
            <Btn title="Move one frame later" onClick={() => u.nudge(1)}>
              <ChevronRight />
            </Btn>
            <Btn title="Split" onClick={u.split}>
              <Scissors />
              Split
            </Btn>
            <Btn title="Find transient snap points" onClick={() => void detectGuides(u, c)}>
              Transient snap
            </Btn>
            <Btn
              title="Seek zero crossing"
              onClick={() => void u.run(async () => u.seekVisible(await zeroCrossing(c, pcm, u.cursor())))}
            >
              Zero crossing
            </Btn>
            <Btn title="Duplicate" onClick={() => u.paste(true)}>
              Duplicate
            </Btn>
            <Btn title="Crossfade" onClick={u.crossfade}>
              Crossfade
            </Btn>
            <Btn title="Reverse" active={!!c.reverse} onClick={() => edit('Reverse', reverseClip)}>
              <FlipHorizontal />
              Reverse
            </Btn>
            <Btn
              title="Follow tempo by varispeed"
              active={beats}
              onClick={() =>
                edit('Change clip timebase', (d) => {
                  if (beats) {
                    delete d.startTick
                    delete d.lengthTicks
                  } else {
                    d.startTick = u.map.frameToTick(d.start)
                    d.lengthTicks = u.map.frameToTick(d.start + d.length) - d.startTick
                  }
                })
              }
            >
              {beats ? 'Beat-locked' : 'Absolute'}
            </Btn>
            <Btn title="Normalize peak to −1 dBFS" onClick={() => void normalizeClip(u, c)}>
              Normalize
            </Btn>
            {u.canSample(c.assetId) && (
              <>
                <label>
                  Slices <Num label="Slice count" value={slices} onSet={setSlices} min={1} max={64} />
                </label>
                <Btn title="Slice to pads" onClick={() => u.useSample(c.assetId, pads)}>
                  To pads
                </Btn>
              </>
            )}
            <Btn title="Separate source" onClick={() => u.open('separation')}>
              Separate source
            </Btn>
            <Btn title="Consolidate in place" command="flatten" onClick={() => void consolidate(u)}>
              Consolidate
            </Btn>
            <Btn title="Bounce clips" onClick={() => void printTrack(u, t.id, 'clips')}>
              Bounce
            </Btn>
            <select
              aria-label="Neighbor edit"
              value={edge}
              onChange={(e) => setEdge(e.target.value as EditEdge)}
            >
              <option value="slide">Slide clip</option>
              <option value="left">Roll left cut</option>
              <option value="right">Roll right cut</option>
            </select>
            <Num label="Slide delta frames" value={delta} onSet={setDelta} /> fr
            <Btn
              title="Apply slide or roll"
              disabled={!delta}
              onClick={() =>
                u.edit(edge === 'slide' ? 'Slide clip' : 'Roll cut', (s) =>
                  slide(s, matchedClips(s, t, c.id), delta, edge, u.project.assets),
                )
              }
            >
              Apply
            </Btn>
            <Btn title="Delete selected clips" onClick={u.deleteClips}>
              <Trash2 />
            </Btn>
          </div>
        </>
      )}
    </div>
  )
}
export function ClipEditor({ u }: Props) {
  const selected = u.clip,
    c = selected && u.stretches.current(selected),
    t = u.track
  if (!c || !t)
    return (
      <div className="padded">
        <p>Select an audio or instrument clip to edit it here.</p>
      </div>
    )
  if (t.locked)
    return (
      <div className="padded">
        <p>
          {t.frozen ? 'Unfreeze the track in the inspector before editing.' : 'Unlock this track to edit it.'}
        </p>
        <Btn
          title="Inspect track"
          onClick={() => {
            u.inspector = true
            u.notify()
          }}
        >
          Inspector
        </Btn>
      </div>
    )
  if (c.kind === 'midi')
    return (
      <div className="padded">
        <h2>{c.name}</h2>
        <p>
          {c.notes.length} notes · {c.controllers.length} controller events
        </p>
        <div className="flex">
          <Btn title="Edit notes" onClick={() => u.toggleDock('piano')}>
            Open piano roll
          </Btn>
          <Field label="Length in ticks">
            <Num
              label="MIDI clip length"
              min={1}
              value={c.lengthTicks}
              onSet={(n) =>
                u.clipEdit('Change MIDI clip length', (d) => {
                  if (d.kind === 'midi') {
                    const end = Math.max(d.start + 1, u.map.tickToFrame(d.startTick + n))
                    const next = sliceClip(d, { start: d.start, end }, u.map, u.project.assets, false, true)
                    if (next.kind === 'midi') {
                      replaceClip(d, next)
                      d.lengthTicks = n
                    }
                  }
                })
              }
            />
          </Field>
        </div>
      </div>
    )
  return <AudioTools key={c.id} u={u} c={c} t={t} />
}
