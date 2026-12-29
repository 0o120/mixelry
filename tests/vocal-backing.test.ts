import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { RATE } from '../src/model'
import { alignAudio, alignment, matchSyllables } from '../src/vocal/backing/align'
import { analyzePhrase, localInput, observe, readPhrase } from '../src/vocal/backing/analysis'
import { renderVoice } from '../src/vocal/backing/resynthesis'
import { singer, follower } from '../src/vocal/backing/state'
import { targets, chordTimes } from '../src/vocal/backing/voicing'
import { audio, hz, leadMs, takeMs, source, synthetic } from './vocal-backing-probes'

const kernel = readFileSync(new URL(import.meta.resolve('signalsmith-stretch')), 'utf8')
const sine = (hz: number, rate = RATE) =>
  Float32Array.from({ length: rate }, (_, i) => Math.sin((2 * Math.PI * i * hz) / rate) * 0.261)
async function analyze(pcm: ReturnType<typeof audio>) {
  return { pcm, data: await observe(pcm) }
}

test('Interval and manual voicing measure their intended shifts, preserve anti-phase and leave a noisy attack intact', async (t) => {
  let worst = 0
  for (const rate of [44100, 48000, 96000]) {
    const f = 213.36
    const signal = sine(f, rate)
    const count = Math.round(rate * 0.09)
    for (let i = 0; i < count; i++) signal[i] = 0.099 * Math.sin(42.1 * i * i)
    const pcm = audio(signal, true, rate)
    const lead = source(pcm)
    const input = await analyzePhrase(localInput(lead, pcm))
    assert.equal(input.data.pitch.notes.length, 1)
    for (const offset of [4, -5, 7]) {
      const voice = singer('harmony')
      voice.mode = 'interval'
      voice.interval = offset
      voice.breathDb = 0
      if (offset === 7) {
        const note = input.data.pitch.notes[0]
        voice.interval = -4
        voice.overrides = [{ start: note.start, target: note.midi + offset }]
      }
      const out = await renderVoice(kernel, { lead, voice, cues: [] }, input)
      const [left, right] = out.pcm.channels
      assert.equal(left.length, RATE)
      assert.ok(left.every((v, i) => v === -right[i]))
      assert.deepEqual(left.slice(0, 3000), input.pcm.channels[0].slice(0, 3000))
      const error = Math.abs(1200 * Math.log2(hz(left) / (f * 2 ** (offset / 12))))
      assert.ok(error < 0.7, [rate, offset, error].join(' '))
      worst = Math.max(worst, error)
    }
  }
  t.diagnostic('Maximum pitch error from independent zero crossings ' + worst.toFixed(4) + ' cents')
})
test('Diatonic targets, a chord change during a hold and manual override all drive the generated PCM', async () => {
  const input = await analyze(audio(sine(261.625565)))
  const lead = source(input.pcm)
  const voice = singer('harmony')
  voice.scale = 'Minor'
  const notes = targets(input.data.pitch, voice, [])
  assert.equal(notes.length, 1)
  assert.equal(notes[0].target, 63)
  const minor = await renderVoice(kernel, { lead, cues: [], voice }, input)
  assert.ok(Math.abs(hz(minor.pcm.channels[0]) - 311.12698) < 0.05)
  const cues = chordTimes(
    {
      tempo: [{ tick: 0, bpm: 120 }],
      chords: [
        { id: 'a', tick: 0, root: 0, quality: 'major', inversion: 0 },
        { id: 'b', tick: 960, root: 5, quality: 'major', inversion: 0 },
      ],
    },
    0,
    RATE,
  )
  voice.mode = 'chords'
  const proposal = targets(input.data.pitch, voice, cues)
  assert.deepEqual(
    proposal.map((t) => t.target),
    [64, 65],
  )
  const result = await renderVoice(kernel, { lead, cues, voice }, input)
  assert.ok(Math.abs(hz(result.pcm.channels[0], 5000, 20000) - 329.62756) < 0.05)
  assert.ok(Math.abs(hz(result.pcm.channels[0], 32000, 42000) - 349.22823) < 0.05)
  await assert.rejects(renderVoice(kernel, { lead, voice, cues: [] }, input), /Add chords/)
  voice.overrides = [{ start: input.data.pitch.notes[0].start, target: null }]
  await assert.rejects(renderVoice(kernel, { lead, voice, cues }, input), /reliable/)
})
test('Natural doubles preserve the unprocessed lead and reproduce the same sample stream for one seed', async () => {
  const pcm = audio(synthetic(leadMs).samples, true)
  const original = pcm.channels[0].slice()
  const input = await analyze(pcm)
  const lead = source(pcm, 21000)
  const voice = singer('double')
  const first = await renderVoice(kernel, { lead, voice, cues: [] }, input)
  const second = await renderVoice(kernel, { lead, voice, cues: [] }, input)
  assert.equal(first.start, lead.start + voice.delayMs * 48)
  assert.deepEqual(first.pcm.channels, second.pcm.channels)
  assert.ok(first.points.some((p) => p.frame !== p.source))
  assert.ok(first.pcm.channels[0].every((v, i) => v === -first.pcm.channels[1][i]))
  voice.seed++
  const alternate = await renderVoice(kernel, { lead, voice, cues: [] }, input)
  assert.notDeepEqual(alternate.points, first.points)
  assert.ok(first.pcm.channels[0].some((x, i) => Math.abs(alternate.pcm.channels[0][i] - x) > 0.04))
  Object.assign(voice, { level: 0, breathDb: 0, detune: 0, jitterMs: 0, drift: 0 })
  const identity = await renderVoice(kernel, { lead, voice, cues: [] }, input)
  assert.deepEqual(identity.pcm.channels[0], original)
  assert.deepEqual(pcm.channels[0], original)
})
test('Alignment couples independently synthesized syllables at different pitches, with measured attack error and pitch retention', async (t) => {
  const ref = synthetic(leadMs),
    performance = synthetic(takeMs, 1)
  const a = await analyze(audio(ref.samples)),
    b = await analyze(audio(performance.samples))
  const lead = source(a.pcm, 2700),
    take = source(b.pcm, 8000)
  const report = matchSyllables(a.data.syllables, b.data.syllables)
  assert.equal(report.accepted, true, JSON.stringify(report))
  assert.equal(report.matches.length, 8)
  const voice = { ...follower(), anchors: report.matches.map(({ take, lead }) => ({ take, lead })) }
  const output = await renderVoice(kernel, { lead, take, voice, cues: [] }, a, b)
  const plane = output.pcm.channels[0]
  let maxMs = 0,
    maxCents = 0
  for (const [i, event] of leadMs.entries()) {
    const point = event * 48 + lead.start - output.start
    let onset = point - 2500
    for (; onset < point + 2500; onset++) if (Math.abs(plane[onset]) > 0.05) break
    maxMs = Math.max(maxMs, Math.abs(point - onset) / 48)
    const measured = hz(plane, point + 3000, point + 6700)
    maxCents = Math.max(maxCents, Math.abs(1200 * Math.log2(measured / performance.points[i])))
  }
  t.diagnostic(
    'Match ' +
      report.score.toFixed(3) +
      ' · max attack error ' +
      maxMs.toFixed(2) +
      ' ms · max pitch error ' +
      maxCents.toFixed(2) +
      ' cents',
  )
  assert.ok(maxMs <= 15, maxMs.toString())
  assert.ok(maxCents < 50, maxCents.toString())
  const dry = alignment(lead, take, { ...voice, strength: 0 })
  assert.equal(dry.start, take.start)
  assert.deepEqual(alignAudio(kernel, b.pcm, dry).channels, b.pcm.channels)
  const broken = structuredClone(voice)
  broken.anchors[1].take = broken.anchors[0].take
  assert.throws(() => alignment(lead, take, broken), /order/)
})
test('Ambiguous repetitive and unrelated syllables fail closed. Users can still hand-align with checked anchor pairs', async () => {
  const repeat = Array.from({ length: 8 }, (_, i) => 230 + i * 435)
  const a = await observe(audio(synthetic(repeat, 0, true).samples))
  const b = await observe(audio(synthetic(repeat, 1, true).samples))
  const ref = await observe(audio(synthetic(leadMs).samples))
  const other = await observe(audio(synthetic([92, 779, 1070, 1831, 2337, 2529, 2943, 3612], 1).samples))
  assert.equal(matchSyllables(a.syllables, b.syllables).accepted, false)
  assert.equal(matchSyllables(ref.syllables, other.syllables).accepted, false)
  assert.equal(matchSyllables(ref.syllables.slice(0, 3), ref.syllables).accepted, false)
  const p = source(audio(sine(212)))
  const manual = alignment(p, p, {
    ...follower(),
    anchors: [
      { lead: 7000, take: 4200 },
      { lead: 40000, take: 40000 },
    ],
  })
  assert.equal(manual.start, 2800)
  assert.equal(manual.length, 45200)
})
test('Mapped reversed clips use playback samples and cancellation leaves source PCM intact', async () => {
  const root = audio(sine(214))
  const lead = { ...source(root), channel: 2, channelRight: 1, reverse: true }
  const planes = [new Float32Array(RATE), root.channels[0], root.channels[0].map((x) => -x)]
  const input = localInput(lead, { rate: RATE, channels: planes })
  const read = await readPhrase(input)
  for (const i of [0, 1]) assert.ok(read.channels[i].every((v, n) => v === planes[2 - i][RATE - 1 - n]))
  const abort = new AbortController()
  abort.abort()
  await assert.rejects(analyzePhrase(input, { signal: abort.signal }), /abort/i)
  assert.equal(planes[2].byteLength, 4 * RATE)
})

test('Formant preservation holds a generated resonant envelope while the fundamental moves upward', async (t) => {
  const f0 = 127.2
  const vowel = new Float32Array(RATE)
  for (let k = 1; k <= 22; k++) {
    const amp = 0.028 * (Math.exp(-0.5 * ((k * f0 - 1085) / 231) ** 2) + 0.48 / k ** 0.8)
    for (let i = 0; i < vowel.length; i++)
      vowel[i] += amp * Math.sin((2 * Math.PI * k * i * f0) / RATE + 0.26 * (k % 4))
  }
  function centroid(values: Float32Array, hz: number) {
    let mass = 0,
      total = 0
    for (let k = 1; k <= 22; k++) {
      let x = 0,
        y = 0
      const w = (2 * Math.PI * k * hz) / RATE
      for (let j = 7200; j < 40200; j++) {
        x += values[j] * Math.cos(j * w)
        y += values[j] * Math.sin(j * w)
      }
      const power = x * x + y * y
      mass += power * hz * k
      total += power
    }
    return mass / total
  }
  const pcm = audio(vowel)
  const input = await analyze(pcm)
  const voice = singer('harmony')
  voice.mode = 'interval'
  voice.interval = 4
  const recipe = { lead: source(pcm), voice, cues: [] }
  const kept = await renderVoice(kernel, recipe, input)
  voice.preserve = false
  const raw = await renderVoice(kernel, recipe, input)
  const target = f0 * 2 ** (4 / 12)
  const measured = [
    centroid(vowel, f0),
    centroid(raw.pcm.channels[0], target),
    centroid(kept.pcm.channels[0], target),
  ]
  t.diagnostic(
    'Envelope center in Hz, input / shifted / preserved ' + measured.map((f) => f.toFixed(2)).join(' / '),
  )
  assert.ok(Math.abs(measured[1] - measured[0]) > 200)
  assert.ok(Math.abs(measured[2] - measured[0]) < 55)
})
test('Voice analysis reads streamed native PCM rather than the silent preview and rejects unvoiced noise', async () => {
  const dry = audio(sine(214.71, 44100), false, 44100)
  const lead = source(dry)
  const stream = {
    rate: dry.rate,
    channels: [new Float32Array(64)],
    stream: {
      id: lead.assetId,
      channels: 1,
      frames: 44100,
      blockSize: 32768,
      previewStride: 2048,
      blob: new Blob([new Float32Array(dry.channels[0]).buffer]),
      layout: {
        codec: 'f32',
        rate: 44100,
        frames: 44100,
        channels: 1,
        offset: 0,
        bits: 32,
        stride: 4,
        float: true,
        little: true,
        unsigned: false,
        metadata: {},
      },
    },
  }
  const actual = await analyzePhrase(localInput(lead, stream))
  assert.ok(Math.abs(hz(actual.pcm.channels[0]) - 214.71) < 0.1)
  const resident = await readPhrase(localInput(lead, dry))
  assert.deepEqual(actual.pcm, resident)
  let seed = 432
  const noise = audio(
    Float32Array.from({ length: RATE }, () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      return (seed / 2147483648 - 1) * 0.23
    }),
  )
  const result = await analyze(noise)
  assert.equal(result.data.pitch.notes.length, 0)
  await assert.rejects(
    renderVoice(kernel, { lead: source(noise), voice: singer('double'), cues: [] }, result),
    /reliable/,
  )
})

test('Seeded alignment stress checks ordered and shuffled feature sequences independently of the detection run', async (t) => {
  const a = (await observe(audio(synthetic(leadMs).samples))).syllables
  const b = (await observe(audio(synthetic(takeMs, 1).samples))).syllables
  let seed = 18894
  function random() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 4294967296
  }
  const accepted = [0, 0]
  for (const mode of [0, 1]) {
    for (let i = 0; i < 200; i++) {
      const indices = b.map((_, j) => j)
      if (mode)
        do {
          for (let j = indices.length - 1; j >= 1; j--) {
            const k = Math.floor(random() * (j + 1))
            const before = indices[k]
            indices[k] = indices[j]
            indices[j] = before
          }
        } while (indices.filter((v, j) => v === j).length > 1)
      let at = 0
      const points = indices.map((index) => {
        const p = b[index]
        const start = mode ? at : p.at + Math.round((random() - 0.5) * 2300)
        at += p.end - p.at + Math.round(random() * 11000 + 1200)
        return { ...p, at: start, body: p.body - p.at + start, end: p.end - p.at + start }
      })
      if (matchSyllables(a, points).accepted) accepted[mode]++
    }
  }
  t.diagnostic('Accepted of 200 jittered / 200 shuffled attack sequences ' + accepted.join(' / '))
  assert.ok(accepted[0] >= 190)
  assert.equal(accepted[1], 0)
})
