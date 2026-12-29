import { useState } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { RATE } from '../model'
import { Btn, Field, type Props } from '../ui/common'
import { localSync, sourceSync, spotEffect, syncError } from './edit'
import { Prompt } from './Prompt'
import type { AdrSheet, AdrLine } from './state'
import { frameAt, labelAt } from './table'
import { toPicture, toSamples } from './timecode'

export function SpotPanel({
  u,
  sheet,
  line,
  locked,
}: Props & { sheet: AdrSheet; line?: AdrLine; locked: boolean }) {
  const takes = new Set(sheet.lines.flatMap((l) => l.takes.map((t) => t.clipId)))
  const choices = u.song.tracks.flatMap((track) =>
    track.kind === 'audio' && !track.frozen && !track.locked
      ? track.clips.flatMap((c) =>
          c.kind === 'audio' &&
          !takes.has(c.id) &&
          !c.picture &&
          !c.take &&
          !c.group &&
          c.startTick === undefined &&
          c.lengthTicks === undefined
            ? [{ track, clip: c, asset: u.project.assets[c.assetId] }]
            : [],
        )
      : [],
  )
  const [selected, select] = useState(u.selected[0] ?? '')
  const [target, setTarget] = useState<string>()
  const [anchor, setAnchor] = useState<string>()
  const [status, setStatus] = useState('')
  const choice = choices.find((p) => p.clip.id === selected) ?? choices[0]
  const prior = sheet.spots?.find(
    (s) => s.clipId === choice?.clip.id && s.trackId === choice?.track.id && s.assetId === choice?.asset.id,
  )
  const delta = prior && syncError(u.song, u.project.assets, prior)
  const manualTarget = target ?? labelAt(prior?.frame ?? line?.start ?? u.position, sheet)
  const point = anchor ?? String(prior?.source ?? '')
  let frame: number | undefined,
    local: number | undefined,
    error = ''
  const source = Number(point)
  const active = u.pairOwner === 'adr'
  const busy = active || u.capture.busy || !!u.job
  try {
    frame =
      target === undefined && (prior || line) ? (prior?.frame ?? line!.start) : frameAt(manualTarget, sheet)
    if (choice && point.trim()) {
      local = localSync(choice.clip, choice.asset, source)
      if (frame < local) throw Error('Trim the lead-in or choose a later target.')
    }
  } catch (e) {
    error = (e as Error).message
  }
  function anchorFrom(frame: number) {
    if (!choice) return
    try {
      setAnchor(String(sourceSync(choice.clip, choice.asset, frame)))
      setStatus('')
    } catch (e) {
      setStatus((e as Error).message)
    }
  }
  function step(n: number) {
    if (frame === undefined) return
    const tick = Math.max(0, toPicture(frame, sheet.rate) + n)
    setTarget(labelAt(toSamples(tick, sheet.rate), sheet))
  }
  function place() {
    if (!choice || frame === undefined || local === undefined || error) return
    const before = u.project.head
    u.edit('Spot effect to picture', (song) => {
      spotEffect(song, choice.track.id, choice.clip.id, choice.asset, source, frame!)
    })
    if (before !== u.project.head) {
      u.select(choice.track.id, choice.clip.id)
      setStatus('Effect placed at ' + labelAt(frame, sheet) + ' · project sample ' + frame + '.')
    }
  }
  const disabled = frame === undefined || !!error || locked || busy
  return (
    <section aria-label="Spot an effect" className="adr-spot">
      <div className="adr-stack">
        <Prompt u={u} clock={sheet} idle={frame ?? 0} running={active} />
        <div className="adr-row">
          <Btn
            title="Previous picture frame"
            aria-label="Previous picture frame"
            disabled={busy || frame === undefined}
            onClick={() => step(-1)}
          >
            <ChevronLeft />
          </Btn>
          <input
            aria-label="Effect target timecode"
            className="adr-code"
            value={manualTarget}
            disabled={busy}
            onChange={(e) => {
              setStatus('')
              setTarget(e.target.value)
            }}
          />
          <Btn title="Next picture frame" disabled={busy || frame === undefined} onClick={() => step(1)}>
            <ChevronRight />
          </Btn>
          {line && (
            <Btn title="Line in" disabled={busy} onClick={() => setTarget(labelAt(line.start, sheet))}>
              Line in
            </Btn>
          )}
          {line && (
            <Btn title="Line out" disabled={busy} onClick={() => setTarget(labelAt(line.end, sheet))}>
              Line out
            </Btn>
          )}
        </div>
        <div className="adr-row">
          <Btn title="Target playhead" disabled={busy} onClick={() => setTarget(labelAt(u.position, sheet))}>
            Target playhead
          </Btn>
          <Btn
            title="Go to target"
            disabled={busy || frame === undefined}
            onClick={() => u.seekVisible(frame!)}
          >
            Go to target
          </Btn>
          {active ? (
            <Btn title="Stop preview" onClick={() => u.endAudition('adr')}>
              Stop preview
            </Btn>
          ) : (
            <Btn
              title="Preview target"
              disabled={busy || frame === undefined}
              onClick={() =>
                u.run(async () => {
                  const plan = u.song
                  await u.auditionPair(
                    plan,
                    plan,
                    'a',
                    0,
                    { start: Math.max(0, frame! - RATE), end: frame! + RATE },
                    'adr',
                  )
                })
              }
            >
              Preview target
            </Btn>
          )}
        </div>
      </div>
      <div className="adr-stack">
        <h3>Sync an interior sound to picture</h3>
        {!choice ? (
          <p>
            Add an unlocked, unlinked audio effect in the arrangement first. Musical clips and dialogue takes
            stay separate.
          </p>
        ) : (
          <>
            <Field label="Effect clip">
              <select
                aria-label="Effect clip"
                disabled={busy}
                value={choice.clip.id}
                onChange={(e) => {
                  select(e.target.value)
                  setAnchor(undefined)
                  setTarget(undefined)
                  setStatus('')
                }}
              >
                {choices.map(({ track, clip }) => (
                  <option key={clip.id} value={clip.id}>
                    {track.name} · {clip.name} · {labelAt(clip.start, sheet)}
                  </option>
                ))}
              </select>
            </Field>
            <small>
              {choice.asset.rate.toLocaleString()} Hz · {choice.asset.frames.toLocaleString()} source samples.
              Enter the original sample number, starting at zero, or pick a point inside the clip.
            </small>
            <Field label="Source sync sample">
              <input
                type="number"
                aria-label="Source sync sample"
                disabled={busy}
                min={0}
                step="any"
                value={point}
                onChange={(e) => {
                  setStatus('')
                  setAnchor(e.target.value)
                }}
              />
            </Field>
            <div className="adr-row">
              <Btn title="Sync at playhead" disabled={busy} onClick={() => anchorFrom(u.position)}>
                Sync at playhead
              </Btn>
              {choice.clip.hits?.length ? (
                <select
                  value=""
                  aria-label="Sync at transient"
                  disabled={busy}
                  onChange={(e) => anchorFrom(choice.clip.start + Number(e.target.value))}
                >
                  <option value="" disabled>
                    Pick a transient
                  </option>
                  {choice.clip.hits.slice(0, 256).map((n) => (
                    <option key={n} value={n}>
                      {(n / RATE).toFixed(3)} s
                    </option>
                  ))}
                </select>
              ) : null}
            </div>
            {error ? (
              <p role="alert">{error}</p>
            ) : (
              local !== undefined &&
              frame !== undefined && (
                <p>
                  Lead-in {((local * 1000) / RATE).toFixed(2)} ms · clip start {labelAt(frame - local, sheet)}{' '}
                  · target sample {frame}
                </p>
              )
            )}
            <div className="adr-row">
              <Btn
                title="Place effect"
                className="primary"
                disabled={disabled || local === undefined}
                onClick={place}
              >
                Place effect
              </Btn>
              {prior && (
                <Btn
                  title="Recall sync point"
                  disabled={busy}
                  onClick={() => {
                    setTarget(undefined)
                    setAnchor(undefined)
                    setStatus('')
                  }}
                >
                  Recall sync point
                </Btn>
              )}
            </div>
            {prior && (
              <small>
                Saved target {labelAt(prior.frame, sheet)} ·{' '}
                {delta === 0
                  ? 'In sync'
                  : delta === undefined
                    ? 'Check trim'
                    : delta + ' samples from target'}
              </small>
            )}
            <small>
              Moves the existing clip in one edit. Trimming its lead-in keeps the saved source point
              available.
            </small>
            {status && <p role="status">{status}</p>}
          </>
        )}
      </div>
    </section>
  )
}
