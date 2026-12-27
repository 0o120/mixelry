import { test } from 'node:test'
import { strict as a } from 'node:assert'
import { audioClip } from '../src/domain'
import type { Asset, AudioClip } from '../src/model'
import { audioLayers, overviewClips } from '../src/overview'
test('dense rows preserve impulses from every subpixel edit and draw the top eight full layers', () => {
  const item = { kind: 'audio' as const, start: 0, length: 3 }
  const slices = Array.from({ length: 30000 }, (_, i) => ({ ...item, start: i * 3 }))
  a.deepEqual(audioLayers(slices, 0, 0.01, 900), new Int32Array(900))
  const stack = Array.from({ length: 2000 }, () => ({ ...item, start: 15, length: 2000 }))
  const result = audioLayers(stack, 0, 0.1, 240)
  a.deepEqual([...result.slice(0, 3)], [0, 0, 1992])
  a.equal(result[200], 1992)
  a.equal(result[201], 0)
})
test('covered column jumps preserve the same front layers as an exhaustive pixel walk', () => {
  const pattern = Array.from({ length: 1200 }, (_, i) => ({
    kind: i % 5 === 1 ? ('midi' as const) : ('audio' as const),
    muted: i % 7 === 2,
    start: (i * 7919) % 42000,
    length: 300 + ((i * 5197) % 6500),
  }))
  for (const ppf of [0.0125, 0.033, 0.347])
    for (const origin of [0, 18990, 40123]) {
      const layers = audioLayers(pattern, origin, ppf, 411)
      for (let x = 0; x < layers.length; x++) {
        let count = 0,
          lo = 0
        for (let i = pattern.length - 1; i >= 0; i--) {
          const c = pattern[i]
          if (
            c.kind === 'audio' &&
            !c.muted &&
            (c.start - origin) * ppf <= x &&
            (c.start + c.length - origin) * ppf >= x + 1 &&
            ++count === 8
          ) {
            lo = i
            break
          }
        }
        a.equal(layers[x], lo)
      }
    }
})

test('only adjacent subpixel source cuts with identical processing can share a waveform', () => {
  const asset: Asset = {
    id: 'a'.repeat(64),
    name: 'test.wav',
    size: 88244,
    frames: 44100,
    channels: 1,
    rate: 44100,
    codec: 'wav',
  }
  const sources = { [asset.id]: { rate: 44100, channels: [new Float32Array(asset.frames)] } }
  const raw = Array.from(
    { length: 100 },
    (_, i) => ({ ...audioClip(asset, i * 480), offset: i * 441, length: 480 }) as AudioClip,
  )
  const before = structuredClone(raw)
  const grouped = overviewClips(raw, sources, 0.001, new Set())
  a.equal(grouped.length, 1)
  a.equal(grouped[0].length, 48000)
  a.equal(overviewClips(raw, sources, 0.001, new Set([raw[20].id])).length, 3)
  a.equal(overviewClips(raw, sources, 0.2, new Set()), raw)
  a.deepEqual(raw, before)
  for (const edit of [
    { gainDb: 1 },
    { channel: 0 },
    { muted: true },
    { offset: 3 },
    { color: '#888888' },
    { speed: 2 },
    { reverse: true },
    { fadeIn: 10 },
    { fadeOut: 1 },
    { length: 472 },
    { start: 2050 },
  ]) {
    const list = raw.slice()
    list[17] = { ...raw[17], ...edit }
    const result = overviewClips(list, sources, 0.001, new Set())
    a.ok(result.length >= 2)
    a.ok(result.some((c) => c.id === raw[17].id) || 'length' in edit)
  }
})
