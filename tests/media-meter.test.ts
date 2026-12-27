import { strict as assert } from 'node:assert'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { ProgramMeter } from '../src/media/meter'
import { rate, tone, truePeakVectors } from '../scripts/media-meter-signals'

test('Meter: true-peak tolerance for generated EBU 3341 cases 15–23', () => {
  const cases = truePeakVectors()
  assert.equal(cases.length, 9)
  for (const result of cases) {
    const difference = result.measured - result.expected
    assert.ok(difference <= 0.2 && difference >= -0.4, JSON.stringify(result))
  }
  const overload = cases.find((c) => c.number === 19)!
  assert.ok(overload.peak < 0 && overload.measured > 2.6)
})

test('Meter: snapshots preserve state across arbitrary calls, detect unsynchronized maxima and reset all channels', () => {
  const meter = new ProgramMeter(rate, 2)
  assert.equal(meter.snapshot().rmsDb, -Infinity)
  tone(meter, 0.06, -Infinity)
  tone(meter, 0.4, -23)
  tone(meter, 0.14, -Infinity)
  const first = meter.snapshot()
  assert.ok(Math.abs(first.maxMomentaryLufs + 23) < 0.1)
  assert.equal(first.shortTermLufs, -Infinity)
  assert.deepEqual(meter.snapshot(), first)
  meter.finish()
  assert.deepEqual(meter.snapshot(), first)
  meter.reset()
  assert.deepEqual(meter.snapshot(), new ProgramMeter(rate, 2).snapshot())
  tone(meter, 3, -23)
  const final = meter.snapshot()
  assert.equal(final.frames, 3 * rate)
  for (const level of [final.lufs, final.momentaryLufs, final.shortTermLufs])
    assert.ok(Math.abs(level + 23) < 0.1, String(level))
  assert.throws(() => meter.add(new Float32Array([NaN]), new Float32Array(1), 1), /Non-finite/)
})

const available = spawnSync('ffmpeg', ['-version']).status === 0
test(
  'Meter: independently compare swept tones against FFmpeg ebur128 in every delivery rate',
  { skip: !available },
  () => {
    for (const sampleRate of [44100, 48000, 88200, 96000]) {
      const meter = new ProgramMeter(sampleRate, 2)
      const frames = 6 * sampleRate
      const samples = new Float32Array(frames * 2)
      const left = new Float32Array(8192),
        right = new Float32Array(8192)
      for (let start = 0; start < frames; start += left.length) {
        const count = Math.min(frames - start, left.length)
        for (let i = 0; i < count; i++) {
          const t = (start + i) / sampleRate
          const taper = Math.min(1, t * 20, (6 - t) * 20)
          const gain = 0.25 * Math.max(0, taper) * (0.56 - 0.45 * Math.cos((Math.PI * t) / 2.5))
          samples[2 * (start + i)] = left[i] = gain * Math.sin(2 * Math.PI * t * (50 + 308 * t))
          samples[2 * (start + i) + 1] = right[i] = gain * 0.85 * Math.sin(2 * Math.PI * t * (301 + 260 * t))
        }
        meter.add(left, right, count)
      }
      const reference = spawnSync(
        'ffmpeg',
        [
          '-nostats',
          '-f',
          'f32le',
          '-ac',
          '2',
          '-ar',
          String(sampleRate),
          '-i',
          'pipe:0',
          '-af',
          'ebur128=peak=true:framelog=verbose',
          '-f',
          'null',
          '-',
        ],
        { input: Buffer.from(samples.buffer) },
      )
      assert.equal(reference.status, 0, reference.stderr.toString())
      const summary = reference.stderr.toString().split('Summary:').pop()!
      const integrated = Number(summary.match(/I:\s*(-?[\d.]+)\s+LUFS/)?.[1])
      const peak = Number(summary.match(/Peak:\s*(-?[\d.]+)\s+dBFS/)?.[1])
      const result = meter.finish()
      assert.ok(Math.abs(integrated - result.lufs) < 0.1, JSON.stringify({ sampleRate, integrated, result }))
      assert.ok(Math.abs(peak - result.truePeakDb) < 0.2, JSON.stringify({ sampleRate, peak, result }))
    }
  },
)

test('starting or resetting live observation at every phase avoids synthetic onset peaks and retains the first raw sample', () => {
  const meter = new ProgramMeter(48000, 2)
  for (const amplitude of [1.125, 0.125]) {
    const values: number[] = []
    for (let offset = 0; offset < 48; offset++) {
      meter.reset()
      meter.liveBoundary()
      const data = Float32Array.from(
        { length: 4100 },
        (_, i) => amplitude * Math.sin((Math.PI * (i + offset)) / 24),
      )
      meter.add(data, data, data.length)
      values.push(meter.snapshot().truePeakDb)
    }
    assert.ok(Math.max(...values) - Math.min(...values) < 1e-9)
    assert.equal(values[0].toFixed(1), amplitude > 1 ? '1.0' : '-18.1')
  }
  meter.reset()
  meter.liveBoundary()
  const first = new Float32Array([1.25, 0, 0, 0.25])
  meter.add(first, first, first.length)
  assert.equal(meter.snapshot().truePeakDb, 20 * Math.log10(1.25))
  assert.equal(meter.snapshot().clipped, 2)
})
