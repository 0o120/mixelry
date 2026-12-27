import { test } from 'node:test'
import { strict as a } from 'node:assert'
import { audioClip } from '../src/domain'
import { align, applyAlignment } from '../src/analysis/align'
import { Transform, Spectrum, normalizedCorrelations } from '../src/analysis/fft'
import { TempoMap } from '../src/engine/time'
import type { Asset } from '../src/model'
function random(seed: number) {
  return () => {
    seed = (1664525 * seed + 1013904223) >>> 0
    return seed / 2147483648 - 1
  }
}
function signal(n: number, seed = 1254) {
  const noise = random(seed)
  let a = 0,
    b = 0
  return Float32Array.from({ length: n }, (_, i) => {
    a = 0.62 * a + 0.38 * noise()
    b = 0.74 * b + 0.26 * a
    return b * (0.7 + 0.25 * Math.sin(i * 0.003))
  })
}
const clock = new TempoMap([{ tick: 0, bpm: 120 }])
function src(data: Float32Array, rate = 48000) {
  const asset: Asset = {
    id: 'a'.repeat(64),
    name: 'Probe',
    rate,
    frames: data.length,
    size: data.byteLength,
    channels: 1,
    codec: 'float',
  }
  return { asset, clip: audioClip(asset), pcm: { rate, channels: [data] } }
}
function shifted(data: Float32Array, lag: number, drift = 0, level = 1, rate = 48000) {
  return Float32Array.from({ length: Math.round((data.length * rate) / 48000) }, (_, i) => {
    const at = ((i * 48000) / rate - lag) / (1 + drift),
      j = Math.floor(at)
    return level * ((data[j] ?? 0) * (1 - (at - j)) + (data[j + 1] ?? 0) * (at - j))
  })
}
test('complex FFT roundtrip, calibrated on-bin dB and normalized signed correlation', () => {
  const n = 1024,
    plan = new Transform(n),
    data = signal(n),
    r = Float64Array.from(data),
    q = new Float64Array(n)
  plan.run(r, q)
  plan.run(r, q, true)
  a.ok(r.every((x, i) => Math.abs(x - data[i]) < 1e-11))
  const sine = Float32Array.from({ length: n }, (_, i) => 0.5 * Math.sin((2 * Math.PI * i * 42) / n))
  for (const mode of ['Hann', 'Hamming', 'Blackman', 'Rectangular'] as const) {
    const sp = new Spectrum(n, mode),
      power = new Float64Array(n / 2 + 1)
    sp.transform(sine, 0)
    sp.addPower(power)
    a.ok(Math.abs(10 * Math.log10(power[42]) + 6.0206) < 0.0001)
  }
  const match = normalizedCorrelations(
    data.slice(80, 240),
    data.map((v) => v * -3 + 0.25),
  )
  a.equal(match.indexOf(Math.min(...match)), 80)
  a.ok(Math.abs(match[80] + 1) < 1e-6)
})
for (const lag of [-7321, 0, 5240]) {
  test('lag ' + lag + ' and opposite polarity, source-safe placement', async () => {
    const original = signal(48000 * 4),
      ref = src(original),
      target = src(shifted(original, lag, 0, -0.5))
    const result = await align(ref, target, { analysisRate: 8000, maxLag: 0.4 })
    a.equal(result.match, true, result.reason)
    a.equal(result.polarity, -1)
    a.ok(Math.abs(result.offset - lag) < 0.02, String(result.offset))
    a.ok(Math.abs(result.gainDb - 6.0206) < 0.001)
    const next = applyAlignment(
      ref.clip,
      target.clip,
      result,
      clock,
      { [target.asset.id]: target.asset },
      false,
      true,
    )
    a.equal(next.start, Math.max(-lag, 0))
    a.equal(next.offset, Math.max(lag, 0))
    a.equal(target.clip.offset, 0)
  })
}
for (const [rate, drift] of [
  [44100, 0.0002],
  [48000, -0.00015],
  [96000, 0.00012],
])
  test('fit a mixed-rate clock at ' + rate + ' Hz and ' + drift + ' drift', async () => {
    const original = signal(48000 * 5)
    const ref = src(original),
      target = src(shifted(original, 5200, drift, 1, rate), rate)
    const result = await align(ref, target, { analysisRate: 8000, maxLag: 0.3 })
    a.equal(result.match, true, result.reason)
    a.ok(Math.abs(result.offset - 5200) < 0.6, String(result.offset))
    a.ok(
      Math.abs(result.slope - drift) * original.length < 1,
      'residual drift ' + String((result.slope - drift) * original.length),
    )
  })
test('reject stationary periodic, unrelated and silent signals', async () => {
  const original = signal(96000)
  const tone = Float32Array.from(original, (_, i) => Math.sin((2 * Math.PI * 400 * i) / 48000))
  for (const [left, right] of [
    [original, signal(96000, 2)],
    [tone, tone],
    [original, new Float32Array(96000)],
  ]) {
    const result = await align(src(left), src(right), { maxLag: 0.25 })
    a.equal(result.match, false, JSON.stringify(result))
  }
})
import { repairPlane, spectrum, defaults, hzAt, spectralY } from '../src/analysis/spectrum'
import { contour, detectOnsets, tempoCandidates, pitchToMidi, groove } from '../src/analysis/music'
import { songTemplate } from '../src/domain'
import type { Repair } from '../src/analysis/spectrum'

function rms(data: Float32Array) {
  return Math.sqrt(data.reduce((sum, x) => sum + x * x, 0) / data.length)
}
test('spectrogram axis roundtrip and anti-phase power spectrum stay calibrated', async () => {
  const signal = Float32Array.from(
    { length: 48000 },
    (_, i) => 0.5 * Math.sin((2 * Math.PI * i * 1500) / 48000),
  )
  const region = src(signal)
  region.pcm.channels.push(signal.map((v) => -v))
  for (const log of [true, false]) {
    const request = { ...defaults, log, from: 0, to: 48000, rows: 240, columns: 64 }
    const tile = await spectrum(region, request)
    const axis = spectralY(tile, 1500)
    a.ok(Math.abs(hzAt(tile, axis) - 1500) < 1e-5)
    const peak = Math.max(...tile.values.filter((_, i) => i % 64 === 32))
    a.ok(Math.abs(peak + 6.0206) < 0.01, String(peak))
    const mid = await spectrum(region, { ...request, channel: 'mid' })
    a.ok(mid.values.every((v) => v < -150))
  }
})
test('spectral cut, noise print and isolated click replacement retain the complementary residue', () => {
  const s = signal(96000)
  const settings: Repair = {
    mode: 'cut',
    fft: 1024,
    from: 0,
    to: s.length,
    strength: 1,
    minHz: 120,
    maxHz: 4000,
    removed: false,
    selection: { start: 0, end: s.length },
  }
  const flat = repairPlane(s, 48000, { ...settings, strength: 0 })
  a.ok(flat.every((x, i) => Math.abs(x - s[i]) < 1e-6))
  const cut = repairPlane(s, 48000, settings)
  const removed = repairPlane(s, 48000, { ...settings, removed: true })
  a.ok(cut.every((x, i) => Math.abs(x + removed[i] - s[i]) < 1e-6))
  a.ok(rms(cut) < rms(s) * 0.7)
  const noise = repairPlane(s, 48000, {
    ...settings,
    mode: 'denoise',
    minHz: 0,
    maxHz: 24000,
    selection: { start: 0, end: 24000 },
  })
  a.ok(rms(noise) < rms(s) * 0.6)
  const impulse = new Float32Array(s.length)
  impulse[48000] = 0.96
  const fixed = repairPlane(impulse, 48000, { ...settings, mode: 'click' })
  a.equal(rms(fixed), 0)
})
test('known pulse train yields sample onsets, 120 BPM with half/double alternatives and swing groove', () => {
  const data = new Float32Array(48000 * 10)
  for (let i = 0; i < 20; i++) data[320 + i * 24000] = i % 4 === 0 ? 0.9 : 0.5
  const events = detectOnsets(data, 48000),
    candidates = tempoCandidates(events)
  a.equal(events.length, 20)
  a.equal(events[0].frame, 320)
  a.equal(events[10].frame, 240320)
  a.equal(candidates[0].bpm, 120)
  a.ok(candidates.some((c) => c.bpm === 60) && candidates.some((c) => c.bpm === 240))
  const offsets = groove(
    Array.from({ length: 16 }, (_, i) => ({ frame: i * 6000 + (i % 2 ? 700 : 0), strength: 1 })),
    0,
    120,
  )
  a.ok(Math.abs(offsets[1] - 28) < 1e-6)
  a.deepEqual(tempoCandidates([]), [])
})
test('monophonic contour creates a muted reversible note track and preserves offset', async () => {
  const region = src(
    Float32Array.from({ length: 48000 }, (_, i) => 0.2 * Math.sin((2 * Math.PI * i * 444) / 48000)),
  )
  region.clip.start = 399
  const { notes } = await contour(region)
  a.equal(notes.length, 1)
  a.equal(notes[0].midi, 69)
  a.ok(Math.abs(notes[0].cents - 15.67) < 1)
  const s = songTemplate(),
    t = pitchToMidi(s, region.clip, notes)
  a.equal(t.muted, true)
  a.equal(t.clips[0].start, 399)
  a.equal(t.clips[0].kind, 'midi')
  a.equal(t.clips[0].notes[0].pitch, 69)
})
