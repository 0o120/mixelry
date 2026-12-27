import { strict as a } from 'node:assert'
import { test } from 'node:test'
import { audioClip, fx, newTrack, songTemplate } from '../src/domain'
import { renderFile, selectionPrerollStart } from '../src/media/render'
import { decodeFile } from '../src/media/decode'
import { RATE, type Sources } from '../src/model'
import { RENDER_SIZE } from '../src/media/common'

function session() {
  const s = songTemplate('Selected sound')
  const t = newTrack('audio', 'Speakers')
  const asset = {
    id: 'e'.repeat(64),
    size: 352844,
    codec: 'PCM',
    rate: 44100,
    frames: 88200,
    name: 'Left and right',
    channels: 2,
  }
  const c = audioClip(asset)
  c.fadeOut = 27100
  c.fadeShape = 'smooth'
  c.reverse = true
  c.automation = [
    {
      param: 'gainDb',
      points: [
        { frame: 7, value: -6, curve: 0.55 },
        { frame: 93028, value: 1, curve: 0 },
      ],
    },
  ]
  t.automation.push({
    param: 'pan',
    points: [
      { frame: 11, value: -0.7, curve: -0.88 },
      { frame: 70001, value: 0.24, curve: 0.27 },
      { frame: 95011, value: 1, curve: 0 },
    ],
  })
  t.clips.push(c)
  s.tracks.push(t)
  const l = Float32Array.from({ length: asset.frames }, (_, i) => 0.3 * Math.sin(i * 0.32))
  const r = Float32Array.from({ length: asset.frames }, (_, i) => 0.2 * Math.sin(i * 0.82 + 0.4))
  const sources: Sources = { [asset.id]: { rate: asset.rate, channels: [l, r] } }
  return { s, t, c, sources }
}
test('stateless late cuts retain exact stereo source phase through curved automation at all four delivery rates', async () => {
  const { s, sources } = session()
  const range = { start: 49457, end: 93211 }
  for (const rate of [44100, 48000, 88200, 96000]) {
    const from = Math.round((range.start * rate) / RATE),
      to = Math.round((range.end * rate) / RATE)
    a.equal(selectionPrerollStart(s, from), Math.floor(from / RENDER_SIZE) * RENDER_SIZE)
    const options = { format: 'wav' as const, bits: 32 as const, rate }
    const full = await renderFile(s, sources, options)
    const cut = await renderFile(s, sources, { ...options, range })
    const aa = (await decodeFile(full.blob, 'Full.wav')).pcm
    const bb = (await decodeFile(cut.blob, 'Selection.wav')).pcm
    a.equal(bb.channels[0].length, to - from)
    for (let ch = 0; ch < 2; ch++) a.deepEqual(bb.channels[ch], aa.channels[ch].subarray(from, to))
  }
})
test('stateful paths keep all pre-roll, including delay input before a far cut', async () => {
  const { s, t, c, sources } = session()
  t.effects = [fx('delay')]
  a.equal(selectionPrerollStart(s, 84800), 0)
  const range = { start: 70291, end: 93001 }
  const options = { format: 'wav' as const, bits: 32 as const }
  const full = (await decodeFile((await renderFile(s, sources, options)).blob, 'Full.wav')).pcm
  const part = (await decodeFile((await renderFile(s, sources, { ...options, range })).blob, 'Selection.wav'))
    .pcm
  a.deepEqual(part.channels[0], full.channels[0].subarray(range.start, range.end))
  t.effects[0].enabled = false
  a.ok(selectionPrerollStart(s, 84800) > 0)
  t.macros = [{ id: 'blend', name: 'Control', value: 1, targets: [] }]
  a.equal(selectionPrerollStart(s, 84800), 0)
  delete t.macros
  c.automation![0].mod = { source: 'notes', trackId: 'trigger', depth: 4 }
  a.equal(selectionPrerollStart(s, 84800), 0)
  c.automation = []
  s.tracks.push(newTrack('instrument', 'Auxiliary'))
  a.equal(selectionPrerollStart(s, 84800), 0)
})
