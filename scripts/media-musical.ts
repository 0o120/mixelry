/** Reproducible A5 timing and tuning benchmark using calibration signals only. */
import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import { cpus, platform, release } from 'node:os'
import { contour, rhythm } from '../src/analysis/music'
import { autoTune, correctPitch, corrections } from '../src/analysis/musical/tuning'
import { audioClip } from '../src/domain'
import { RATE, type Asset } from '../src/model'

function source(channels: Float32Array[]) {
  const frames = channels[0].length
  const asset: Asset = {
    id: 'f'.repeat(64),
    rate: RATE,
    name: 'Calibration',
    channels: channels.length,
    size: frames * channels.length * 4,
    frames,
    codec: 'float',
  }
  return { clip: audioClip(asset), pcm: { rate: RATE, channels } }
}
const round = (n: number) => Math.round(n * 1000) / 1000
async function timed<T>(fn: () => Promise<T>) {
  const at = performance.now()
  const value = await fn()
  return { value, ms: round(performance.now() - at) }
}
async function timing() {
  const samples = new Float32Array(RATE * 120)
  const positions: number[] = []
  for (let i = 0; i < 240; i++) {
    const frame = 7313 + i * 24000 - 6 * i * i
    samples[frame] = i % 4 === 0 ? 0.88 : 0.35
    positions.push(frame)
  }
  const { value, ms } = await timed(() => rhythm(source([samples])))
  assert.deepEqual(
    value.onsets.map((o) => o.frame),
    positions,
  )
  const best = value.tempos[0]
  assert.deepEqual(best.grid, positions)
  assert.equal(best.phase, 7313)
  return {
    seconds: 120,
    onsets: value.onsets.length,
    firstBpm: best.firstBpm,
    lastBpm: best.lastBpm,
    rmsFrames: best.rmsFrames,
    ms,
  }
}

async function tuning() {
  const code = readFileSync('node_modules/signalsmith-stretch/SignalsmithStretch.mjs', 'utf8')
  const x = new Float32Array(RATE * 90)
  let phase = 0
  for (let i = 0; i < x.length; i++) {
    const f = 444 * 2 ** ((35 * Math.sin((2 * Math.PI * 5 * i) / RATE)) / 1200)
    phase += (2 * Math.PI * f) / RATE
    x[i] = 0.21 * Math.sin(phase) + 0.09 * Math.sin(2 * phase + 0.2) + 0.04 * Math.sin(3 * phase + 0.5)
  }
  const original = source([x, x.map((v) => -v)])
  const { value: data, ms: analysisMs } = await timed(() => contour(original))
  assert.equal(data.notes.length, 1)
  const settings = { strength: 100, flatten: 100, transitionMs: 20, formants: true }
  const plan = corrections(data, autoTune(data, 0, 'Chromatic', 0.85), settings)
  assert.equal(plan.length, 1)
  const {
    value: { pcm },
    ms: renderMs,
  } = await timed(() =>
    correctPitch(code, {
      source: original,
      corrections: plan,
      settings,
      selection: { start: data.start, end: data.stop },
    }),
  )
  const [left, right] = pcm.channels
  assert.equal(left.length, x.length)
  let worst = 0,
    peak = 0,
    nullPeak = 0
  for (let i = 0; i < left.length; i++) {
    peak = Math.max(peak, Math.abs(left[i]))
    nullPeak = Math.max(nullPeak, Math.abs(left[i] + right[i]))
  }
  assert.equal(nullPeak, 0)
  for (let second = 1; second < 89; second++) {
    const crossings: number[] = []
    for (let i = second * RATE; i < (second + 1) * RATE; i++) {
      if (left[i] >= 0 && left[i - 1] < 0) crossings.push(i - left[i] / (left[i] - left[i - 1]))
    }
    const hz = (RATE * (crossings.length - 1)) / (crossings.at(-1)! - crossings[0])
    worst = Math.max(worst, 1200 * Math.abs(Math.log2(hz / 440)))
  }
  assert.ok(worst < 0.2, 'Pitch error on a one-second window exceeded 0.2 cents')
  return {
    seconds: 90,
    rate: RATE,
    channels: 2,
    observations: data.points.length,
    analysisMs,
    renderMs,
    totalSpeed: round(90000 / (analysisMs + renderMs)),
    peak,
    nullPeak,
    worstCents: round(worst),
  }
}
console.log(
  JSON.stringify(
    {
      node: process.version,
      os: platform() + ' ' + release(),
      cpu: cpus()[0]?.model,
      rhythm: await timing(),
      pitch: await tuning(),
      maxRssMiB: round(process.resourceUsage().maxRSS / 1024),
    },
    null,
    2,
  ),
)
