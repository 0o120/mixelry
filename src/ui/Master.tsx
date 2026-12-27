import { LiveLevels } from './LiveLevels'
import { useEffect, useRef, useState } from 'react'
import { Activity, AudioLines } from 'lucide-react'
import { clamp, extent } from '../domain'
import { measureMix, type ExportReport } from '../media'
import { tune } from '../engine/tuner'
import { Btn, canvasContext, type Props, useSize } from './common'

export function Master({ u }: Props) {
  const { ref, w, h } = useSize<HTMLCanvasElement>()
  const [measured, setMeasured] = useState<{ head: string; report: ExportReport }>()
  const [input, setInput] = useState(false)
  const [fft, setFft] = useState(4096)
  const stats = useRef<HTMLOutputElement>(null)
  const node = u.transport.output
  const context = u.transport.context
  const stream = u.capture.stream
  const current = input && !!stream
  const output = measured?.head === u.revision.id ? measured.report : null
  useEffect(() => {
    const canvas = ref.current
    if (!canvas) return
    const g = canvasContext(canvas, w, h)
    const splitAt = w * 0.55,
      phaseAt = w * 0.79
    function background() {
      g.fillStyle = '#111418'
      g.fillRect(0, 0, w, h)
      g.font = '10px "IBM Plex Mono", monospace'
      g.fillStyle = '#abb6c2'
      g.fillText('SPECTRUM', 9, 16)
      g.fillText('WAVE', splitAt + 9, 16)
      g.fillText('PHASE', phaseAt + 9, 16)
      for (const f of [50, 100, 200, 500, 1000, 2000, 5000, 10000]) {
        const x = (Math.log10(f / 20) / 3) * splitAt
        g.fillStyle = '#262c34'
        g.fillRect(x, 22, 1, h - 42)
        if (w > 730 || [100, 1000, 10000].includes(f)) {
          g.fillStyle = '#939daa'
          g.fillText(f >= 1000 ? String(f / 1000) + 'k' : String(f), x - 7, h - 5)
        }
      }
      for (let i = 0; i < 5; i++) {
        const y = 24 + ((h - 48) * i) / 4
        g.fillStyle = '#2a2d35'
        g.fillRect(0, y, splitAt, 1)
        if (h > 140) {
          g.fillStyle = '#a1aaba'
          g.fillText(String(-24 * i), 2, y + 10)
        }
      }
      g.fillStyle = '#343944'
      g.fillRect(splitAt, 0, 1, h)
      g.fillRect(phaseAt, 0, 1, h)
      g.fillRect(splitAt, h * 0.54, w - splitAt, 1)
      g.fillRect((w + phaseAt) / 2, 23, 1, h - 32)
    }
    background()
    if (!node || !context || w < 2 || h < 32) return
    const source = current ? context.createMediaStreamSource(stream) : node
    const split = context.createChannelSplitter(2)
    const left = context.createAnalyser(),
      right = context.createAnalyser()
    left.fftSize = right.fftSize = fft
    left.smoothingTimeConstant = right.smoothingTimeConstant = 0.55
    source.connect(split)
    split.connect(left, 0)
    split.connect(right, 1)
    const l = new Float32Array(fft),
      r = new Float32Array(fft),
      L = new Float32Array(fft / 2),
      R = new Float32Array(fft / 2)
    let raf = 0,
      last = 0,
      readout = 0
    const plot = (now: number) => {
      raf = requestAnimationFrame(plot)
      if (now - last < 40) return
      last = now
      background()
      left.getFloatFrequencyData(L)
      right.getFloatFrequencyData(R)
      left.getFloatTimeDomainData(l)
      right.getFloatTimeDomainData(r)
      g.fillStyle = '#89d6c6'
      let prev = 0
      for (let x = 0; x < splitAt; x += 2) {
        const f = 20 * 1000 ** (x / splitAt)
        const n = clamp(Math.round((f * fft) / context.sampleRate), 0, L.length - 1)
        let db = -120
        for (let k = Math.min(prev, n); k <= n; k++) db = Math.max(db, L[k], R[k])
        prev = n
        const size = clamp((db + 96) / 96, 0, 1) * Math.max(0, h - 48)
        g.fillRect(x, h - 24 - size, 1.5, size)
      }
      g.strokeStyle = '#9bc7fa'
      g.lineWidth = 1.1
      g.beginPath()
      for (let x = 0; x < phaseAt - splitAt; x++) {
        const k = Math.floor((x * fft) / (phaseAt - splitAt))
        const y = h * 0.54 - clamp(l[k], -1, 1) * h * 0.39
        g.lineTo(x + splitAt, y)
      }
      g.stroke()
      const radius = Math.max(1, Math.min((w - phaseAt) * 0.45, h * 0.4))
      let ll = 0,
        rr = 0,
        lr = 0,
        peak = 0
      g.fillStyle = '#bbed7c9c'
      const mono = current && u.capture.channels === 1
      for (let i = 0; i < fft; i++) {
        const a = l[i],
          b = mono ? a : r[i]
        ll += a * a
        rr += b * b
        lr += a * b
        peak = Math.max(peak, Math.abs(a), Math.abs(b))
        if (i % 4 === 0)
          g.fillRect(
            (w + phaseAt) / 2 + clamp((a - b) / 2, -1, 1) * radius,
            h * 0.54 - clamp((a + b) / 2, -1, 1) * radius,
            1.25,
            1.25,
          )
      }
      if (now - readout > 140 && stats.current) {
        readout = now
        const tuning = tune(ll >= rr ? l : r, context.sampleRate)
        stats.current.textContent =
          (tuning
            ? tuning.name +
              ' · ' +
              tuning.hz.toFixed(1) +
              ' Hz · ' +
              (tuning.cents >= 0 ? '+' : '') +
              tuning.cents.toFixed(1) +
              ' ct · ' +
              Math.round(tuning.confidence * 100) +
              '% confidence'
            : 'No stable pitch') +
          '     Peak ' +
          (peak ? (20 * Math.log10(peak)).toFixed(1) : '−∞') +
          ' dBFS     Correlation ' +
          (ll && rr ? (lr / Math.sqrt(ll * rr)).toFixed(2) : '—')
      }
    }
    raf = requestAnimationFrame(plot)
    return () => {
      cancelAnimationFrame(raf)
      try {
        source.disconnect(split)
      } catch {}
      split.disconnect()
      left.disconnect()
      right.disconnect()
    }
  }, [u, node, context, stream, current, w, h, fft, ref])
  function analyzeMix() {
    const head = u.revision.id
    void u.work('Measure full mix', async (job) => {
      const report = await measureMix(u.song, u.sources, { format: 'wav', bits: 32 }, job)
      setMeasured({ head, report })
    })
  }
  const level = (n: number) => (Number.isFinite(n) ? n.toFixed(1) : '—')
  return (
    <div className="master-analysis">
      <div className="piano-tools">
        <Btn title="Measure full mix" disabled={!extent(u.song)} onClick={analyzeMix}>
          <Activity />
          Measure mix
        </Btn>
        {stream && (
          <Btn title="Inspect input" active={current} onClick={() => setInput(!current)}>
            <AudioLines />
            Input
          </Btn>
        )}
        <select aria-label="Live FFT size" value={fft} onChange={(e) => setFft(+e.target.value)}>
          {[2048, 4096, 8192, 16384].map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </select>
        <output ref={stats}>{node ? 'Listening to output' : 'Play a source to activate live meters.'}</output>
      </div>
      <LiveLevels u={u} />
      <div className="master-analysis-row">
        <div className="live-scope">
          <canvas ref={ref} aria-label="Spectrum, oscilloscope and stereo vectorscope" role="img" />
        </div>
        {output && (
          <dl className="readings">
            <dt>Full mix</dt>
            <dd>{output.frames.toLocaleString()} fr</dd>
            <dt>Integrated</dt>
            <dd>{level(output.lufs)} LUFS</dd>
            <dt>Range</dt>
            <dd>{output.frames >= output.rate * 3 ? level(output.rangeLu) : '—'} LU</dd>
            <dt>True peak</dt>
            <dd>{level(output.truePeakDb)} dBTP</dd>
            <dt>RMS</dt>
            <dd>{level(output.rmsDb)} dBFS</dd>
            <dt>Above unity</dt>
            <dd>{output.clipped}</dd>
          </dl>
        )}
      </div>
      <small>
        {current ? 'Live input' : 'Live output includes previews and click.'} The full-mix measurement
        excludes both.
      </small>
    </div>
  )
}
