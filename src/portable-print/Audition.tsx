import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Download, Play, Square } from 'lucide-react'
import { cleanName, clock, clamp } from '../domain'
import { decodeTemporary } from '../media'
import { RATE, type Sources } from '../model'
import { download } from '../session'
import { Btn, type Props } from '../ui/common'
import { Waveform } from '../ui/waveform'
import { listenPlan } from './review'
import { timingText, type Overview } from './summary'
import type { Bundle } from './types'

export function Audition({
  u,
  bundle,
  inventory,
  blocked,
}: Props & { bundle: Bundle; inventory: Overview; blocked: boolean }) {
  const { rendered } = bundle
  const { outputs, frames } = rendered.portablePrint
  const [index, select] = useState(() =>
    Math.max(
      outputs.length > 1 ? 1 : 0,
      outputs.findIndex((o, i) => i > 0 && o.first >= 0),
    ),
  )
  const plan = useMemo(() => listenPlan(bundle, index, 'signal', 0), [bundle, index])
  const display = useMemo(() => {
    // A single display gain keeps relative amplitudes visible without
    // modifying either monitor or the encoded audio.
    const peak = Math.max(outputs[0].peak, outputs[index].peak)
    const gainDb = peak ? clamp(Math.floor(-20 * Math.log10(peak)), -96, 36) : 0
    return {
      gainDb,
      a: { ...plan.a.tracks[0].clips[0], gainDb },
      b: { ...plan.b.tracks[0].clips[0], gainDb },
    }
  }, [outputs, index, plan])
  const [prepared, load] = useState<{ index: number; additional: Sources }>()
  const [error, fail] = useState('')
  const [working, wait] = useState(false)
  const [cursor, seek] = useState(plan.range.start)
  const [end, bound] = useState(frames)
  const [live, position] = useState(cursor)
  const first = outputs[index]
  const selected = inventory.byId.get(first.source)!
  const current = prepared?.index === index ? prepared.additional : undefined
  const active = u.pairOwner === 'portable-print'
  const available = typeof AudioContext === 'function' && typeof AudioWorkletNode === 'function'
  const at = active ? live : cursor
  const serial = useRef(0)
  const cache = useRef<Sources>({})
  useLayoutEffect(() => {
    const controller = new AbortController()
    const before = u.project
    load(undefined)
    fail('')
    seek(plan.range.start)
    bound(frames)
    wait(false)
    const prepare = async () => {
      const additional: Sources = {}
      for (const key of plan.ids) {
        if (u.sources[key]) continue
        const blob = bundle.blobs.get(key)
        if (!blob) throw Error('Relink the original printed file before auditioning.')
        const prior = cache.current[key]
        if (prior) additional[key] = prior
        else {
          const item = await decodeTemporary(blob, 'Channel print.wav', { signal: controller.signal })
          if (
            item.asset.id !== key ||
            item.asset.rate !== RATE ||
            item.asset.channels !== 2 ||
            item.asset.frames !== frames
          )
            throw Error('The selected print does not match this project.')
          additional[key] = item.pcm
        }
      }
      if (controller.signal.aborted || before !== u.project) return
      cache.current = additional
      load({ index, additional })
    }
    void prepare().catch((e) => {
      if (!controller.signal.aborted) fail(e instanceof Error ? e.message : String(e))
    })
    return () => {
      controller.abort()
      serial.current++
      u.endAudition('portable-print')
    }
  }, [bundle, index, plan, u, frames])
  useLayoutEffect(() => {
    if (!active) return
    if (blocked) {
      u.endAudition('portable-print')
      return
    }
    const timer = window.setInterval(() => position(clamp(u.cursor(), 0, frames - 1)), 65)
    return () => window.clearInterval(timer)
  }, [u, active, blocked, frames])
  function stop() {
    serial.current++
    wait(false)
    u.endAudition('portable-print')
  }
  function go(n: number, last = frames) {
    stop()
    seek(clamp(Math.round(n), 0, frames - 1))
    bound(last)
  }
  async function listen(mode: 'a' | 'b') {
    if (!available || !current || working || blocked) return
    if (active && u.auditionMode === mode) {
      stop()
      return
    }
    fail('')
    wait(true)
    const ticket = ++serial.current
    if (!active) position(cursor)
    try {
      await u.auditionPair(plan.a, plan.b, mode, 0, { start: cursor, end }, 'portable-print', current)
    } catch (e) {
      if (ticket === serial.current) fail(e instanceof Error ? e.message : String(e))
    } finally {
      if (ticket === serial.current) wait(false)
    }
  }
  const selectedAsset = bundle.blobs.get(first.assetId)
  const range = u.range
  return (
    <section className="pp-card" aria-label="Print audition">
      <div className="pp-head">
        <strong>Audition original prints</strong>
        <div className="pp-actions">
          <select
            aria-label="Choose channel print"
            value={index}
            onChange={(e) => {
              stop()
              select(Number(e.target.value))
            }}
          >
            {outputs.map((item, i) => (
              <option key={item.source} value={i}>
                {rendered.song.tracks[i].name}
                {item.peak === 0 ? ' · silent' : ''}
              </option>
            ))}
          </select>
          <Btn
            title="Download channel WAV"
            disabled={!selectedAsset}
            onClick={() =>
              selectedAsset && download(selectedAsset, cleanName(rendered.song.tracks[index].name) + '.wav')
            }
          >
            <Download />
          </Btn>
        </div>
      </div>
      <div className="pp-player">
        {(['a', 'b'] as const).slice(0, index === 0 ? 1 : 2).map((mode) => {
          const mix = mode === 'a'
          const key = (mix ? outputs[0] : first).assetId
          return (
            <div key={mode}>
              <Btn
                title={mix ? 'A · Mix · Audition full mix' : 'B · Print · Audition channel print'}
                disabled={!available || !current || working || blocked}
                active={active && u.auditionMode === mode}
                onClick={() => void listen(mode)}
              >
                <Play />
                {mix ? 'A · Mix' : 'B · Print'}
              </Btn>
              <div
                className="pp-wave"
                onPointerDown={(e) => {
                  const box = e.currentTarget.getBoundingClientRect()
                  go(((e.clientX - box.left) / box.width) * frames)
                }}
              >
                {current && (
                  <Waveform
                    c={display[mode]}
                    pcm={current[key] ?? u.sources[key]}
                    tint={mix ? '#c0f376' : '#95caff'}
                    w={720}
                    h={42}
                    offset={0}
                    pps={(RATE * 720) / frames}
                    map={u.map}
                  />
                )}
                <i style={{ left: (100 * at) / frames + '%' }} />
              </div>
            </div>
          )
        })}
        <div>
          <Btn title="Stop print audition" disabled={!active && !working} onClick={stop}>
            <Square />
            Stop
          </Btn>
          <input
            type="range"
            min={0}
            max={frames - 1}
            step={1}
            aria-label="Print audition position"
            value={at}
            aria-valuetext={clock(at)}
            onChange={(e) => go(Number(e.target.value))}
          />
        </div>
      </div>
      <div className="pp-head">
        <span className="mono">
          {clock(at)} / {clock(end)}
        </span>
        <div className="pp-actions">
          <Btn title="Start before first signal" onClick={() => go(plan.range.start)}>
            First signal
          </Btn>
          <Btn title="Start at playhead" disabled={u.position >= frames} onClick={() => go(u.position)}>
            Playhead
          </Btn>
          <Btn
            title="Use timeline selection"
            disabled={!range || range.start >= frames}
            onClick={() => range && go(range.start, Math.min(frames, range.end))}
          >
            Selection
          </Btn>
        </div>
      </div>
      {!current && !error && <small role="status">Preparing waveforms…</small>}
      {error && (
        <p role="alert" className="hot">
          {error}
        </p>
      )}
      <small>
        {selected.role} · {selected.route}
        <br />
        {timingText(first)}
      </small>
      {available ? (
        <small>
          {index !== 0 && 'Switch A and B at the same position. '}Monitor trim {plan.level.toFixed(1)} dB.
          {display.gainDb !== 0 &&
            ' Waveform scale ' + (display.gainDb > 0 ? '+' : '') + display.gainDb + ' dB.'}{' '}
          Prints remain unchanged.
        </small>
      ) : (
        <small className="pp-alert">
          Live playback needs Web Audio and AudioWorklet. You can still inspect the waveforms and download
          each WAV.
        </small>
      )}
      {typeof rendered.song.tracks[index].notes === 'string' && (
        <details className="pp-device">
          <summary>Sender’s processing and timing</summary>
          <pre>{rendered.song.tracks[index].notes!.slice(0, 32768)}</pre>
        </details>
      )}
    </section>
  )
}
