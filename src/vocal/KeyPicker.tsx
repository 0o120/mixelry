import { useState } from 'react'
import type { Rhythm } from '../analysis/music'
import { analyze } from '../analysis/jobs'
import { region } from '../analysis/render'
import { RATE, type AudioClip } from '../model'
import { Btn, type Props } from '../ui/common'

export function KeyPicker({
  u,
  choose,
  initial,
}: { choose: (root: number, scale: number) => void; initial?: string } & Props) {
  const [source, setSource] = useState(initial)
  const [estimate, setEstimate] = useState<Pick<Rhythm, 'keys' | 'keyScore' | 'key'>>()
  const sources = u.song.tracks.flatMap((t) =>
    t.clips
      .filter((c): c is AudioClip => c.kind === 'audio' && !!u.sources[c.assetId])
      .map((c) => ({
        c,
        label:
          (t.name === c.name ? t.name : t.name + ' · ' + c.name) + ' · ' + (c.start / RATE).toFixed(2) + ' s',
      })),
  )
  const clip = sources.find(({ c }) => c.id === source)?.c ?? sources[0]?.c
  if (!clip) return null
  const start =
    u.range && u.range.start < clip.start + clip.length && u.range.end > clip.start
      ? Math.max(0, u.range.start - clip.start)
      : 0
  const end = Math.min(
    clip.length,
    start + 120 * RATE,
    u.range && u.range.end > clip.start && u.range.start < clip.start + clip.length
      ? u.range.end - clip.start
      : Infinity,
  )
  function detect(c: AudioClip) {
    setEstimate(undefined)
    void u.work('Detect key and scale', async (job) => {
      const { keys, keyScore, key } = await analyze(
        'rhythm',
        { region: region(u, c), options: { start, end, purpose: 'key' } },
        job,
      )
      job.signal?.throwIfAborted()
      setEstimate({ keys, keyScore, key })
    })
  }
  return (
    <div className="vt-key">
      <div className="vt-key-row">
        <select
          aria-label="Key detection source"
          value={clip.id}
          onChange={(e) => {
            setSource(e.target.value)
            setEstimate(undefined)
          }}
        >
          {sources.map(({ label, c }) => (
            <option key={c.id} value={c.id}>
              {label}
            </option>
          ))}
        </select>
        <Btn title="Detect key" disabled={!!u.job || u.capture.busy} onClick={() => detect(clip)}>
          Detect key
        </Btn>
      </div>
      {estimate ? (
        <div role="status">
          <small>
            {!estimate.keys.length
              ? 'Too few clear pitches. Try a longer accompaniment.'
              : (estimate.key === 'Uncertain' ? 'Weak match' : 'Key suggestions') +
                ' · ' +
                Math.round(estimate.keyScore * 100) +
                '% confidence'}
          </small>
          <div className="vt-row">
            {estimate.keys.map((k) => (
              <Btn key={k.label} title={'Use ' + k.label} onClick={() => choose(k.root, k.minor ? 2 : 1)}>
                {k.label}
              </Btn>
            ))}
          </div>
        </div>
      ) : (
        <small>
          Choose an accompaniment for the clearest match. Reads {((end - start) / RATE).toFixed(1)} s locally.
        </small>
      )}
    </div>
  )
}
