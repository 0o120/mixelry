import { useEffect, useRef, useState } from 'react'
import meterURL from '../analysis/meter-worklet.ts?worker&url'
import type { ExportReport } from '../media'
import { Btn, type Props } from './common'

export function LiveLevels({ u }: Props) {
  const [report, setReport] = useState<ExportReport>()
  const [missed, setMissed] = useState(0)
  const [error, setError] = useState(false)
  const ref = useRef<Worker | null>(null)
  const node = u.transport.output,
    ctx = u.transport.context,
    active = u.playing
  useEffect(() => {
    if (!node || !ctx) return
    let cancelled = false,
      tap: AudioWorkletNode | undefined
    setError(false)
    setReport(undefined)
    setMissed(0)
    const worker = (ref.current = new Worker(new URL('../analysis/meter-worker.ts', import.meta.url), {
      type: 'module',
      name: 'mixelry loudness',
    }))
    worker.onmessage = (e) => {
      setReport(e.data.stats)
      setMissed(e.data.gaps)
    }
    worker.onerror = () => setError(true)
    void ctx.audioWorklet
      .addModule(meterURL)
      .then(() => {
        if (cancelled) return
        tap = new AudioWorkletNode(ctx, 'mixelry-level-collector', {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          outputChannelCount: [1],
        })
        tap.onprocessorerror = () => setError(true)
        const channel = new MessageChannel()
        worker.postMessage({ op: 'attach', rate: ctx.sampleRate, port: channel.port1 }, [channel.port1])
        tap.port.postMessage(channel.port2, [channel.port2])
        node.connect(tap)
        tap.connect(ctx.destination)
        worker.postMessage({ op: 'listen', active: u.playing })
      })
      .catch(() => {
        if (!cancelled) setError(true)
      })
    return () => {
      cancelled = true
      if (tap) {
        try {
          node.disconnect(tap)
        } catch {}
        tap.port.close()
        tap.disconnect()
      }
      worker.terminate()
      ref.current = null
    }
  }, [ctx, node, u])
  useEffect(() => {
    ref.current?.postMessage({ op: 'listen', active })
  }, [active])
  const level = (v?: number) => (typeof v === 'number' && Number.isFinite(v) ? v.toFixed(1) : '—')
  if (!ctx) return null
  return (
    <div className="live-levels">
      <Btn title="Reset live loudness" onClick={() => ref.current?.postMessage({ op: 'reset' })}>
        Reset
      </Btn>
      {error ? (
        <span>Live measurement unavailable. Choose Measure mix.</span>
      ) : (
        <>
          <span>Live LUFS</span>
          <span>
            Momentary <b>{level(report?.momentaryLufs)}</b>
          </span>
          <span>
            Short <b>{level(report?.shortTermLufs)}</b>
          </span>
          <span>
            Integrated <b>{level(report?.lufs)}</b>
          </span>
          <span>
            True peak{' '}
            <b className={(report?.truePeakDb ?? -1) > 0 ? 'hot' : ''}>{level(report?.truePeakDb)} dBTP</b>
          </span>
          <span>
            RMS <b>{level(report?.rmsDb)} dBFS</b>
          </span>
          <span>
            Range <b>{report && report.frames >= report.rate * 3 ? level(report.rangeLu) : '—'} LU</b>
          </span>
          <span className={report?.clipped ? 'hot' : ''}>
            Above unity <b>{report?.clipped?.toLocaleString() ?? '—'}</b>
          </span>
          {report && <span>{(report.frames / report.rate).toFixed(1)} s measured</span>}
          {missed > 0 && <span className="hot">{missed.toLocaleString()} frames missed</span>}
        </>
      )}
    </div>
  )
}
