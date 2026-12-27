import { audioClip, newTrack, songTemplate } from '../src/domain'
import { decode, mixdownToHandle, mixdownWithReport, recording, type ExportOptions } from '../src/media'
export { codecCapabilities } from '../src/media'

// Imported only by media-browser.ts. These are controlled measurement signals.
const frames = 96373
const rate = 48000
const left = Float32Array.from({ length: frames }, (_, i) =>
  Math.fround(0.34 * Math.sin(i * (0.03 + i * 0.0000007))),
)
const right = Float32Array.from({ length: frames }, (_, i) =>
  Math.fround(0.19 * Math.cos(i * (0.183 + i * 0.000001))),
)
const pcm = { rate, channels: [left, right] }
const take = recording(pcm, 'Signal.wav')
let url: string | undefined

function correlation(reference: Float32Array, actual: Float32Array, offset = 0) {
  let cross = 0,
    aa = 0,
    bb = 0
  for (let i = Math.max(0, -offset); i < Math.min(reference.length, actual.length - offset); i++) {
    const a = reference[i],
      b = actual[i + offset]
    aa += a * a
    bb += b * b
    cross += a * b
  }
  return cross / Math.sqrt(aa * bb)
}

export async function run(options: Omit<ExportOptions, 'artwork'> & { testCover?: boolean }) {
  const original = await take
  const song = songTemplate('Controlled signal')
  const track = newTrack('audio', 'Signal')
  track.clips.push(audioClip(original.asset))
  song.tracks.push(track)
  const sources = { [original.asset.id]: original.pcm }
  if (options.format === 'wav') {
    const controller = new AbortController()
    let cancelled = false
    try {
      await mixdownWithReport(song, sources, options, {
        signal: controller.signal,
        progress: () => controller.abort(),
      })
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'AbortError')) throw error
      cancelled = true
    }
    if (!cancelled) throw new Error('Cancellation was ignored')
  }
  const start = performance.now()
  const settings: ExportOptions = { title: 'Verification', artist: 'mixelry', ...options }
  if (options.testCover) {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 32
    const paint = canvas.getContext('2d')!
    paint.fillStyle = '#7accda'
    paint.fillRect(0, 0, 32, 32)
    settings.artwork = await new Promise<Blob>((resolve) =>
      canvas.toBlob((blob) => resolve(blob!), 'image/png'),
    )
    settings.album = 'Validation'
    settings.trackNumber = 7
  }
  const { blob, report } = await mixdownWithReport(song, sources, settings)
  const encoded = performance.now()
  if (url) URL.revokeObjectURL(url)
  url = URL.createObjectURL(blob)
  const anchor = document.querySelector('a')!
  anchor.href = url
  anchor.download = 'test.' + options.format
  if (left.byteLength === 0 || right.byteLength === 0) throw new Error('Live source was detached')
  const base = {
    bytes: blob.size,
    rendered: report.frames,
    rate: report.rate,
    milliseconds: Math.round(encoded - start),
    isolation: crossOriginIsolated,
    gpu: !!(await navigator.gpu?.requestAdapter()),
  }
  try {
    const decoded = await decode(blob, 'download')
    const { asset, pcm } = decoded
    const sameRate = asset.rate === rate && asset.channels === 2
    return {
      ...base,
      decoded: asset.frames,
      decodedRate: asset.rate,
      channels: asset.channels,
      codec: asset.codec,
      decodeMs: Math.round(performance.now() - encoded),
      metadata: asset.metadata,
      matches: sameRate ? [correlation(left, pcm.channels[0]), correlation(right, pcm.channels[1])] : [],
    }
  } catch (error) {
    return { ...base, decodeError: String(error) }
  }
}

export async function direct() {
  const root = await navigator.storage.getDirectory()
  const name = 'mixelry-test-' + crypto.randomUUID()
  const handle = await root.getFileHandle(name, { create: true })
  const original = await take
  const song = songTemplate('Direct write')
  const track = newTrack('audio', 'Signal')
  track.clips.push(audioClip(original.asset))
  song.tracks.push(track)
  const sources = { [original.asset.id]: original.pcm }
  const results = []
  try {
    for (const format of ['wav', 'flac', 'mp3'] as const) {
      const options = { format }
      const report = await mixdownToHandle(song, sources, options, handle)
      const file = await handle.getFile()
      const decoded = await decode(file, name)
      if (report.frames !== frames || decoded.asset.frames !== frames)
        throw new Error('Wrong direct output duration')
      const controller = new AbortController()
      let cancelled = false
      try {
        await mixdownToHandle(
          song,
          sources,
          { format: 'wav', bits: 32, range: { start: 0, end: 84000 } },
          handle,
          {
            signal: controller.signal,
            progress: () => controller.abort(),
          },
        )
      } catch (error) {
        if (!(error instanceof DOMException && error.name === 'AbortError')) throw error
        cancelled = true
      }
      if (!cancelled) throw new Error('File cancellation ignored')
      const checked = await decode(await handle.getFile(), name)
      if (decoded.asset.id !== checked.asset.id) throw new Error('Cancellation changed the previous file')
      results.push([format, report.frames, decoded.asset.size])
    }
    return results
  } finally {
    await root.removeEntry(name)
  }
}
