import { strict as assert } from 'node:assert'
import test from 'node:test'
import { DecodedAudio } from '../src/media/spool'
import { readWindow } from '../src/media/stream'
import { printSources } from '../src/media'
import { newTrack, songTemplate } from '../src/domain'
import { CACHE_LIMIT, footer, FOOTER_BYTES, FOOTER_VERSION } from '../src/media/cache'

test('Decoded packet collector promotes late-sized sources to bounded pages without moving samples', async () => {
  const count = 410375
  const left = Float32Array.from({ length: count }, (_, i) => Math.sin(i * 0.01271))
  const right = Float32Array.from({ length: count }, (_, i) => Math.cos(i * 0.0021))
  for (const estimate of [256, count]) {
    const sink = new DecodedAudio({ estimate, rate: 48000, channels: 2 }, undefined, 1024 * 1024)
    let start = 0
    for (const packet of [256, 250, 1152, 3000, 520, 12800, 230500, 7335, 125260, 4096, count]) {
      const size = Math.min(packet, count - start)
      await sink.add(size, (plane, channel, skip) => {
        const source = channel ? right : left
        plane.set(source.subarray(start + skip, start + skip + plane.length))
      })
      start += size
    }
    const output = await sink.finish()
    assert.equal(output.stream?.frames, count)
    assert.equal(output.stream?.backing, 'blob')
    assert.equal(output.stream?.blob.size, count * 8)
    const whole = await readWindow(output.stream!, 0, count)
    assert.deepEqual(whole[0], left)
    assert.deepEqual(whole[1], right)
    const subset = await readWindow(output.stream!, 130999, 295000)
    assert.deepEqual(subset[0], left.slice(130999, 295000))
    assert.deepEqual(subset[1], right.slice(130999, 295000))
    assert.equal(output.channels[0].length, Math.ceil(count / 256) * 2)
  }
})

test('Packet collector enforces descriptor bounds and never accepts non-finite samples', async () => {
  assert.throws(
    () => new DecodedAudio({ estimate: CACHE_LIMIT, channels: 2, rate: 48000 }),
    /long compressed/,
  )
  const sink = new DecodedAudio({ estimate: 1024, channels: 2, rate: 48000 })
  await assert.rejects(
    sink.add(1, (plane) => {
      plane[0] = Number.NaN
    }),
    /Non-finite/,
  )
  await assert.rejects(sink.finish(), /no complete/)
})

test('Decoded cache identity never matches unknown or damaged footer fields', async () => {
  const id = 'a'.repeat(64)
  const original = {
    version: FOOTER_VERSION,
    id,
    digest: 'b'.repeat(64),
    frames: 8,
    channels: 2,
    rate: 48000,
  }
  const make = (overrides: object) => {
    const bytes = new Uint8Array(FOOTER_BYTES + 64)
    bytes.set(new TextEncoder().encode(JSON.stringify({ ...original, ...overrides })), 64)
    return new Blob([bytes])
  }
  assert.deepEqual(await footer(make({}), id), original)
  for (const invalid of [
    { version: 'unknown' },
    { id: 'other' },
    { channels: 4 },
    { rate: 0 },
    { frames: 7 },
    { digest: 'short' },
  ])
    assert.equal(await footer(make(invalid), id), undefined)
  assert.equal(await footer(new Blob(['not a spool']), id), undefined)
})

test('Worker render snapshots leave timeline previews and non-active branch media in the editor', async () => {
  const song = songTemplate()
  const track = newTrack('instrument', 'Layered')
  track.instrument = {
    type: 'sampler',
    params: {},
    assetId: 'source',
    layers: [{ type: 'sampler', params: {}, zones: [{ assetId: 'secondary', root: 60, low: 0, high: 127 }] }],
  }
  song.tracks.push(track)
  song.master.effects.push({
    type: 'convolution',
    id: 'effect',
    enabled: true,
    params: {},
    assetId: 'impulse',
  })
  const sink = new DecodedAudio({ estimate: 1024, channels: 2, rate: 48000 }, undefined, 4096)
  await sink.add(1024, (plane) => {
    plane.fill(0.5)
  })
  const source = await sink.finish()
  const secondary = { rate: 48000, channels: [new Float32Array(64)] }
  const send = printSources(song, { source, secondary, unused: secondary, impulse: secondary })
  assert.deepEqual(Object.keys(send).sort(), ['impulse', 'secondary', 'source'])
  assert.equal(send.source.channels.length, 0)
  assert.equal(source.channels.length, 2)
  assert.equal(send.source.stream, source.stream)
})
