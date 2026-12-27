import { strict as a } from 'node:assert'
import { test } from 'node:test'
import { slide } from '../src/slide'
import { mergeSlices } from '../src/arrange'
import { audioClip, newTrack, songTemplate, splitAt, update, sourceFrame } from '../src/domain'
import { Envelope } from '../src/engine/math'
import { RATE } from '../src/model'

const source = {
  id: 'b'.repeat(64),
  name: 'signal.wav',
  channels: 2,
  rate: 44100,
  frames: 44100 * 5,
  size: 882000,
  codec: 'wav',
}
const assets = { [source.id]: source }
function cuts(reverse = false) {
  const s = songTemplate(),
    t = newTrack('audio', 'Input'),
    c = audioClip(source, 0)
  c.reverse = reverse
  c.automation = [
    {
      param: 'gainDb',
      points: [
        { frame: 0, value: 1, curve: 0.68 },
        { frame: 111111, value: -52, curve: -0.82 },
        { frame: c.length, value: -1, curve: 0 },
      ],
    },
  ]
  s.tracks.push(t)
  t.clips = [c]
  splitAt(s, [], RATE, assets)
  splitAt(s, [], RATE * 3, assets)
  return { s, t, c }
}
test('rolling either cut preserves outer bounds and every source position for reversed 44.1 kHz slices', () => {
  for (const reverse of [false, true]) {
    const { s, t, c } = cuts(reverse)
    const key = t.clips[1].id
    for (const side of ['left', 'right'] as const)
      for (const delta of [127, -8021]) {
        const changed = update(s, (d) => slide(d, [key], delta, side, assets))
        const clips = changed.tracks[0].clips
        a.equal(clips[0].start, 0)
        a.equal(clips[2].start + clips[2].length, c.length)
        for (const clip of clips) {
          if (clip.kind !== 'audio') a.fail()
          for (let i = 0; i < clip.length; i += 127)
            a.ok(
              Math.abs(sourceFrame(clip, source.rate, i) - sourceFrame(c, source.rate, clip.start + i)) <
                1e-7,
            )
        }
      }
  }
})
test('slide keeps center media fixed, rejects exhausted handles and skips no member of a failing group', () => {
  const { s, t } = cuts()
  const key = t.clips[1].id
  const moved = update(s, (d) => slide(d, [key], 308, 'slide', assets))
  const [left, center, right] = moved.tracks[0].clips
  a.equal(left.length, RATE + 308)
  a.deepEqual(center, { ...t.clips[1], start: RATE + 308 })
  a.equal(right.start, RATE * 3 + 308)
  a.equal(right.length, 2 * RATE - 308)
  a.throws(() => update(s, (d) => slide(d, [key], -RATE, 'slide', assets)), /frame/)
  a.throws(() => update(s, (d) => slide(d, [key, t.clips[0].id], 716, 'slide', assets)), /overlap/)
  a.equal(t.clips[0].length, RATE)
})
test('joined clip keeps both partial gain curves at every sample and rejects incompatible modulation', () => {
  const { s, t, c } = cuts()
  const ids = t.clips.map((v) => v.id)
  const whole = update(s, (d) => {
    mergeSlices(d.tracks[0], ids, assets)
  })
  const expected = new Envelope(c.automation![0].points)
  const actual = new Envelope(whole.tracks[0].clips[0].automation![0].points)
  let worst = 0
  for (let i = 0; i < c.length; i++) worst = Math.max(worst, Math.abs(actual.at(i) - expected.at(i)))
  a.ok(worst < 1e-8, String(worst))
  a.throws(
    () =>
      update(s, (d) => {
        d.tracks[0].clips[1].automation![0].lfo = { shape: 'sine', depth: 4, periodTicks: 500 }
        mergeSlices(d.tracks[0], ids, assets)
      }),
    /Consolidate/,
  )
  a.equal(s.tracks[0].clips.length, 3)
})
