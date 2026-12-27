import { audioClip, newTrack, songTemplate } from '../src/domain'
import { decode, mixdownWithReport } from '../src/media'
import { cacheDirectory, cleanupDecodedCache, fileName, syncCacheLeases } from '../src/media/cache'
import { readWindow } from '../src/media/stream'
import { hashBlob } from '../src/storage/hash'

export { cleanupDecodedCache }
export function releaseMedia() {
  syncCacheLeases({})
}

export async function inspectMedia() {
  const file = document.querySelector('input')!.files![0]
  const start = performance.now()
  const { asset, pcm } = await decode(file, file.name).catch((error) => {
    throw new Error('Decode failed · ' + String(error))
  })
  const decoded = performance.now()
  const { stream } = pcm
  if (!stream) throw new Error('Long source was not streamed.')
  const sources = { [asset.id]: pcm }
  syncCacheLeases(sources)
  const song = songTemplate()
  const track = newTrack('audio', 'Long')
  track.clips.push(audioClip(asset))
  song.tracks.push(track)
  const range = { start: asset.frames - 48000, end: asset.frames }
  const expected = await readWindow(stream, range.start, range.end).catch((error) => {
    throw new Error('Source window failed · ' + String(error))
  })
  const output = await mixdownWithReport(song, sources, {
    format: 'wav',
    bits: 32,
    range,
    cacheBytes: 1024 * 1024,
  }).catch((error) => {
    throw new Error('Selection render failed · ' + String(error))
  })
  const rendered = performance.now()
  const final = await decode(output.blob, 'segment.wav')
  if (final.asset.frames !== 48000) throw new Error('Incorrect selection length')
  const correlations: number[] = []
  for (let c = 0; c < 2; c++) {
    let xx = 0,
      yy = 0,
      xy = 0
    for (let i = 0; i < 48000; i++) {
      const sample = final.pcm.channels[c][i]
      const t = (i + range.start) / 48000
      const reference = c ? Math.cos(2 * Math.PI * 1709 * t) : Math.sin(2 * Math.PI * 997 * t)
      if (sample !== expected[c][i]) throw new Error('Streamed render differs from source at ' + i)
      xx += reference * reference
      yy += sample * sample
      xy += reference * sample
    }
    correlations.push(xy / Math.sqrt(xx * yy))
  }
  const modified =
    stream.backing === 'opfs'
      ? (await (await (await cacheDirectory()).getFileHandle(fileName(asset.id))).getFile()).lastModified
      : null
  return {
    id: asset.id,
    frames: asset.frames,
    rate: asset.rate,
    backing: stream.backing,
    cacheDigest: await hashBlob(stream.blob).catch((error) => {
      throw new Error('Cache hash failed · ' + String(error))
    }),
    modified,
    outputDigest: final.asset.id,
    stream: output.report.stream,
    peakBytes: pcm.channels.reduce((n, channel) => n + channel.byteLength, 0),
    correlations,
    decodeMs: Math.round(decoded - start),
    printMs: Math.round(rendered - decoded),
  }
}

// The harness operates only in an ephemeral context on an isolated test origin.
export async function alterDerivedCache(id: string) {
  if (!/^[a-f0-9]{64}$/.test(id)) throw new Error('Invalid fixture ID')
  const directory = await cacheDirectory()
  const handle = await directory.getFileHandle(fileName(id))
  // Fault injection on a 1.38 GB fixture must not require another 1.38 GB
  // staged writable copy. Use one checked in-place byte in a test worker.
  if ((await handle.getFile()).size > 512 * 1024 * 1024) {
    const injector = new Worker('./inject.js')
    try {
      await new Promise<void>((resolve, reject) => {
        injector.onmessage = (event) =>
          event.data === 'ok' ? resolve() : reject(new Error(String(event.data)))
        injector.onerror = (event) => reject(new Error(event.message))
        injector.postMessage(handle)
      })
    } finally {
      injector.terminate()
    }
    return
  }
  const previous = new Uint8Array(await (await handle.getFile()).slice(4096, 4097).arrayBuffer())
  previous[0] ^= 1
  const writer = await handle.createWritable({ keepExistingData: true })
  await writer.write({ type: 'write', position: 4096, data: previous })
  await writer.close()
}

export async function sentinel(create: boolean) {
  const directory = await cacheDirectory()
  const handle = await directory.getFileHandle('unrelated-test-marker', { create })
  if (create) {
    const writer = await handle.createWritable()
    await writer.write('unrelated')
    await writer.close()
  }
  return (await handle.getFile()).text()
}
