import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { testClip, testSong } from '../scripts/engine-fixtures'
import { clipTiming, visiblePitch, planTime, attachTime, type TimeChange } from '../src/clip-time'
import { originalInput, resized, printedClip } from '../src/stretch-edit'
import { sliceClip, sourceFrame } from '../src/domain'
import { type AudioClip, type Asset, RATE } from '../src/model'
import { TempoMap } from '../src/engine/time'
import { retuneLength } from '../src/clip-time'
const map = new TempoMap(testSong().tempo)
function source(id: string, frames: number, rate = RATE): Asset {
  return { id, rate, frames, channels: 2, size: frames * 8 + 44, codec: 'wav', name: 'Native.wav' }
}
const assets: Record<string, Asset> = { fixture: source('fixture', 192000) }
function apply(c: AudioClip, len: number, change?: TimeChange) {
  const root = originalInput(c, assets)
  const next = resized(c, c.start, len, map) as AudioClip
  const plan = planTime(c, root, next, assets[c.assetId].rate, change)
  const key = plan.pitch || root.length !== plan.renderLength ? 'printed-' + plan.renderLength : undefined
  if (key) assets[key] = source(key, plan.renderLength)
  return attachTime(next, root, plan, key)
}
test('an original import, repeated stretch, independent rate and native linked rate have distinct persistent values', () => {
  const original = testClip('fixture', 96000)
  const c = apply(apply(original, 120000), 144000, { pitch: { semitones: -4 } })
  retuneLength(c, 192000)
  assert.deepEqual(clipTiming(c), {
    stretch: 1.5,
    originalLength: 96000,
    varispeed: 0.75,
    effective: 0.5,
    preservePitch: true,
    semitones: -4,
    changed: true,
  })
  const linked = apply(c, 192000, { preservePitch: false })
  assert.deepEqual(clipTiming(linked), { ...clipTiming(c), preservePitch: false })
  const reprinted = apply(linked, 192000, { preservePitch: true })
  assert.deepEqual(clipTiming(reprinted), clipTiming(c))
  assert.equal(reprinted.stretchSource?.assetId, original.assetId)
  assert.equal(reprinted.stretchSource?.renderedLength, 144000)
  assert.equal(reprinted.stretchSource?.length, 96000)
  assert.equal(originalInput(reprinted, assets).length, 96000)
})
test('zero-shift linked mode uses the original sample stream and a pitch-only render detaches one linked copy', () => {
  const original = { ...testClip('fixture', 96000), group: 'two' }
  const linked = apply(original, 144000, { preservePitch: false })
  assert.equal(linked.assetId, original.assetId)
  assert.equal(linked.stretchSource, undefined)
  assert.equal(linked.speed, 2 / 3)
  assert.equal(clipTiming(linked).stretch, 1.5)
  const pitched = apply(original, 96000, { pitch: { semitones: 5 } })
  assert.equal(pitched.group, undefined)
  assert.equal(pitched.stretchSource?.pitch?.semitones, 5)
  assert.equal(original.group, 'two')
  const neutral = apply(pitched, 96000, { pitch: { semitones: 0 } })
  assert.equal(neutral.assetId, original.assetId)
  assert.equal(clipTiming(neutral).changed, false)
})
test('pitch curve endpoints interpolate at a cut and scale into the surviving clip', () => {
  const c = apply(testClip('fixture', 96000), 144000, {
    pitch: {
      semitones: 0,
      points: [
        { at: 0, semitones: -4 },
        { at: 0.5, semitones: 4 },
        { at: 1, semitones: 0 },
      ],
    },
  })
  const cut = sliceClip(c, { start: 36000, end: 108000 }, map, assets) as AudioClip
  const visible = visiblePitch(cut, RATE)
  assert.deepEqual(visible?.points, [
    { at: 0, semitones: 0 },
    { at: 0.5, semitones: 4 },
    { at: 1, semitones: 2 },
  ])
  const shorter = apply(cut, 48000)
  assert.deepEqual(shorter.stretchSource?.pitch?.points, visible?.points)
  assert.equal(clipTiming(shorter).stretch, 1)
})
test('mapping a reverse or forward fractional cut back to the source undoes both varispeed and stretch', () => {
  for (const rate of [44100, 48000, 96000])
    for (const reverse of [false, true]) {
      const c = { ...testClip('native', 94080), offset: 135.5, reverse }
      const media = {
        native: source('native', rate * 4, rate),
        wet: source('wet', Math.round((141120 * rate) / RATE), rate),
      }
      const printed = printedClip(resized(c, 0, 141120, map) as AudioClip, c, 'wet')
      retuneLength(printed, 188160)
      const cut = sliceClip(printed, { start: 1001, end: 108075 }, map, media) as AudioClip
      const root = originalInput(cut, media)
      assert.equal(root.length, 53537)
      assert.equal(root.assetId, 'native')
      for (const i of [0, 1024, root.length - 1]) {
        const expected = sourceFrame(c, rate, 500.5 + i)
        assert.ok(Math.abs(sourceFrame(root, rate, i) - expected) < 1e-6)
      }
    }
})
