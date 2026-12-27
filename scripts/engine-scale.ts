import { Transport } from '../src/engine/live'
import { inspectPcm, waveHeader } from '../src/media/pcm'
import { BLOCK_FRAMES } from '../src/media/stream'
import { testClip, testSong, testTrack } from './engine-fixtures'
import type { PCM } from '../src/model'

function leftCode(n: number) {
  return ((n * 13 + 743) % 13117) - 6021
}
function rightCode(n: number) {
  return ((n * 71 + 23) % 23219) - 11101
}

/** One-hour synthetic random-access WAV, fragmented into one-second clips.
 * This isolates live feeder behavior from the separate media decoder test. */
export async function scaleProof() {
  const seconds = 3600,
    rate = 48000,
    frames = seconds * rate
  const segment = new Uint8Array(rate * 4)
  const view = new DataView(segment.buffer)
  for (let i = 0; i < rate; i++) {
    view.setInt16(i * 4, leftCode(i), true)
    view.setInt16(i * 4 + 2, rightCode(i), true)
  }
  const period = new Blob([segment])
  const file = new Blob([
    waveHeader({ rate, channels: 2, frames, bits: 16 }),
    ...Array.from({ length: seconds }, () => period),
  ])
  const layout = await inspectPcm(file)
  if (layout.frames !== frames || file.size < 600 * 1024 ** 2)
    throw new Error('Synthetic file size mismatch.')
  const streamed: PCM = {
    rate,
    channels: [],
    stream: {
      id: 'long',
      channels: 2,
      frames,
      blockSize: BLOCK_FRAMES,
      previewStride: 256,
      blob: file,
      layout,
    },
  }
  const song = testSong(),
    track = testTrack('hour')
  for (let i = 0; i < seconds; i++)
    track.clips.push({
      ...testClip('long', rate, rate * i, rate * i),
      id: 'cut-' + i,
    })
  const points = Array.from({ length: seconds * 5 + 1 }, (_, i) => ({
    frame: i * 9600,
    value: i % 2 ? -6 : 0,
    curve: 0,
  }))
  track.automation = [{ param: 'gainDb', points }]
  song.tracks.push(track)
  const errors: string[] = []
  let maxError = 0,
    observed = 0,
    bytes = 0,
    evictions = 0
  const times: number[] = [],
    cycles: { opened: number; peakBytes: number; released: number }[] = []
  for (let cycle = 0; cycle < 2; cycle++) {
    const transport = new Transport()
    const d = transport.diagnostics
    let peakBytes = 0
    transport.onerror = (e) => errors.push(e)
    transport.onmeter = () => {
      peakBytes = Math.max(peakBytes, d.bytes)
      bytes = Math.max(bytes, d.bytes)
    }
    const begin = performance.now()
    transport.update(song, { long: streamed })
    await transport.resume()
    const opened = performance.now() - begin
    if (d.rate !== rate) throw new Error('Scale test requires 48 kHz.')
    const n = cycle === 0 ? 220 : 20
    for (let i = 0; i < n; i++) {
      const start = i === 0 ? frames - 4096 : ((i * 853) % (seconds - 1)) * rate + rate - 621
      const length = 3072
      const before = performance.now()
      await transport.record(start, 0, { busId: track.id, preRoll: 0 })
      const result = await transport.finish(start + length)
      times.push(performance.now() - before)
      if (result.frames !== length || result.gaps)
        throw new Error('Scale record mismatch: ' + result.frames + ' frames, ' + result.gaps + ' gaps')
      const [left, right] = result.pcm.channels
      for (let j = 0; j < length; j++) {
        const frame = start + j,
          t = frame % rate
        const phase = (frame % 19200) / 9600
        const db = -6 * (phase < 1 ? phase : 2 - phase)
        const gain = 10 ** (db / 20) / 32768
        maxError = Math.max(
          maxError,
          Math.abs(left[j] - leftCode(t) * gain),
          Math.abs(right[j] - rightCode(t) * gain),
        )
        observed++
      }
      transport.stop()
      if (maxError > 1e-6 || d.faults || d.missingFrames || d.bytes > d.limit)
        throw new Error('Scale playback error ' + JSON.stringify({ i, start, maxError, diagnostics: d }))
    }
    transport.update(testSong(), {})
    await transport.resume()
    const until = performance.now() + 3000
    while (d.bytes && performance.now() < until) await new Promise((resolve) => setTimeout(resolve, 30))
    cycles.push({ opened, peakBytes, released: d.bytes })
    if (d.bytes !== 0) throw new Error('PCM pages survived project replacement.')
    evictions += d.evictions
    await transport.close()
  }
  if (!bytes || evictions < 512 || errors.length)
    throw new Error('Scale fixture did not cover eviction ' + JSON.stringify({ bytes, evictions, errors }))
  times.sort((a, b) => a - b)
  return {
    seconds,
    frames,
    fileBytes: file.size,
    rate,
    clips: track.clips.length,
    points: points.length,
    cycles,
    requests: times.length,
    captureAndSeekP95Ms: times[Math.floor(0.95 * times.length)],
    framesChecked: observed,
    maxError,
    peakBytes: bytes,
    evictions,
    isolated: crossOriginIsolated,
    errors,
  }
}
