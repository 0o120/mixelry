/** Repeated generated channel-coded impulses. One-hour run:
 * npx tsx scripts/media-bench.ts 3600
 * Uses a native composite Blob as the source and a forward-only verification
 * sink so measurements exclude file-picker and physical storage latency. */
import { strict as assert } from 'node:assert'
import { cpus, totalmem, release, platform } from 'node:os'
import { audioClip, newTrack, songTemplate } from '../src/domain'
import { decodeFile } from '../src/media/decode'
import { waveHeader } from '../src/media/pcm'
import { renderTo } from '../src/media/render'

const duration = Number(process.argv[2] || 300)
assert.ok(Number.isInteger(duration) && duration >= 180 && duration <= 28800)
const rate = 48000,
  channels = 2,
  frames = duration * rate
const cacheBytes = 1024 * 1024
const chunk = new Uint8Array(rate * channels * 2)
const view = new DataView(chunk.buffer)
view.setInt16(4 * 123, 8192, true)
view.setInt16(4 * 313 + 2, -16384, true)
const pulse = new Blob([chunk])
const file = new Blob(
  [waveHeader({ rate, frames, channels, bits: 16 }), ...Array.from({ length: duration }, () => pulse)],
  { type: 'audio/wav' },
)
const start = performance.now()
let peakArrayBuffers = 0,
  peakRss = 0,
  peakHeap = 0
const samples: { phase: string; elapsedMs: number; rss: number; heap: number; buffers: number }[] = []
let last = -Infinity
function measure(phase: string) {
  const now = performance.now()
  if (now - last < 100) return
  last = now
  const { rss, arrayBuffers, heapUsed } = process.memoryUsage()
  peakArrayBuffers = Math.max(peakArrayBuffers, arrayBuffers)
  peakRss = Math.max(peakRss, rss)
  peakHeap = Math.max(peakHeap, heapUsed)
  if (!samples.length || samples.at(-1)?.phase !== phase || now - start - samples.at(-1)!.elapsedMs > 10000)
    samples.push({ phase, elapsedMs: Math.round(now - start), rss, heap: heapUsed, buffers: arrayBuffers })
}
measure('start')
const { asset, pcm } = await decodeFile(file, 'Synthetic.wav', {
  progress() {
    measure('decode')
  },
})
const loaded = performance.now()
assert.ok(pcm.stream)
assert.equal(asset.frames, frames)
const song = songTemplate('Streaming benchmark')
const track = newTrack('audio', 'Measurement')
track.clips.push(audioClip(asset))
song.tracks.push(track)
let bytes = 0,
  samplesChecked = 0,
  left = 0,
  right = 0
const report = await renderTo(
  song,
  { [asset.id]: pcm },
  { format: 'wav', bits: 32, cacheBytes },
  async (data, pos) => {
    assert.equal(pos, bytes)
    bytes += data.length
    if (!pos) return
    const out = new DataView(data.buffer, data.byteOffset, data.length)
    const count = data.length / 8
    const tick = samplesChecked % rate
    for (const [frame, channel, expected] of [
      [123, 0, 0.25],
      [313, 1, -0.5],
    ]) {
      const offset = (frame + rate - tick) % rate
      if (offset >= count) continue
      assert.equal(out.getFloat32(8 * offset + channel * 4, true), expected)
      assert.equal(out.getFloat32(8 * offset + (1 - channel) * 4, true), 0)
      if (channel) right++
      else left++
    }
    samplesChecked += count
    measure('render')
  },
)
const finish = performance.now()
assert.equal(left, duration)
assert.equal(right, duration)
assert.equal(samplesChecked, frames)
assert.equal(report.frames, frames)
assert.ok(report.stream && report.stream.maxCacheBytes <= cacheBytes)
assert.equal(report.stream.missingFrames, 0)
assert.ok(report.stream.evictions)
console.log(
  JSON.stringify(
    {
      node: process.version,
      cpu: cpus()[0].model,
      ram: totalmem(),
      os: platform() + ' ' + release(),
      duration,
      frames,
      inputBytes: file.size,
      outputBytes: bytes,
      rate,
      channels,
      decodeMs: Math.round(loaded - start),
      renderMs: Math.round(finish - loaded),
      renderRealtimeFactor: Number(((duration * 1000) / (finish - loaded)).toFixed(2)),
      previewBytes: pcm.channels.reduce((sum, c) => sum + c.byteLength, 0),
      cacheBytes,
      measured: report.stream,
      left,
      right,
      peakArrayBuffers,
      peakRss,
      peakHeap,
      samples,
    },
    null,
    2,
  ),
)
