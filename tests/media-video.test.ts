import { strict as assert } from 'node:assert'
import test from 'node:test'
import { audioClip, extent, newTrack, sliceClip, songTemplate } from '../src/domain'
import { TempoMap } from '../src/engine/time'
import { endFrame } from '../src/engine/graph'
import { RATE, type Asset, type AudioClip } from '../src/model'
import { defaultPicture, validatePictures, type PictureClip } from '../src/media/video/types'
import {
  interpolate,
  linkedExtent,
  pictureCount,
  pictures,
  pictureTime,
  setFade,
  sliceStyle,
  steppedFrame,
  timecode,
  transition,
} from '../src/media/video/items'
import { windowFor } from '../src/media/window'

test('the frame following a fractional-rate endpoint is excluded and the last included frame remains addressable', () => {
  for (const fps of [24000 / 1001, 24, 25, 30000 / 1001, 30, 50, 60000 / 1001, 60]) {
    for (const index of [1, 2, 3, 5, 27, 295, 1445, 289730, 5023130]) {
      const boundary = Math.round((index * RATE) / fps)
      assert.equal(pictureCount(boundary, fps), index)
      assert.equal(pictureCount(boundary - 1, fps), index)
      assert.equal(pictureCount(boundary + 1, fps), index + 1)
      const next = steppedFrame(boundary, fps, 1)
      assert.equal(steppedFrame(next, fps, -1), boundary)
      assert.equal(pictureCount(next, fps), index + 1)
    }
  }
  assert.equal(timecode(1602, 30000 / 1001), '00:00:00:01')
})

test('trim and repeated split preserve absolute transition phases and interpolated visual keyframes', () => {
  for (const kind of ['dissolve', 'slide', 'wipe'] as const) {
    const item: PictureClip = {
      ...defaultPicture,
      id: 'still',
      kind: 'still',
      assetId: 'image',
      name: 'Flat',
      length: 96000,
      start: 0,
      offset: 0,
      transition: kind,
      fadeIn: 72000,
      fadeOut: 60000,
      keys: [
        { ...defaultPicture, frame: 34000, opacity: 0.31, x: 0.19 },
        { ...defaultPicture, frame: 93000, opacity: 0.8, x: 0.7 },
      ],
    }
    const trim = (input: PictureClip, a: number, b: number): PictureClip => ({
      ...input,
      ...sliceStyle(input, a, b, input.length),
      length: b - a,
      start: input.start + a,
    })
    const a = trim(item, 0, 22511),
      b = trim(item, 22511, item.length)
    const c = trim(b, 6844, b.length - 8000),
      d = trim(c, 8197, c.length - 12000)
    for (const part of [a, b, c, d]) {
      for (let i = 0; i < part.length; i += 137) {
        assert.ok(Math.abs(transition(part, i) - transition(item, i + part.start)) < 1e-10)
        const state = interpolate(part, i),
          reference = interpolate(item, i + part.start)
        assert.ok(Math.abs(state.opacity - reference.opacity) < 1e-10)
        assert.ok(Math.abs(state.x - reference.x) < 1e-10)
      }
    }
    assert.ok(transition(b, 0) > 0.25)
    setFade(b, true, 4800)
    assert.equal(transition(b, 0), 0)
    assert.equal(transition(b, 2400), 0.5)
  }
})

function fixture(durationOffset: number, sync: number) {
  const asset: Asset = {
    id: 'd'.repeat(64),
    name: 'Guide',
    size: 1024,
    frames: 44100 * 2,
    rate: 44100,
    channels: 2,
    codec: 'AAC',
    metadata: { pictureKind: 'video', videoStart: '.125', pictureDuration: String(96000 + durationOffset) },
  }
  const clip = audioClip(asset, 48000)
  clip.picture = { ...defaultPicture, sync, durationOffset, fadeIn: 48000, fadeOut: 24000 }
  const track = newTrack('audio', 'Linked')
  track.clips.push(clip)
  const song = songTemplate()
  song.tracks = [track]
  const assets = { [asset.id]: asset }
  return { song, track, clip, assets, asset }
}
test('linked A/V offset retains the longer stream and carries positive or negative picture overlap through cuts', () => {
  for (const [extra, sync] of [
    [24000, -12000],
    [-16000, 30000],
    [-24000, -18000],
    [18000, 5000],
    [0, 0],
  ]) {
    const { song, track, clip, assets, asset } = fixture(extra, sync)
    const [original] = pictures(song)
    const expected = clip.start + Math.max(clip.length, clip.length + extra + sync)
    assert.equal(original.length, clip.length + extra)
    assert.equal(clip.start + linkedExtent(clip), expected)
    assert.equal(extent(song), expected)
    assert.equal(endFrame(song), expected)
    assert.equal(windowFor(song, { format: 'wav' }, {}).frames, expected)
    const map = new TempoMap(song.tempo)
    const cut = clip.start + 38513
    const a = sliceClip(clip, { start: clip.start, end: cut }, map, assets) as AudioClip
    const b = sliceClip(clip, { start: cut, end: clip.start + clip.length }, map, assets, true) as AudioClip
    track.clips = [a, b]
    const [first, last] = pictures(song)
    assert.equal(first.length + last.length, original.length)
    assert.equal(first.length, 38513)
    assert.equal(last.length, b.length + extra)
    assert.equal(extent(song), expected)
    assert.equal(endFrame(song), expected)
    assert.equal(windowFor(song, { format: 'wav' }, {}).frames, expected)
    for (const p of [first, last]) {
      for (let i = 0; i < p.length; i += 1535) {
        const frame = p.start + p.sync + i
        assert.ok(Math.abs(pictureTime(p, asset, frame) - pictureTime(original, asset, frame)) < 1e-9)
        assert.ok(
          Math.abs(transition(p, i) - transition(original, frame - original.start - original.sync)) < 1e-9,
        )
      }
    }
    validatePictures(song, assets)
  }
})
test('a second audio slice beyond picture end does not invent a held picture, and invalid phases fail validation', () => {
  const { song, track, clip, assets } = fixture(-48000, 36000)
  const map = new TempoMap(song.tempo)
  track.clips = [sliceClip(clip, { start: clip.start + 61000, end: clip.start + clip.length }, map, assets)]
  assert.equal(pictures(song).length, 0)
  assert.equal(extent(song), 144000)
  assert.equal(endFrame(song), 144000)
  track.clips = [clip]
  clip.picture!.transitionRange = { inStart: 0.6, inEnd: 0.55, outStart: 1, outEnd: 0 }
  assert.throws(() => validatePictures(song, assets), /picture/)
})
