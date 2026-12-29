/** Developer-only generated signal benchmark. No audio leaves process memory.
 * Compare the user-facing workflows. Separate exports meter every tap while
 * the archive performs one full loudness scan and per-channel peak checks. */
import { strict as assert } from 'node:assert'
import { fixture } from './portable-print-fixture'
import { audioClip, fx, newTrack } from '../src/domain'
import { renderPrints } from '../src/portable-print/render'
import { assemble, recover } from '../src/portable-print/package'
import { renderFile } from '../src/media/render'
import { hashBlob } from '../src/storage/hash'
import { pack, unpack } from '../src/storage/archive'
import type { Rendered } from '../src/portable-print/types'

const round = (value: number) => Math.round(value * 10) / 10
const median = (values: number[]) => values.slice().sort((a, b) => a - b)[Math.floor(values.length / 2)]
async function timed<T>(operation: () => Promise<T>) {
  const start = performance.now()
  const result = await operation()
  return { result, ms: performance.now() - start }
}
async function compare(seconds: number, extra: number, trials: number) {
  const f = await fixture(seconds)
  for (let i = 0; i < extra; i++) {
    const t = newTrack('audio', 'Calibration ' + i, i)
    t.output = f.bus.id
    t.gainDb = -29 - i / 2
    t.pan = (2 * (i + 0.5)) / extra - 1
    t.clips = [audioClip(i % 2 === 0 ? f.room.asset : f.trigger.asset, 1483 + i * 181)]
    t.effects = [fx('eq')]
    f.song.tracks.push(t)
    f.request.picks.push(t.id)
  }
  const single = () => renderPrints(f.request)
  const separate = async () => {
    const chapters: string[] = []
    for (const tap of [f.song.master.id, ...f.request.picks]) {
      const { blob } = await renderFile(f.song, f.sources, {
        format: 'wav',
        bits: 32,
        channels: 2,
        tail: true,
        embedMarkers: false,
        tap,
      })
      chapters.push(await hashBlob(blob))
    }
    return chapters
  }
  const batchMs: number[] = [],
    individualMs: number[] = []
  let output: Rendered | undefined
  for (let i = 0; i < trials; i++) {
    const first = i % 2 === 0 ? await timed(single) : undefined
    const individual = await timed(separate)
    const batch = first ?? (await timed(single))
    assert.deepEqual(
      batch.result.outputs.map((o) => o.assetId),
      individual.result,
    )
    batchMs.push(batch.ms)
    individualMs.push(individual.ms)
    output = batch.result
  }
  assert.ok(output)
  const prepared = assemble(f.project, f.blobs, output)
  const written = await timed(() => pack(prepared.project, prepared.blobs, true))
  const opened = await timed(() => unpack(written.result))
  const restored = recover(opened.result.project, opened.result.blobs).bundle!
  assert.ok(restored)
  assert.deepEqual(
    restored.rendered.portablePrint.outputs.map((o) => o.assetId),
    output.outputs.map((o) => o.assetId),
  )
  return {
    trials,
    outputs: output.outputs.length,
    frames: output.frames,
    latency: output.latency,
    rawBytes: output.outputs.reduce((n, o) => n + o.blob.size, 0),
    archiveBytes: written.result.size,
    registerMs: round(written.ms),
    openAndCheckMs: round(opened.ms),
    singlePassMs: batchMs.map(round),
    separateMs: individualMs.map(round),
    medianSingleMs: round(median(batchMs)),
    medianSeparateMs: round(median(individualMs)),
    ratio: round(median(individualMs) / median(batchMs)),
    identicalDigests: true,
  }
}
await compare(0.38, 0, 1)
const six = await compare(4, 0, 3)
const twelve = await compare(3, 6, 3)
console.log(JSON.stringify({ node: process.version, workflows: [six, twelve] }, null, 2))
