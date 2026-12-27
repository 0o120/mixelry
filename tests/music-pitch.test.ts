import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { contour, pitchToMidi, type Contour } from '../src/analysis/music'
import {
  autoTune,
  correctPitch,
  corrections,
  rebase,
  type TuningSettings,
} from '../src/analysis/musical/tuning'
import { analysisSignal } from '../src/analysis/musical/audio'
import { audioClip, sliceClip, songTemplate } from '../src/domain'
import { TempoMap } from '../src/engine/time'
import { RATE, type Asset, type PCM } from '../src/model'

const kernel = readFileSync('node_modules/signalsmith-stretch/SignalsmithStretch.mjs', 'utf8')
const defaults: TuningSettings = { strength: 100, flatten: 0, transitionMs: 20, formants: true }
const region = (channels: Float32Array[], rate = RATE) => {
  const frames = channels[0].length
  const asset: Asset = {
    id: 'b'.repeat(64),
    name: 'Probe.wav',
    size: frames * channels.length * 4,
    frames,
    rate,
    channels: channels.length,
    codec: 'float',
  }
  return { asset, clip: audioClip(asset), pcm: { channels, rate } as PCM }
}
const sine = (hz: number, rate = RATE, seconds = 2) =>
  Float32Array.from({ length: rate * seconds }, (_, i) => 0.24 * Math.sin((i * 2 * Math.PI * hz) / rate))
function frequency(samples: Float32Array, rate = RATE, start = 0.2, end = 1.8) {
  const crossings: number[] = []
  for (let i = Math.round(start * rate); i < Math.round(end * rate); i++)
    if (samples[i] >= 0 && samples[i - 1] < 0) crossings.push(i - samples[i] / (samples[i] - samples[i - 1]))
  assert.ok(crossings.length > 5)
  return ((crossings.length - 1) * rate) / (crossings.at(-1)! - crossings[0])
}
function print(
  source: ReturnType<typeof region>,
  data: Contour,
  edits: Record<number, number>,
  settings = defaults,
) {
  return correctPitch(kernel, {
    source,
    selection: { start: data.start, end: data.stop },
    channel: data.channel,
    settings,
    corrections: corrections(data, edits, settings),
  })
}

test('36 independent crossing measurements verify 50 and 100 percent corrections across native rates', async (t) => {
  let worst = 0
  for (const rate of [44100, 48000, 96000]) {
    for (const hz of [55.5, 111, 222, 444, 888, 1200]) {
      const input = sine(hz, rate)
      const source = region([input], rate)
      const data = await contour(source)
      assert.equal(data.notes.length, 1)
      const edits = autoTune(data, 0, 'Chromatic', 0.8)
      const nearest = 440 * 2 ** (Math.round(Math.log2(hz / 440) * 12) / 12)
      for (const strength of [50, 100]) {
        const { pcm } = await print(source, data, edits, { ...defaults, strength })
        const measured = frequency(pcm.channels[0], rate)
        const target = hz * (nearest / hz) ** (strength / 100)
        const error = 1200 * Math.abs(Math.log2(measured / target))
        assert.ok(error < 0.03, [rate, hz, strength, measured, error].join(' '))
        worst = Math.max(worst, error)
        assert.equal(pcm.rate, rate)
        assert.equal(pcm.channels[0].length, input.length)
        assert.notEqual(pcm.channels[0], input)
      }
    }
  }
  t.diagnostic('Maximum pitch error ' + worst.toFixed(5) + ' cents')
})

test('wide manual retuning holds calibration level, target frequency, anti-phase stereo and unselected regions', async () => {
  const samples = sine(444, RATE, 3)
  samples.fill(0, 0, 24000)
  samples.fill(0, 120000)
  samples[200] = 0.42
  samples[130000] = -0.23
  const source = region([samples, samples.map((x) => -x)])
  const data = await contour(source)
  assert.equal(data.notes.length, 1)
  const note = data.notes[0]
  assert.ok(Math.abs(note.start - 24000) < 5 && Math.abs(note.end - 120000) < 5)
  assert.deepEqual(corrections(data, { 0: 0 }, { ...defaults, strength: 0 }), [])
  for (const semitones of [-12, -5, 0, 4, 12]) {
    const { pcm } = await print(source, data, { 0: semitones })
    const [a, b] = pcm.channels
    const target = 440 * 2 ** (semitones / 12)
    assert.deepEqual(a.subarray(0, note.start), samples.subarray(0, note.start))
    assert.deepEqual(a.subarray(note.end), samples.subarray(note.end))
    assert.equal(a.length, samples.length)
    assert.ok(a.every((x, i) => Number.isFinite(x) && x === -b[i]))
    assert.ok(Math.abs(frequency(a, RATE, 0.75, 2.25) - target) < 0.002)
    const central = a.subarray(RATE, 2 * RATE)
    const db =
      10 * Math.log10(central.reduce((total, v) => total + v * v, 0) / (0.5 * 0.24 ** 2 * central.length))
    assert.ok(Math.abs(db) < 0.01, 'Level error ' + db)
  }
  assert.equal(samples[200], Math.fround(0.42))
  const nonref = region([sine(130), sine(444)])
  nonref.clip.channel = 1
  const selected = await contour(nonref)
  const { pcm } = await print(nonref, selected, { 0: 0 })
  assert.deepEqual(pcm.channels[0], nonref.pcm.channels[0])
  assert.ok(Math.abs(frequency(pcm.channels[1]) - 440) < 0.002)
})

test('explicit stereo pair selects only mapped planes and preserves unrelated channels during tuning', async () => {
  const x = sine(444, 44100)
  const source = region([sine(220, 44100), x.map((v) => -0.25 * v), sine(880, 44100), x], 44100)
  source.clip.channel = 1
  source.clip.channelRight = 3
  const data = await contour(source)
  assert.equal(data.channel, 3)
  assert.equal(data.notes[0].midi, 69)
  assert.equal((await contour(source, {}, { channel: 1 })).channel, 1)
  await assert.rejects(contour(source, {}, { channel: 0 }), /channel/)
  const { pcm } = await print(source, data, { 0: 0 })
  assert.deepEqual(pcm.channels[0], source.pcm.channels[0])
  assert.deepEqual(pcm.channels[2], source.pcm.channels[2])
  assert.ok(Math.abs(frequency(pcm.channels[3], 44100) - 440) < 0.002)
  assert.ok(pcm.channels[1].every((v, i) => v === -0.25 * pcm.channels[3][i]))
})

test('formant option resists movement of a synthesized spectral envelope under a four-semitone shift', async () => {
  const input = new Float32Array(RATE * 2)
  for (let k = 1; k <= 25; k++) {
    const gain = 0.035 * (Math.exp(-0.5 * ((k * 110 - 935) / 210) ** 2) + 0.4 / k ** 0.8)
    for (let i = 0; i < input.length; i++)
      input[i] += gain * Math.sin((2 * Math.PI * 110 * k * i) / RATE + 0.7 * (k % 5))
  }
  function centroid(data: Float32Array, hz: number) {
    let total = 0,
      weighted = 0
    for (let k = 1; k <= 25; k++) {
      const w = (2 * Math.PI * k * hz) / RATE
      let s = 0,
        c = 0
      for (let i = RATE / 2; i < (3 * RATE) / 2; i++) {
        s += data[i] * Math.sin(i * w)
        c += data[i] * Math.cos(i * w)
      }
      const energy = s * s + c * c
      weighted += energy * k * hz
      total += energy
    }
    return weighted / total
  }
  const source = region([input, input.map((x) => -x)])
  const data = await contour(source)
  const before = centroid(input, 110)
  const target = 110 * 2 ** (4 / 12)
  const raw = await print(source, data, { 0: 4 }, { ...defaults, formants: false })
  const stable = await print(source, data, { 0: 4 })
  const shifted = centroid(raw.pcm.channels[0], target)
  const kept = centroid(stable.pcm.channels[0], target)
  assert.ok(Math.abs(shifted - before) > 200)
  assert.ok(Math.abs(kept - before) < 40)
  assert.ok(stable.pcm.channels[0].every((x, i) => x === -stable.pcm.channels[1][i]))
})

test('voiced segmentation follows vibrato without repeated note boundaries and optional flattening follows its contour', async () => {
  let phase = 0
  const input = Float32Array.from({ length: RATE * 3 }, (_, i) => {
    const hz = 444 * 2 ** ((35 * Math.sin((2 * Math.PI * 5 * i) / RATE)) / 1200)
    phase += (2 * Math.PI * hz) / RATE
    return 0.24 * Math.sin(phase) + 0.05 * Math.sin(phase * 2 + 0.2)
  })
  const source = region([input])
  const data = await contour(source)
  assert.equal(data.notes.length, 1)
  const deviations: number[] = []
  for (const flatten of [0, 50, 100]) {
    const { pcm } = await print(source, data, { 0: 0 }, { ...defaults, flatten })
    const after = await contour({ ...source, pcm })
    const center = after.points.filter((p) => p.frame > 4800 && p.frame < input.length - 4800)
    const rms = Math.sqrt(
      center.reduce((a, v) => a + ((v.midi - 69) * 100 + v.cents) ** 2, 0) / center.length,
    )
    deviations.push(rms)
  }
  assert.ok(deviations[0] > 17)
  assert.ok(deviations[1] > 8 && deviations[1] < 14)
  assert.ok(deviations[2] < 1)
})

test('native streaming, reverse, selection, speed and warp retain the original source, padding and clip coordinates', async () => {
  const samples = sine(222, RATE, 8)
  const source = region([samples])
  const { asset, clip, pcm } = source
  clip.start = 4924
  clip.reverse = true
  clip.warp = [
    { frame: 0, source: 48000 },
    { frame: 96000, source: 240000 },
    { frame: 192000, source: 336000 },
  ]
  clip.offset = 48000
  clip.length = 192000
  const layout = {
    rate: RATE,
    channels: 1,
    frames: asset.frames,
    offset: 0,
    bits: 32,
    codec: 'f32',
    float: true,
    little: true,
    unsigned: false,
    stride: 4,
    metadata: {},
  }
  pcm.stream = {
    id: asset.id,
    frames: asset.frames,
    blob: new Blob([new Float32Array(samples).buffer]),
    channels: 1,
    blockSize: 32768,
    layout,
    previewStride: 2048,
  }
  // A deliberately silent preview. Only native Blob windows contain the signal.
  pcm.channels = [new Float32Array(512)]
  const range = { start: 115200, end: 177600 }
  const data = await contour(source, {}, range)
  assert.equal(data.notes.length, 1)
  assert.equal(data.notes[0].midi, 69)
  const result = await print(source, data, { 0: 0 })
  assert.equal(result.from, 48000 + 2 * (192000 - range.end) - 512)
  const cut = sliceClip(
    clip,
    { start: clip.start + range.start, end: clip.start + range.end },
    new TempoMap([{ tick: 0, bpm: 120 }]),
    { [asset.id]: asset },
  )
  assert.equal(cut.kind, 'audio')
  const next = rebase(cut, 'c'.repeat(64), result.from)
  assert.equal(next.offset, 512)
  assert.equal(next.warp![0].source, 512)
  assert.equal(next.length, range.end - range.start)
  assert.equal(next.reverse, true)
  const film = await analysisSignal({ clip: next, pcm: result.pcm }, 0, next.length, {})
  assert.ok(Math.abs(frequency(film, RATE, 0.17, 1.13) - 440) < 0.005)
  assert.deepEqual(result.pcm.channels[0].subarray(0, 512), samples.subarray(result.from, result.from + 512))
  assert.equal(source.clip.offset, 48000)
  assert.equal(source.pcm.stream!.blob.size, asset.frames * 4)
})

test('confidence, signed bends and tempo-ramped MIDI preserve original region positions, gaps, and note boundaries', async () => {
  const x = sine(444, RATE, 3)
  x.fill(0, RATE, 2 * RATE)
  const source = region([x])
  source.clip.start = 91237
  const data = await contour(source)
  assert.equal(data.notes.length, 2)
  const threshold = {
    ...data,
    notes: data.notes.map((note, i) => ({ ...note, confidence: i ? 0.81 : 0.99 })),
  }
  assert.deepEqual(autoTune(threshold, 0, 'Chromatic', 0.9), { 0: 0 })
  assert.deepEqual(
    autoTune({ ...threshold, notes: [{ ...threshold.notes[0], midi: 61, cents: -20 }] }, 0, 'Major', 0.9),
    { 0: -1 },
  )
  assert.deepEqual(
    autoTune({ ...threshold, notes: [{ ...threshold.notes[0], midi: 61, cents: 20 }] }, 0, 'Major', 0.9),
    { 0: 1 },
  )
  const song = songTemplate()
  song.tempo = [
    { tick: 0, bpm: 89, ramp: true },
    { tick: 11000, bpm: 176 },
  ]
  const map = new TempoMap(song.tempo)
  const track = pitchToMidi(song, source.clip, data.notes, data.points)
  assert.equal(track.muted, true)
  const clip = track.clips[0]
  assert.equal(clip.kind, 'midi')
  assert.equal(clip.start, 91237)
  assert.equal(clip.notes.length, 2)
  for (const [i, note] of clip.notes.entries()) {
    assert.equal(map.tickToFrame(clip.startTick + note.tick), 91237 + data.notes[i].start)
    assert.equal(map.tickToFrame(clip.startTick + note.tick + note.duration), 91237 + data.notes[i].end)
  }
  assert.ok(
    clip.controllers.every(
      (event, i) => event.cc === -1 && (!i || event.tick >= clip.controllers[i - 1].tick),
    ),
  )
  assert.ok(clip.controllers.some((event) => Math.abs(event.value - 642) < 4))
  assert.equal(clip.controllers.at(-1)!.value, 0)
})

test('silence, noise, cancelled requests and malformed tuning envelopes fail without modifying PCM', async () => {
  let seed = 334
  const x = Float32Array.from({ length: RATE }, () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
    return (seed / 2147483648 - 1) * 0.12
  })
  for (const samples of [x, new Float32Array(RATE)])
    assert.deepEqual((await contour(region([samples]))).notes, [])
  const source = region([sine(444)])
  const data = await contour(source)
  const request = {
    source,
    selection: { start: 0, end: source.clip.length },
    settings: defaults,
    corrections: corrections(data, { 0: 0 }, defaults),
  }
  await assert.rejects(correctPitch(kernel, request, { signal: AbortSignal.abort() }), { name: 'AbortError' })
  request.corrections[0].points[0].semitones = Infinity
  await assert.rejects(correctPitch(kernel, request), /finite/)
  await assert.rejects(correctPitch(kernel, { ...request, selection: { start: -1, end: 10 } }), /interval/)
  assert.deepEqual(source.pcm.channels[0], sine(444))
})
