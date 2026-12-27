import { useState } from 'react'
import { Cable, Flag, Clock, Split } from 'lucide-react'
import { Btn, Dialog, Field, type Props } from './common'
import { clock, findClip, frameRateText } from '../domain'
import { nativeChannel, setChannels, stereoClip } from '../channels'
import {
  broadcastFrame,
  broadcastPlan,
  channelLayout,
  clipMarkers,
  fanOut,
  mergeMarkers,
  spotBroadcast,
} from '../source'
import type { AudioClip, Track } from '../model'

export function SourcePanel({ u }: Props) {
  const item = u.clip && findClip(u.song, u.clip.id)
  if (item?.clip.kind !== 'audio')
    return (
      <Dialog u={u} title="Source details">
        <p>Select an audio clip to see its channels and embedded timing.</p>
      </Dialog>
    )
  return <AudioSource u={u} c={item.clip} t={item.track} key={item.clip.id} />
}

function AudioSource({ u, c, t }: Props & { c: AudioClip; t: Track }) {
  const asset = u.project.assets[c.assetId]
  const channels = channelLayout(asset)
  const [stereo, setStereo] = useState(stereoClip(c, asset.channels))
  const [left, setLeft] = useState(nativeChannel(c, 0, asset.channels))
  const [right, setRight] = useState(
    stereoClip(c, asset.channels) ? nativeChannel(c, 1, asset.channels) : c.channel === 1 ? 0 : 1,
  )
  const [relative, setRelative] = useState(true)
  const [status, setStatus] = useState('')
  const [at] = useState(u.cursor())
  const markers = clipMarkers(c, asset)
  const timing = broadcastFrame(c, asset)
  const meta = Object.entries(asset.metadata ?? {}).filter(
    ([key, value]) => value && !['cues', 'cueFrames'].includes(key),
  )
  const locked = !!t.locked || u.files.readOnly || !!u.audition || u.capture.busy || u.midi.recording
  const options = channels.map((n, i) => (
    <option value={i} key={i}>
      {n}
    </option>
  ))
  let plan: ReturnType<typeof broadcastPlan> = [],
    issue = ''
  if (timing !== undefined)
    try {
      plan = broadcastPlan(u.song, u.selected, u.project.assets, relative ? at : undefined)
    } catch (e) {
      issue = (e as Error).message
    }
  const perform = (label: string, fn: () => void) => {
    const old = u.project.head
    fn()
    if (old === u.project.head) {
      setStatus(u.toast?.alert ? u.toast.text : 'The selected settings are unchanged.')
      return false
    }
    u.open()
    u.alert(label)
    return true
  }
  return (
    <Dialog u={u} title="Source details" wide>
      <div className="stack">
        <h2 style={{ overflowWrap: 'anywhere' }}>{asset.name}</h2>
        <p>
          {asset.codec} · {frameRateText(asset.rate)} · {asset.frames.toLocaleString()} source frames ·{' '}
          {asset.channels} ch{asset.bits ? ' · ' + asset.bits + ' bit' : ''}
        </p>
        {meta.length > 0 && (
          <details>
            <summary>File metadata</summary>
            <div className="source-tags">
              {meta.map(([k, v]) => (
                <div key={k}>
                  <strong>{k}</strong>
                  <span>{v.slice(0, 1200)}</span>
                </div>
              ))}
            </div>
          </details>
        )}
        {locked && <p>End preview or recording and unlock the track to apply source edits.</p>}
        {status && <p role="status">{status}</p>}
      </div>
      {asset.channels > 1 && (
        <section className="stack">
          <h3>Channel mapping</h3>
          <div className="flex wrap">
            <Field label="Output">
              <select
                aria-label="Channel layout"
                value={stereo ? 'stereo' : 'mono'}
                onChange={(e) => setStereo(e.target.value === 'stereo')}
              >
                <option value="mono">Mono</option>
                <option value="stereo">Stereo pair</option>
              </select>
            </Field>
            <Field label={stereo ? 'Left' : 'Source'}>
              <select
                aria-label="First source channel"
                value={left}
                onChange={(e) => setLeft(+e.target.value)}
              >
                {options}
              </select>
            </Field>
            {stereo && (
              <Field label="Right">
                <select
                  aria-label="Second source channel"
                  value={right}
                  onChange={(e) => setRight(+e.target.value)}
                >
                  {options}
                </select>
              </Field>
            )}
            <Btn
              title="Apply channel mapping"
              disabled={locked || (stereo && left === right)}
              onClick={() =>
                perform('Channel mapping changed', () =>
                  u.edit('Map source channels', (s) => {
                    const clip = findClip(s, c.id)!.clip
                    if (clip.kind === 'audio')
                      setChannels(clip, asset.channels, left, stereo ? right : undefined)
                  }),
                )
              }
            >
              <Cable />
              Apply to this clip
            </Btn>
          </div>
          {stereo && left === right && <p role="alert">Choose distinct source channels or switch to mono.</p>}
          <div className="flex wrap">
            <Btn
              title="Extract mono tracks"
              disabled={locked}
              onClick={() =>
                perform('Created ' + asset.channels + ' muted mono tracks', () =>
                  u.edit('Extract source channels', (s) => {
                    fanOut(s, c.id, asset)
                  }),
                )
              }
            >
              <Split />
              Extract {asset.channels} mono tracks
            </Btn>
            <small>Shares the original audio. New tracks start muted.</small>
          </div>
        </section>
      )}
      {asset.metadata?.timeReference !== undefined && (
        <section className="stack">
          <h3>Broadcast Wave placement</h3>
          {timing === undefined ? (
            <p>Placement needs a valid time reference and the original speed and direction.</p>
          ) : (
            <>
              <p>
                Original position · {clock(timing)} at this trim. Use this for recordings made against the
                same clock.
              </p>
              <label>
                <input type="checkbox" checked={relative} onChange={(e) => setRelative(e.target.checked)} />{' '}
                Place the earliest selected source at the playhead ({clock(at)})
              </label>
              {issue ? (
                <p role="alert">{issue}</p>
              ) : (
                <div className="source-tags">
                  {plan.slice(0, 16).map((p) => (
                    <div key={p.clipId}>
                      <strong>{p.name}</strong>
                      <span>
                        {p.frame.toLocaleString()} frames · {clock(p.frame)}
                      </span>
                    </div>
                  ))}
                  {plan.length > 16 && <small>And {plan.length - 16} more</small>}
                </div>
              )}
              <p>
                Moves the selected clips in absolute time and removes their tempo locks. Uncheck the box to
                place them from midnight.
              </p>
              <Btn
                title="Place by BWF timestamp"
                disabled={locked || !plan.length}
                onClick={() => {
                  if (
                    perform('Placed ' + plan.length + ' clips by their time references', () =>
                      u.edit('Place by BWF timestamp', (s) => spotBroadcast(s, plan)),
                    )
                  ) {
                    let start = Infinity,
                      end = 0
                    for (const p of plan) {
                      start = Math.min(start, p.frame)
                      end = Math.max(end, p.frame + p.length)
                    }
                    u.fit({ start, end })
                    u.seekVisible(start)
                  }
                }}
              >
                <Clock />
                Place by timestamp
              </Btn>
            </>
          )}
        </section>
      )}
      {!!markers.length && (
        <section className="stack">
          <h3>Embedded markers</h3>
          <div className="source-tags">
            {markers.slice(0, 32).map((m) => (
              <div key={m.id}>
                <strong>{m.name}</strong>
                <span>
                  {clock(m.frame)}
                  {m.end === undefined ? '' : ' – ' + clock(m.end)}
                </span>
              </div>
            ))}
          </div>
          <Btn
            title="Import embedded cues"
            disabled={locked}
            onClick={() => {
              let added = 0
              u.edit('Import embedded markers', (s) => {
                added = mergeMarkers(s, markers)
              })
              if (added) {
                u.open()
                u.sidebar = 'markers'
                u.alert('Added ' + added + ' markers and regions')
              } else setStatus('Matching markers are already in this project.')
            }}
          >
            <Flag />
            Import {markers.length} markers and regions
          </Btn>
        </section>
      )}
    </Dialog>
  )
}
