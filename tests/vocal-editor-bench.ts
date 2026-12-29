/** Synthetic benchmark. It reads only the pinned DSP library and generates
 * calibration bursts in memory. No system playback, downloads or media I/O. */
import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import { bursts, frequency } from './vocal-editor-signal'
import { RATE } from '../src/model'
import { contour } from '../src/analysis/music'
import { beginPlan, changesFor, moveNote, planTune, storeEdit } from '../src/analysis/musical/note-edit'
import { correctPitch, rebase } from '../src/analysis/musical/tuning'
import { validateVocalEdit } from '../src/analysis/musical/vocal-state'
import { TempoMap } from '../src/engine/time'
import { encodeRecording } from '../src/media/decode'

const kernel = readFileSync('node_modules/signalsmith-stretch/SignalsmithStretch.mjs', 'utf8')
const seconds = 90
const input = await bursts(RATE, seconds, 444, seconds, 28)
const start = performance.now()
const data = await contour(input)
const analyzed = performance.now()
assert.equal(data.notes.length, seconds)
let plan = planTune(data, beginPlan(data), 0, new TempoMap(input.song.tempo), undefined, 'hard')
for (let i = 0; i < data.notes.length; i++)
  plan = moveNote(data, plan, i, i % 2 ? 'move' : 'end', i % 3 ? -2100 : 2496)
const { pitch, timing } = changesFor(data, plan)
const changed = performance.now()
const result = await correctPitch(kernel, {
  source: input,
  selection: { start: 0, end: seconds * RATE },
  settings: plan.settings,
  corrections: pitch,
  timing,
  monitor: true,
})
const printed = performance.now()
const captured = await encodeRecording(result.pcm, 'Benchmark.wav')
const clip = rebase(input.clip, captured.asset.id, result.from)
const record = storeEdit(clip, input.clip, result.from, data, plan)
validateVocalEdit(record, { ...input.project.assets, [captured.asset.id]: captured.asset })
const written = performance.now()
const reference = await contour({ clip, pcm: result.pcm })
const verified = performance.now()
assert.equal(reference.notes.length, data.notes.length)
let maxCents = 0,
  maxFrames = 0
for (const [i, n] of plan.notes.entries()) {
  const hz = frequency(result.pcm.channels[0], RATE, n.outStart / RATE + 0.13, n.outEnd / RATE - 0.13)
  maxCents = Math.max(maxCents, Math.abs(1200 * Math.log2(hz / 440)))
  maxFrames = Math.max(
    maxFrames,
    Math.abs(n.outStart - reference.notes[i].start),
    Math.abs(n.outEnd - reference.notes[i].end),
  )
}
let nullPeak = 0
for (let i = 0; i < result.pcm.channels[0].length; i++)
  nullPeak = Math.max(nullPeak, Math.abs(result.pcm.channels[0][i] + result.pcm.channels[1][i]))
assert.equal(nullPeak, 0)
const rounded = (x: number) => +x.toFixed(3)
console.log(
  JSON.stringify(
    {
      node: process.version,
      seconds,
      rate: RATE,
      notes: data.notes.length,
      blocks: pitch.length,
      anchors: timing?.length,
      milliseconds: {
        analysis: rounded(analyzed - start),
        plan: rounded(changed - analyzed),
        render: rounded(printed - changed),
        encodeAndValidate: rounded(written - printed),
        remeasure: rounded(verified - written),
      },
      speedIncludingAnalysisAndPrint: rounded((seconds * 1000) / (written - start)),
      maxCents: rounded(maxCents),
      maxFrames,
      nullPeak,
      recipeBytes: JSON.stringify(record).length,
      waveBytes: captured.asset.size,
      processHighWaterMiB: rounded(process.resourceUsage().maxRSS / 1024),
    },
    null,
    2,
  ),
)
assert.ok(maxCents < 2)
assert.ok(maxFrames < 20)
