import { useAuditionSpace } from '../../ui/audition-space'
import { useMemo, useState } from 'react'
import { Square } from 'lucide-react'
import type { PCM } from '../../model'
import { Btn, type Props } from '../../ui/common'
import { audition, title, type Prepared } from './project'
import { seconds } from './Voices'
function overview(pcm: PCM, peak: number) {
  const length = pcm.channels[0].length,
    scale = 13 / Math.max(0.001, peak)
  let path = ''
  for (let i = 0; i < 520; i++) {
    let max = 0
    const stop = Math.floor((length * (i + 1)) / 520)
    for (const plane of pcm.channels)
      for (let j = Math.floor((length * i) / 520); j < stop; j++) max = Math.max(max, Math.abs(plane[j]))
    const h = max * scale
    path += 'M' + i + ' ' + (14 - h).toFixed(1) + ' v' + (2 * h).toFixed(1)
  }
  return path
}
export function Monitor({
  u,
  stage,
  download,
  disabled,
}: { stage: Prepared; download: (n: number) => void; disabled: boolean } & Props) {
  const [solo, setSolo] = useState(false)
  const plan = useMemo(() => audition(stage, solo), [stage, solo])
  const visuals = useMemo(() => stage.results.map((item) => overview(item.pcm, item.peak)), [stage])
  const active = u.pairOwner === 'backing'
  const aligned = !!stage.recipes[0].take
  const live = typeof AudioContext !== 'undefined' && typeof AudioWorkletNode !== 'undefined'
  useAuditionSpace(u, 'backing', plan, live && !disabled ? play : undefined)
  function play(mode: 'a' | 'b' | 'difference', frame?: number) {
    void u.run(() => u.auditionPair(plan.a, plan.b, mode, 0, plan.range, 'backing', plan.extra, frame))
  }
  return (
    <section className="bv-monitor" aria-label="Prepared voices">
      <div className="bv-between">
        <h3>Listen before adding tracks</h3>
        <div className="bv-row">
          <label className="bv-check">
            <input
              checked={solo}
              type="checkbox"
              disabled={disabled}
              onChange={(e) => {
                u.endAudition('backing')
                setSolo(e.target.checked)
              }}
            />
            Solo backing
          </label>
          {(['a', 'b', 'difference'] as const).map((mode, i) => {
            const label = ['Original A', 'Result B', 'Difference'][i]
            return (
              <Btn
                title={label}
                key={mode}
                active={active && u.auditionMode === mode}
                disabled={!live || disabled}
                onClick={() => play(mode)}
              >
                {label}
              </Btn>
            )
          })}
          <Btn title="Stop preview" disabled={!active} onClick={() => u.endAudition('backing')}>
            <Square />
          </Btn>
        </div>
      </div>
      {stage.results.map((item, i) => {
        const db = 20 * Math.log10(Math.max(1e-10, item.peak))
        const hot = db + stage.recipes[i].voice.gainDb > 0
        return (
          <div className="bv-preview" key={i}>
            <div>
              <b>
                {title(stage.recipes[i].voice)} {i + 1}
              </b>
              <div className="bv-part-info">
                {seconds(item.pcm.channels[0].length)} ·{' '}
                <span className={hot ? 'bv-gold' : ''}>{db.toFixed(1)} dBFS</span>
              </div>
            </div>
            <svg
              role="img"
              aria-label={'Voice ' + (i + 1) + ' waveform'}
              viewBox="0 0 520 28"
              preserveAspectRatio="none"
            >
              <path d={visuals[i]} stroke="#b8eb88" strokeWidth={1} />
            </svg>
            <Btn title={'Download voice ' + (i + 1) + ' WAV'} disabled={disabled} onClick={() => download(i)}>
              Download voice {i + 1} WAV
            </Btn>
          </div>
        )
      })}
      <small>
        {!live ? 'Live preview is unavailable here. ' : ''}
        {aligned
          ? 'Compare the original and aligned takes.'
          : 'A plays the lead. B adds the new voices.'}{' '}
        Monitoring uses a 6 dB pad. Downloads contain each raw float voice before mixer gain and pan.
      </small>
    </section>
  )
}
