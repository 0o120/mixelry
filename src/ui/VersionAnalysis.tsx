import { useState, useEffect, useRef, useMemo } from 'react'
import { clock, extent } from '../domain'
import { RATE, type Song } from '../model'
import { download } from '../session'
import { checkVersions, type VersionCheck } from '../version-check'
import { comparisonWindows, MAX_CHECK_FRAMES } from '../version-signal'
import { Btn, Num, type Props } from './common'

const db = (v: number) => (v > 0 ? (20 * Math.log10(v)).toFixed(2) + ' dBFS' : '−∞ dBFS')
const loudness = (v: number) => (Number.isFinite(v) ? v.toFixed(2) + ' LUFS' : 'Unmeasurable')
function Trace({ check }: { check: VersionCheck }) {
  const { traces, peak, peakAt, frames } = check.comparison
  const maximum = Math.max(1, ...traces.flatMap((t) => Array.from(t)))
  return (
    <svg
      viewBox="0 0 600 159"
      className="version-signals"
      role="img"
      aria-label={'Signal peaks over ' + frames + ' frames. Difference peak ' + db(peak) + '.'}
    >
      {traces.map((data, k) => {
        const y = 27 + k * 53
        const axes = ['A', 'B', 'Δ']
        const color = ['#84d9d4', '#c3f67a', '#ffa39e'][k]
        const x = (i: number) => 29 + ((i + 0.5) * 565) / data.length
        let path = ''
        for (let i = 0; i < data.length; i++) {
          const h = Math.max(0.45, (data[i] / maximum) * 22)
          path += 'M' + x(i).toFixed(2) + ' ' + (y - h).toFixed(2) + 'V' + (y + h).toFixed(2)
        }
        return (
          <g key={k}>
            <text x={6} y={y + 5} fill={color} fontSize={16}>
              {axes[k]}
            </text>
            <path d={'M29 ' + y + 'H595'} stroke="#ffffff36" />
            <path d={path} stroke={color} strokeWidth={Math.max(1, 565 / data.length)} fill="none" />
          </g>
        )
      })}
      {peakAt >= 0 && (
        <path stroke="#ffffff9c" strokeDasharray="2 3" d={'M' + (29 + (565 * peakAt) / frames) + ' 5V155'} />
      )}
    </svg>
  )
}
export function VersionAnalysis({ u, a, b, busy }: Props & { a: Song; b: Song; busy: boolean }) {
  const [expanded, expand] = useState(false)
  const [byBeat, setBeat] = useState(false)
  const [match, setMatch] = useState(false)
  const [trim, setTrim] = useState(u.matchDb)
  const [start, setStart] = useState(() => Math.min(1e12 - 1, u.range?.start ?? u.cursor()))
  const [frames, setFrames] = useState(() =>
    Math.min(
      1e12 - start,
      MAX_CHECK_FRAMES,
      u.range
        ? u.range.end - u.range.start
        : Math.max(RATE, Math.min(RATE * 15, Math.max(extent(a), extent(b)) - start)),
    ),
  )
  const [check, show] = useState<VersionCheck>()
  const [error, warn] = useState('')
  const [progress, update] = useState<number>()
  const job = useRef<AbortController | undefined>(undefined)
  const running = progress !== undefined
  const paired = u.pairOwner === 'versions'
  const active = busy || u.timingLocked || !!u.job || !!u.files.missing.length || running
  const available = !!globalThis.AudioContext && typeof AudioWorkletNode !== 'undefined'
  const range = { start, end: start + frames }
  const windows = useMemo(() => {
    try {
      return comparisonWindows(a, b, { start, end: start + frames }, byBeat)
    } catch {
      return undefined
    }
  }, [a, b, start, frames, byBeat])
  useEffect(
    () => () => {
      if (job.current) job.current.abort()
      u.endAudition('versions')
    },
    [u],
  )
  function reset() {
    u.endAudition('versions')
    show(undefined)
    warn('')
  }
  async function run() {
    if (active || !windows || job.current) return
    const ticket = new AbortController()
    job.current = ticket
    reset()
    if (u.audition || u.comparisonStarting) u.compare()
    if (u.playing) u.stop()
    update(0)
    try {
      const output = await checkVersions(a, b, u.sources, range, byBeat, match ? 'match' : trim, {
        signal: ticket.signal,
        progress: (n) => {
          if (!ticket.signal.aborted) update(Math.round(n * 100))
        },
      })
      if (!ticket.signal.aborted) show(output)
    } catch (e) {
      if (!ticket.signal.aborted) warn((e as Error).message)
    } finally {
      if (job.current === ticket) {
        job.current = undefined
        update(undefined)
      }
    }
  }
  function locate(frame: number) {
    if (frame < 0 || active) return
    if (u.pairOwner) u.endAudition()
    if (u.audition || u.comparisonStarting) u.compare()
    if (u.playing) u.stop()
    u.seekVisible(start + frame)
    u.open()
  }
  async function listen(mode: 'a' | 'b' | 'difference') {
    if (!check) return
    try {
      warn('')
      await u.auditionPair(
        check.a,
        check.b,
        mode,
        check.comparison.gainDb,
        check.range,
        'versions',
        check.sources,
      )
    } catch (e) {
      warn((e as Error).message)
    }
  }
  const result = check?.comparison
  return (
    <details
      className="print-check"
      onToggle={(e) => {
        const open = e.currentTarget.open
        expand(open)
        if (!open) {
          job.current?.abort()
          reset()
        }
      }}
    >
      <summary>Compare rendered audio</summary>
      {expanded && (
        <div className="stack">
          <p>
            Compare up to 60 seconds at 48 kHz with earlier effect history. A is current and B is the selected
            revision. The preview stays outside the project.
          </p>
          <div className="flex wrap">
            <label>
              A start{' '}
              <Num
                label="Comparison start frame"
                min={0}
                max={1e12 - frames}
                value={start}
                disabled={running}
                onSet={(v) => {
                  reset()
                  setStart(v)
                }}
              />
            </label>
            <label>
              Frames{' '}
              <Num
                label="Comparison length"
                min={1}
                max={Math.min(MAX_CHECK_FRAMES, 1e12 - start)}
                value={frames}
                disabled={running}
                onSet={(v) => {
                  reset()
                  setFrames(v)
                }}
              />
            </label>
          </div>
          <label>
            Align
            <select
              aria-label="Comparison alignment"
              value={byBeat ? 'beat' : 'frame'}
              disabled={running}
              onChange={(e) => {
                reset()
                setBeat(e.target.value === 'beat')
              }}
            >
              <option value="frame">Same absolute frame</option>
              <option value="beat">Same musical tick at start</option>
            </select>
          </label>
          {windows ? (
            <small>
              A {clock(start)} · B {clock(windows.b.start)} · B frame {windows.b.start.toLocaleString()} ·{' '}
              {clock(frames)} long.{' '}
              {byBeat ? 'The starts share a tick. Later tempo differences remain audible.' : ''}
            </small>
          ) : (
            <p role="alert">Choose an earlier start or shorter duration.</p>
          )}
          <div className="flex wrap">
            <label>
              <input
                type="checkbox"
                checked={match}
                disabled={running}
                onChange={(e) => {
                  reset()
                  setMatch(e.target.checked)
                }}
              />{' '}
              Match B to A in LUFS
            </label>
            {!match && (
              <label>
                B trim{' '}
                <Num
                  label="Rendered B trim"
                  min={-48}
                  max={24}
                  step={0.1}
                  value={trim}
                  disabled={running}
                  onSet={(v) => {
                    reset()
                    setTrim(v)
                  }}
                />{' '}
                dB
              </label>
            )}
          </div>
          {running ? (
            <div className="between">
              <progress aria-label="Version comparison progress" value={progress} max={100} />
              <Btn title="Cancel render check" onClick={() => job.current?.abort()}>
                Cancel
              </Btn>
            </div>
          ) : (
            <Btn title="Render both versions" disabled={active || !windows} onClick={() => void run()}>
              Render both versions
            </Btn>
          )}
          {error && (
            <p role="alert" className="hot">
              {error}
            </p>
          )}
          {result && check && (
            <>
              <Trace check={check} />
              <small>
                Unadjusted A {loudness(check.reportA.lufs)} · B {loudness(check.reportB.lufs)} · applied B
                trim {result.gainDb.toFixed(2)} dB
              </small>
              <div className="comparison-reading" role="group" aria-label="Difference measurement">
                <b>
                  {result.changed === 0
                    ? 'Exact null'
                    : result.changed.toLocaleString() + ' differing frames'}{' '}
                  · {result.frames.toLocaleString()} checked
                </b>
                <span>
                  Peak {db(result.peak)} · RMS {db(result.rms)}
                </span>
                <span>Correlation {result.correlation?.toFixed(5) ?? 'unavailable'}</span>
                {result.changed > 0 && (
                  <span>
                    First change at frame {start + result.first} · largest at {start + result.peakAt}
                  </span>
                )}
              </div>
              {result.changed > 0 && (
                <div className="flex wrap">
                  <Btn title="Locate first change" disabled={active} onClick={() => locate(result.first)}>
                    Locate first change
                  </Btn>
                  {result.peakAt !== result.first && (
                    <Btn
                      title="Locate peak difference"
                      disabled={active}
                      onClick={() => locate(result.peakAt)}
                    >
                      Locate peak difference
                    </Btn>
                  )}
                </div>
              )}
              {result.fullScale > 0 && (
                <small className="hot">
                  Difference reaches full scale. Lower your monitor level before playing it.
                </small>
              )}
              {available ? (
                <div className="flex wrap">
                  {(['a', 'b', 'difference'] as const).map((v, i) => (
                    <Btn
                      key={v}
                      title={['Hear rendered A', 'Hear rendered B', 'Hear rendered A − B'][i]}
                      active={paired && u.auditionMode === v}
                      disabled={active}
                      onClick={() => void listen(v)}
                    >
                      {['A', 'B', 'A − B'][i]}
                    </Btn>
                  ))}
                  <Btn
                    title="Stop rendered comparison"
                    disabled={!paired}
                    onClick={() => u.endAudition('versions')}
                  >
                    Stop
                  </Btn>
                </div>
              ) : (
                <small>
                  Live playback is unavailable. The WAV includes the complete measured difference.
                </small>
              )}
              <Btn
                title="Download difference WAV"
                onClick={() => download(check.difference, 'mixelry-difference.wav')}
              >
                Download difference WAV
              </Btn>
              <small>
                32-bit float stereo · A minus adjusted B. Both traces and the difference use the same peak
                scale.
              </small>
            </>
          )}
        </div>
      )}
    </details>
  )
}
