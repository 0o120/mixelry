import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { contour, type Contour } from '../src/analysis/music'
import { analysisSignal } from '../src/analysis/musical/audio'
import {
  adjustNote,
  beginPlan,
  changesFor,
  clearNotes,
  editedContour,
  editLimit,
  mergeNote,
  moveNote,
  noteKey,
  planTune,
  reopen,
  resetNote,
  resumePlan,
  splitNote,
  storeEdit,
  timingLimits,
  timingHits,
} from '../src/analysis/musical/note-edit'
import { checkNotes, validateVocalEdit, type VocalPlan } from '../src/analysis/musical/vocal-state'
import { correctPitch, rebase } from '../src/analysis/musical/tuning'
import { retime, timingSpans } from '../src/analysis/musical/retime'
import { audioClip, head, sliceClip, songTemplate } from '../src/domain'
import { TempoMap } from '../src/engine/time'
import { pack, unpack } from '../src/storage/archive'
import { validateProject } from '../src/storage/validate'
import { encodeRecording } from '../src/media/decode'
import { complete, clipsOnly, planTransfer } from '../src/transfer/plan'
import { renderFile } from '../src/media/render'
import { inspectPcm, decodePcm } from '../src/media/pcm'
import { streamSource } from '../src/media/stream'
import { RATE, type PCM } from '../src/model'
import { bursts, frequency } from './vocal-editor-signal'

const kernel = readFileSync('node_modules/signalsmith-stretch/SignalsmithStretch.mjs', 'utf8')
const cents = (a: number, b: number) => 1200 * Math.log2(a / b)
function print(source: Awaited<ReturnType<typeof bursts>>, data: Contour, plan: VocalPlan) {
  const { pitch, timing } = changesFor(data, plan)
  return correctPitch(kernel, {
    source,
    selection: { start: data.start, end: data.stop },
    settings: plan.settings,
    corrections: pitch,
    timing,
    channel: data.channel,
  })
}
function center(samples: Float32Array, rate: number, low: number, high: number) {
  const a = Math.round(low * rate),
    b = Math.round(high * rate)
  let energy = 0
  for (let i = a; i < b; i++) energy += samples[i] ** 2
  return Math.sqrt(energy / (b - a))
}

test('horizontal and edge drags align on the native grid and keep pitch, adjacent regions and phase', async (t) => {
  let edgeError = 0,
    pitchError = 0
  for (const rate of [44100, 48000, 96000]) {
    const original = await bursts(rate)
    const dry = original.pcm.channels.map((v) => v.slice())
    const data = await contour(original)
    assert.equal(data.notes.length, 3)
    for (const edge of ['move', 'start', 'end'] as const) {
      const moved = moveNote(data, beginPlan(data), 1, edge, 6240)
      const plan = adjustNote(moved, 1, { target: 69 })
      const expected = plan.notes[1]
      const { pcm, from } = await print(original, data, plan)
      assert.equal(from, 0)
      assert.equal(pcm.channels[0].length, rate * 3)
      assert.ok(pcm.channels[0].every((x, i) => Number.isFinite(x) && x === -pcm.channels[1][i]))
      const after = await contour({ ...original, pcm })
      assert.equal(after.notes.length, 3)
      edgeError = Math.max(
        edgeError,
        Math.abs(after.notes[1].start - expected.outStart),
        Math.abs(after.notes[1].end - expected.outEnd),
      )
      const hz = frequency(pcm.channels[0], rate, 1.4, 1.72)
      pitchError = Math.max(pitchError, Math.abs(cents(hz, 440)))
      const guardStart = Math.round((data.notes[0].end * rate) / RATE),
        guardEnd = Math.round((data.notes[2].start * rate) / RATE)
      assert.deepEqual(pcm.channels[0].slice(0, guardStart), dry[0].slice(0, guardStart))
      assert.deepEqual(pcm.channels[0].slice(guardEnd), dry[0].slice(guardEnd))
      assert.ok(center(pcm.channels[0], rate, 1.4, 1.72) > 0.14)
    }
    assert.deepEqual(original.pcm.channels, dry)
  }
  t.diagnostic(
    'Worst edge displacement ' +
      edgeError +
      ' samples, worst combined timing/pitch error ' +
      pitchError.toFixed(5) +
      ' cents.',
  )
  assert.ok(edgeError <= 2)
  assert.ok(pitchError < 0.1)
})

test('moving a shared boundary, protecting the neighboring note, splitting, merging and reset retain ordered coverage', async () => {
  const source = await bursts()
  const data = await contour(source)
  const initial = beginPlan(data)
  const middle = Math.round((initial.notes[1].start + initial.notes[1].end) / 2)
  const split = splitNote(data, initial, 1, middle)
  assert.equal(split.notes.length, 4)
  const moved = moveNote(data, split, 1, 'end', 3641)
  assert.equal(moved.notes[1].outEnd, middle + 3641)
  assert.equal(moved.notes[1].outEnd, moved.notes[2].outStart)
  assert.equal(moved.notes[2].end, moved.notes[2].outEnd)
  const protectedPlan = resetNote(data, adjustNote(moved, 1, { target: 71 }), 1, true)
  assert.deepEqual(timingLimits(data, protectedPlan, 2, 'start'), { low: 0, high: 0 })
  assert.equal(protectedPlan.notes[1].outEnd, middle)
  assert.equal(protectedPlan.notes[1].target, undefined)
  assert.equal(protectedPlan.notes[2].outStart, middle)
  const auto = planTune(data, protectedPlan, 0, new TempoMap(source.song.tempo), undefined, 'hard')
  assert.equal(auto.notes[1].target, undefined)
  assert.equal(auto.notes[2].target, 69)
  assert.throws(() => mergeNote(data, auto, 1), /adjacent/)
  const reset = resetNote(data, auto, 1)
  assert.equal(mergeNote(data, reset, 1).notes.length, 3)
  assert.throws(() => splitNote(data, initial, 1, initial.notes[1].start + 10), /40 ms/)
  const request = moveNote(data, initial, 1, 'move', Number.MAX_SAFE_INTEGER)
  checkNotes(request.notes, data.start, data.stop)
  assert.equal(changesFor(data, clearNotes(request)).count, 0)
  const raw = await print(source, data, auto)
  const n = protectedPlan.notes[1]
  assert.deepEqual(
    raw.pcm.channels[0].subarray(n.start, n.end),
    source.pcm.channels[0].subarray(n.start, n.end),
  )
})

test('explicit scale confidence, local chord targets, tempo ramps and edited MIDI use moved onsets', async () => {
  const f = await bursts()
  const data = await contour(f)
  const base = beginPlan(data)
  const map = new TempoMap([
    { tick: 0, bpm: 111, ramp: true },
    { tick: 7680, bpm: 159 },
  ])
  const change = map.frameToTick(base.notes[1].start + 2200)
  const chords = [{ id: 'test', tick: change, root: 0, quality: 'major' as const, inversion: 0 }]
  const plain = planTune(data, base, 0, map, chords)
  assert.equal(plain.notes[1].target, 69)
  const aligned = planTune(data, moveNote(data, base, 1, 'move', 4826), 0, map, chords)
  assert.equal(aligned.notes[1].target, 67)
  const extracted = editedContour(data, aligned)
  assert.equal(extracted.notes[1].start, data.notes[1].start + 4826)
  assert.equal(extracted.notes[1].midi, 67)
  assert.ok(
    extracted.points.some(
      (p) => p.midi === 67 && p.frame >= aligned.notes[1].outStart && p.frame < aligned.notes[1].outEnd,
    ),
  )
  assert.equal(noteKey(data.notes).key, 'Uncertain')
  // Symbolic histogram only. No melodic material is synthesized.
  for (const [third, expected] of [
    [64, 'C major'],
    [63, 'C minor'],
  ] as const) {
    const key = noteKey([60, third, 67].map((midi, i) => ({ ...data.notes[i], midi })))
    assert.equal(key.key, expected)
    assert.ok(key.keyScore > 0.3)
  }
})

test('reversed 44.1 kHz at 1.25x with native paging, narrowed render and portable dry recovery', async () => {
  const f = await bursts(44100, 3, 355.2)
  f.clip.reverse = true
  f.clip.offset = 0
  f.clip.speed = 1.25
  f.clip.length = RATE * 2.4
  const selection = { start: Math.round(0.65 * RATE), end: Math.round(1.72 * RATE) }
  const pcm = await streamSource(f.file.asset.id, f.file.blob, await inspectPcm(f.file.blob))
  const data = await contour({ clip: f.clip, pcm }, {}, selection)
  assert.equal(data.notes.length, 1)
  const moved = moveNote(data, beginPlan(data), 0, 'move', 3584)
  const plan = adjustNote(moved, 0, { target: 69 })
  const result = await print({ ...f, pcm }, data, plan)
  const track = await encodeRecording(result.pcm, 'Tuned.wav')
  const map = new TempoMap(f.song.tempo)
  const center = sliceClip(f.clip, selection, map, f.project.assets)
  assert.equal(center.kind, 'audio')
  const printed = rebase(center, track.asset.id, result.from)
  printed.vocalEdit = storeEdit(printed, f.clip, result.from, data, plan)
  f.project.assets[track.asset.id] = track.asset
  f.song.tracks[0].clips = [printed]
  validateProject(f.project)
  const heard = await analysisSignal({ pcm: result.pcm, clip: printed }, 0, printed.length, {})
  assert.ok(Math.abs(frequency(heard, RATE, 0.5, 0.74) - 440) < 0.01)
  assert.deepEqual(
    result.pcm.channels[0].slice(0, 512),
    f.pcm.channels[0].slice(result.from, result.from + 512),
  )
  const blobs = new Map([
    [track.asset.id, track.blob],
    [f.file.asset.id, f.file.blob],
  ])
  const packed = await unpack(await pack(f.project, blobs, false))
  assert.equal(packed.blobs.size, 2)
  const current = head(packed.project).song.tracks[0].clips[0]
  if (current.kind !== 'audio' || !current.vocalEdit) throw Error('No vocal recipe')
  const dry = reopen(current, packed.project.assets)!
  assert.equal(dry.assetId, f.file.asset.id)
  assert.equal(dry.offset, center.offset)
  assert.equal(dry.speed, center.speed)
  assert.equal(dry.reverse, true)
  assert.equal(resumePlan(current.vocalEdit).notes[0].outStart, plan.notes[0].outStart - selection.start)
  assert.equal(reopen({ ...current, offset: current.offset + 1 }, packed.project.assets), undefined)
  assert.equal(reopen({ ...current, length: current.length - 1 }, packed.project.assets), undefined)
  assert.throws(
    () => validateVocalEdit({ ...current.vocalEdit!, nativeBase: -1 }, packed.project.assets),
    /native window/,
  )
  assert.throws(
    () =>
      validateVocalEdit(
        { ...current.vocalEdit!, notes: [{ ...current.vocalEdit!.notes[0], formant: Infinity }] },
        packed.project.assets,
      ),
    /note settings/,
  )
})

test('warped timing crossing a playback-rate transition compensates pitch on the destination', async (t) => {
  const f = await bursts(48000)
  const signal = Float32Array.from({ length: RATE * 3 }, (_, i) =>
    i >= 0.43 * RATE && i < 0.87 * RATE ? 0.3 * Math.sin((2 * Math.PI * i * 222) / RATE) : 0,
  )
  const pcm: PCM = { rate: RATE, channels: [signal, signal.map((x) => -x)] }
  const clip = audioClip(f.file.asset)
  clip.warp = [
    { frame: 0, source: 0 },
    { frame: RATE, source: RATE },
    { frame: 2 * RATE, source: 2.5 * RATE },
  ]
  clip.length = RATE * 2
  const data = await contour({ clip, pcm })
  assert.equal(data.notes.length, 1)
  const plan = moveNote(data, beginPlan(data), 0, 'move', Math.round(0.695 * RATE))
  const request = changesFor(data, plan)
  assert.ok(request.timing)
  const spans = timingSpans(
    clip,
    { start: 0, end: clip.length },
    request.timing,
    pcm.rate,
    0,
    pcm.channels[0].length,
  )
  assert.ok(spans.some((s) => Math.abs(s.semitones) > 5))
  const printed = await correctPitch(kernel, {
    source: { clip, pcm },
    settings: plan.settings,
    selection: { start: 0, end: clip.length },
    corrections: [],
    timing: request.timing,
  })
  const result = await analysisSignal({ clip, pcm: printed.pcm }, 0, clip.length, {})
  const measured = frequency(result, RATE, 1.19, 1.49)
  t.diagnostic('Warp-adjusted test frequency ' + measured.toFixed(6) + ' Hz')
  assert.ok(Math.abs(cents(measured, 222)) < 4)
  assert.ok(printed.pcm.channels[0].every((v, i) => v === -printed.pcm.channels[1][i]))
  assert.ok(center(result, RATE, 0.44, 0.79) < 0.005)
})

test('vibrato amount reduces or widens modulation while a single formant edit rebalances a synthetic resonance', async (t) => {
  const f = await bursts(RATE, 3, 444, 1, 29)
  const data = await contour(f)
  const base = beginPlan(data)
  const values: number[] = []
  for (const vibrato of [0, 100, 175]) {
    const plan = adjustNote(base, 0, { target: 69, vibrato })
    const { pcm } = await print(f, data, plan)
    const after = await contour({ ...f, pcm })
    const dev = after.points
      .filter((p) => p.frame > RATE * 0.8 && p.frame < 2 * RATE)
      .map((p) => 100 * (p.midi - 69) + p.cents)
    values.push(Math.sqrt(dev.reduce((sum, x) => sum + x * x, 0) / dev.length))
  }
  t.diagnostic('Vibrato residuals in cents ' + values.map((n) => n.toFixed(2)).join(', '))
  assert.ok(values[0] < 1 && values[1] > 15 && values[2] > values[1] * 1.6)
  const dry = new Float32Array(RATE)
  for (let k = 1; k <= 23; k++) {
    const amount = 0.021 * (0.4 / k ** 0.7 + Math.exp(-0.5 * ((k * 110 - 950) / 190) ** 2))
    for (let i = 0; i < dry.length; i++)
      dry[i] += amount * Math.sin((2 * Math.PI * 110 * k * i) / RATE + 0.3 * k)
  }
  const source = {
    ...f,
    pcm: { rate: RATE, channels: [dry, dry.map((v) => -v)] },
    clip: { ...f.clip, length: dry.length },
  }
  const notes = await contour(source)
  function centroid(samples: Float32Array) {
    let energy = 0,
      sum = 0
    for (let k = 1; k <= 23; k++) {
      let s = 0,
        c = 0
      for (let i = 12000; i < 36000; i++) {
        const phase = (2 * Math.PI * 110 * k * i) / RATE
        s += samples[i] * Math.sin(phase)
        c += samples[i] * Math.cos(phase)
      }
      const power = s * s + c * c
      sum += power * k * 110
      energy += power
    }
    return sum / energy
  }
  const original = centroid(dry)
  const shifted = await print(source, notes, adjustNote(beginPlan(notes), 0, { formant: 4 }))
  const changed = centroid(shifted.pcm.channels[0])
  t.diagnostic('Formant-only centroid ' + original.toFixed(2) + ' → ' + changed.toFixed(2) + ' Hz')
  assert.ok(changed - original > 100)
  assert.ok(shifted.pcm.channels[0].every((v, i) => v === -shifted.pcm.channels[1][i]))
})

test('silent pass, bad anchors, cancellation and unrelated media planes leave source untouched', async () => {
  const f = await bursts()
  const pcm: PCM = {
    rate: RATE,
    channels: [
      f.pcm.channels[1],
      new Float32Array(f.file.asset.frames).fill(0.22),
      f.pcm.channels[0],
      new Float32Array(f.file.asset.frames).fill(-0.43),
    ],
  }
  const clip = { ...f.clip, channel: 2, channelRight: 0 }
  const source = { ...f, clip, pcm }
  const data = await contour(source)
  const before = pcm.channels.map((c) => c.slice())
  const plan = moveNote(data, beginPlan(data), 1, 'end', 4400)
  const { pitch, timing } = changesFor(data, plan)
  const request = {
    source,
    selection: { start: data.start, end: data.stop },
    settings: plan.settings,
    corrections: pitch,
    timing,
  }
  const stop = new AbortController()
  await assert.rejects(
    () => correctPitch(kernel, request, { signal: stop.signal, progress: () => stop.abort() }),
    { name: 'AbortError' },
  )
  await assert.rejects(
    () => correctPitch(kernel, { ...request, timing: [{ source: 0, frame: 1 }] }),
    /timing/,
  )
  await assert.rejects(() => correctPitch(kernel, { ...request, timing: [] }), /Choose a note/)
  const after = await correctPitch(kernel, request)
  assert.deepEqual(before, pcm.channels)
  assert.deepEqual(after.pcm.channels[1], before[1])
  assert.deepEqual(after.pcm.channels[3], before[3])
  assert.ok(after.pcm.channels[0].every((v, i) => v === -after.pcm.channels[2][i]))
})

test('a current-only transfer preserves the original as the sole hidden reference and shares it across repeated imports', async () => {
  const f = await bursts()
  const data = await contour(f)
  const plan = adjustNote(beginPlan(data), 0, { target: 69 })
  const printed = await print(f, data, plan)
  const result = await encodeRecording(printed.pcm, 'Result.wav')
  const c = rebase(f.clip, result.asset.id, printed.from)
  c.vocalEdit = storeEdit(c, f.clip, printed.from, data, plan)
  f.project.assets[result.asset.id] = result.asset
  f.song.tracks[0].clips = [c]
  const blobs = new Map([
    [result.asset.id, result.blob],
    [f.file.asset.id, f.file.blob],
  ])
  const saved = await unpack(await pack(f.project, blobs, false))
  assert.equal(saved.project.revisions.length, 1)
  const incoming = head(saved.project).song
  const target = songTemplate('Recipient')
  target.tempo = [{ tick: 0, bpm: 96 }]
  for (const parts of [complete, clipsOnly]) {
    const plan = planTransfer(target, {}, incoming, saved.project.assets, {
      parts,
      placement: { basis: 'seconds', offset: 9123 },
      picks: new Map([[incoming.tracks[0].id, '']]),
      contributors: true,
    })
    assert.deepEqual(plan.media.map((a) => a.id).sort(), [result.asset.id, f.file.asset.id].sort())
    const clip = plan.song.tracks[0].clips[0]
    if (clip.kind !== 'audio') throw Error('Expected audio')
    const dry = reopen(clip, saved.project.assets)!
    assert.equal(dry.assetId, f.file.asset.id)
    assert.equal(dry.start, 9123)
    assert.notEqual(clip.id, c.id)
    const again = planTransfer(plan.song, saved.project.assets, incoming, saved.project.assets, {
      parts,
      placement: { basis: 'seconds', offset: 19000 },
      picks: new Map([[incoming.tracks[0].id, '']]),
      contributors: true,
    })
    assert.equal(again.media.length, 0)
    assert.equal(again.reused.length, 2)
    assert.equal(again.song.tracks[0].clips[0].start, 9123)
  }
  const bad = structuredClone(saved.project)
  delete bad.assets[f.file.asset.id]
  assert.throws(() => validateProject(bad), /vocal edit/)
})

test('sample-accurate outside a partial edit with fractional native offsets, reverse warp, clip automation and fades', async (t) => {
  let maximum = 0
  for (const reverse of [false, true]) {
    const f = await bursts(44100, 6, 444)
    const c = f.clip
    c.start = 5217
    c.offset = 244.5
    c.length = 4 * RATE
    c.speed = 1.25
    c.reverse = reverse
    c.gainDb = -2
    c.fadeIn = 59817
    c.fadeOut = 50329
    c.fadeShape = 'power'
    c.automation = [
      {
        param: 'gainDb',
        points: [
          { frame: 0, value: -6, curve: 0.2 },
          { frame: 121784, value: -2, curve: -0.31 },
          { frame: c.length, value: -8, curve: 0 },
        ],
      },
    ]
    c.warp = [
      { frame: 0, source: c.offset },
      { frame: RATE, source: c.offset + 55125 },
      { frame: 3 * RATE, source: c.offset + 143325 },
      { frame: 4 * RATE, source: c.offset + 198450 },
    ]
    const selection = { start: 37010, end: 151902 }
    const data = await contour(f, {}, selection)
    assert.ok(data.notes.length >= 2)
    const plan = planTune(data, beginPlan(data), 0, new TempoMap(f.song.tempo))
    const printed = await print(f, data, plan)
    const result = await encodeRecording(printed.pcm, 'Partial.wav')
    const map = new TempoMap(f.song.tempo)
    function cut(start: number, end: number, fresh: boolean) {
      const item = sliceClip(c, { start: start + c.start, end: end + c.start }, map, f.project.assets, fresh)
      if (item.kind !== 'audio') throw Error('Expected audio clip')
      return item
    }
    const center = rebase(cut(data.start, data.stop, false), result.asset.id, printed.from)
    center.vocalEdit = storeEdit(center, c, printed.from, data, plan)
    const assets = { ...f.project.assets, [result.asset.id]: result.asset }
    validateVocalEdit(center.vocalEdit, assets)
    const dry = reopen(center, assets)!
    assert.deepEqual(dry.warp, cut(data.start, data.stop, false).warp)
    const render = async () => {
      const mix = await renderFile(
        f.song,
        { [c.assetId]: f.pcm, [result.asset.id]: result.pcm },
        { format: 'wav', bits: 32, rate: RATE, tail: false },
      )
      return (await decodePcm(mix.blob)).pcm.channels[0]
    }
    const raw = await render()
    f.song.tracks[0].clips = [cut(0, data.start, true), center, cut(data.stop, c.length, true)]
    const wet = await render()
    assert.equal(raw.length, wet.length)
    let change = 0
    for (let i = 0; i < raw.length; i++) {
      const delta = Math.abs(raw[i] - wet[i])
      if (i >= data.start + c.start && i < data.stop + c.start) change = Math.max(change, delta)
      else maximum = Math.max(maximum, delta)
    }
    assert.ok(change > 0.01)
  }
  t.diagnostic('Largest rendered outer-region difference ' + maximum)
  assert.ok(maximum < 2e-7)
})

test('hot sources receive a common safe A/B monitor level without altering the printed samples', async () => {
  const f = await bursts()
  for (const channel of f.pcm.channels) for (let i = 0; i < channel.length; i++) channel[i] *= 6
  const data = await contour(f)
  const plan = adjustNote(beginPlan(data), 1, { target: 71 })
  const printed = await print(f, data, plan)
  const preview = await correctPitch(kernel, {
    source: f,
    corrections: changesFor(data, plan).pitch,
    selection: { start: 0, end: data.stop },
    settings: plan.settings,
    monitor: true,
  })
  assert.ok(preview.monitorDb! < -6)
  assert.deepEqual(preview.pcm.channels, printed.pcm.channels)
  const gain = 10 ** (preview.monitorDb! / 20)
  assert.ok(preview.pcm.channels[0].every((v, i) => Math.abs((v - f.pcm.channels[0][i]) * gain) < 0.85))
})

test('time, sample layout and automatic confidence guards explain unsafe edits without changing manual work', async () => {
  const f = await bursts()
  const data = await contour(f)
  const base = beginPlan(data)
  const tempo = new TempoMap(f.song.tempo)
  const estimated = planTune(data, base, 0, tempo)
  const manual = adjustNote(estimated, 0, { target: 70 })
  const next = planTune(data, { ...manual, confidence: 100 }, 0, tempo)
  assert.equal(next.notes[0].target, 70)
  assert.equal(next.notes[1].target, undefined)
  assert.ok(base.notes.every((n) => n.target === undefined))
  assert.match(editLimit(f.clip, undefined, data, false), /Relink/)
  assert.match(editLimit(f.clip, { ...f.file.asset, channels: 9 }, data, false), /eight/)
  assert.match(editLimit(f.clip, { ...f.file.asset, rate: 384000 }, data, true), /192/)
  const long = { ...f.file.asset, channels: 8, frames: 90 * RATE }
  assert.match(
    editLimit({ ...f.clip, length: 90 * RATE }, long, { ...data, stop: 90 * RATE }, true),
    /96 MiB/,
  )
  assert.match(
    editLimit(
      {
        ...f.clip,
        warp: [
          { frame: 0, source: 100 },
          { frame: RATE, source: 0 },
        ],
      },
      f.file.asset,
      data,
      true,
    ),
    /time map/,
  )
  assert.equal(editLimit(f.clip, f.file.asset, data, true), '')
})

test('continuous tones stay phase-coherent across moving split points and compensated warp slopes', async (t) => {
  const f = await bursts()
  let lowest = 1,
    peak = 0,
    maximumDifference = 0
  for (const warp of [
    undefined,
    [
      { frame: 0, source: 0 },
      { frame: RATE, source: RATE },
      { frame: RATE * 2, source: RATE * 2.5 },
      { frame: RATE * 3, source: RATE * 3 },
    ],
  ]) {
    const clip = { ...f.clip, warp }
    const anchors = [0, 31751, 65597, 100388, clip.length].map((source, i) => ({
      source,
      frame: i === 2 ? source + 6385 : source,
    }))
    const spans = timingSpans(clip, { start: 0, end: clip.length }, anchors, RATE, 0, clip.length)
    for (const hz of [110, 222, 444]) {
      const raw = Float32Array.from(
        { length: clip.length },
        (_, i) => 0.32 * Math.sin((2 * Math.PI * hz * i) / RATE + 0.654),
      )
      const samples = raw.slice(),
        right = raw.map((v) => -v)
      retime(kernel, [samples, right], RATE, spans)
      assert.ok(samples.every((x, i) => x === -right[i]))
      assert.deepEqual(samples.subarray(0, spans[0].left), raw.subarray(0, spans[0].left))
      assert.deepEqual(samples.subarray(spans.at(-1)!.right), raw.subarray(spans.at(-1)!.right))
      let low = 1,
        step = 0,
        sum = 0
      for (let i = 0; i < samples.length; i++) {
        peak = Math.max(peak, Math.abs(samples[i]))
        if (i) step = Math.max(step, Math.abs(samples[i] - samples[i - 1]))
        sum += samples[i] ** 2
        if (i >= 480) sum -= samples[i - 480] ** 2
        if (i >= 479) low = Math.min(low, Math.sqrt(sum / 480))
      }
      assert.ok(low > (warp ? 0.155 : 0.19), 'Unexpected level dip ' + low + ' at ' + hz + ' Hz')
      assert.ok(step < ((0.32 * 2 * Math.PI * hz) / RATE) * (warp ? 3.2 : 1.35), 'Discontinuous edge ' + step)
      if (!warp) lowest = Math.min(lowest, low)
      maximumDifference = Math.max(maximumDifference, step)
    }
  }
  t.diagnostic(
    'Worst flat-speed 10 ms RMS ' +
      lowest.toFixed(5) +
      ', overall peak ' +
      peak.toFixed(5) +
      ', largest transition step ' +
      maximumDifference.toFixed(5),
  )
  assert.ok(peak < 0.34)
})

test('transient guides follow clip-local timing and exact dry snap samples return on reopen', async () => {
  const f = await bursts()
  f.clip.reverse = true
  const data = await contour(f)
  const plan = moveNote(data, beginPlan(data), 1, 'end', -12973)
  const note = plan.notes[1]
  const points = [273, note.start, note.start + 1, note.end - 1, note.end, 2.54 * RATE].map(Math.round)
  f.clip.hits = points
  const result = await print(f, data, plan)
  const wet = await encodeRecording(result.pcm, 'Time.wav')
  const shifted = rebase(f.clip, wet.asset.id, result.from)
  const recipe = storeEdit(shifted, f.clip, result.from, data, plan)
  const assets = { ...f.project.assets, [wet.asset.id]: wet.asset }
  shifted.vocalEdit = recipe
  shifted.hits = timingHits(recipe, recipe.originalHits!)
  assert.equal(shifted.hits[4], note.outEnd)
  assert.equal(shifted.hits[0], 273)
  assert.equal(shifted.hits.at(-1), points.at(-1))
  assert.deepEqual(reopen(shifted, assets)?.hits, points)
  assert.deepEqual(reopen({ ...shifted, hits: [note.outEnd] }, assets)?.hits, [note.end])
  assert.throws(() => validateVocalEdit({ ...recipe, originalHits: [10, 5] }, assets), /snap points/)
})
