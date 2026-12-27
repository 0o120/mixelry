import { test } from 'node:test'
import { strict as a } from 'node:assert'
import { Preview } from '../src/media/preview'
import { extrema, pyramid, rememberPeaks } from '../src/wave'
test('zoom caches reproduce exact extrema for arbitrary cut edges and reversed slices', () => {
  let seed = 9
  const rng = () => {
    seed = (1664525 * seed + 1013904223) >>> 0
    return seed / 4294967296
  }
  const data = Float32Array.from({ length: 170023 }, () => rng() * 2 - 1)
  const levels = pyramid(data)
  a.ok(levels.length > 2)
  a.equal(pyramid(data), levels)
  for (let i = 0; i < 1000; i++) {
    const start = Math.floor((data.length - 128) * rng())
    const end = Math.min(data.length, start + 1 + Math.floor(rng() * 2 ** Math.floor(rng() * 18)))
    const expected = [Infinity, -Infinity]
    for (let f = start; f < end; f++) {
      expected[0] = Math.min(expected[0], data[f])
      expected[1] = Math.max(expected[1], data[f])
    }
    a.deepEqual(extrema(data, start, end, levels), expected)
    a.deepEqual(extrema(data, end, start, levels), expected)
  }
})
test('a coded peak belongs only to its half-open pixel interval', () => {
  const plane = new Float32Array(4100)
  plane[2048] = 1
  a.deepEqual(extrema(plane, 0, 2048), [0, 0])
  a.deepEqual(extrema(plane, 2048, 4096), [0, 1])
  a.deepEqual(extrema(plane, 4096, 4100), [0, 0])
  a.deepEqual(extrema(plane, 4100, 5000), [0, 0])
})

test('worker extrema agree with a raw index across both sides of every boundary and arbitrary crop positions', () => {
  let seed = 981
  const next = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 0x100000000
  }
  const data = Float32Array.from({ length: 2256783 }, () => next() - 0.5)
  const reference = pyramid(data.subarray())
  const builder = new Preview(1, data.length)
  builder.add([data.subarray(0, 3555)], 3555)
  builder.add([data.subarray(3555)], data.length - 3555)
  rememberPeaks(data, builder.finish()[0], builder.stride)
  const cells = pyramid(data)
  a.equal(cells[0].size, builder.stride)
  const compare = (l: number, r: number) =>
    a.deepEqual(extrema(data, l, r, cells), extrema(data, l, r, reference))
  for (let i = 0; i < data.length; i += builder.stride) {
    compare(i - 1, i)
    compare(i, i + 1)
    compare(i + builder.stride, i - 0.37)
  }
  for (let i = 0; i < 5000; i++) {
    const x = next() * data.length
    compare(x, Math.min(data.length, x + next() * next() * 1600000))
  }
  const spikes = new Float32Array(8193)
  spikes[6143] = 1.2
  spikes[6144] = -0.65
  const peaks = new Preview(1, spikes.length)
  peaks.add([spikes], spikes.length)
  rememberPeaks(spikes, peaks.finish()[0], peaks.stride)
  a.deepEqual(extrema(spikes, 0, 6144), [0, spikes[6143]])
  a.deepEqual(extrema(spikes, 6144, 8193), [spikes[6144], 0])
})
