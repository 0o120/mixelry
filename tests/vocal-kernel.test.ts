import assert from 'node:assert/strict'
import { test } from 'node:test'
import { VocalKernel, vocalLatency, vocalReady } from '../src/vocal/dsp/kernel'
import { vocalBytes } from '../src/vocal/dsp/kernel-built'
import {
  hard,
  run,
  tone,
  vowel,
  noise,
  crossingRate,
  cents,
  nearest,
  stats,
  power,
  contour,
  centroid,
  processBlock,
} from './vocal-kernel-probes'

const standard = [44100, 48000, 88200, 96000]
const varied = [1, 17, 32, 127, 63, 128, 511, 1024, 537]
const sampleRate = 48000
function near(a: number, b: number, tolerance: number) {
  assert.ok(Math.abs(a - b) <= tolerance, 'Expected ' + a + ' within ' + tolerance + ' of ' + b)
}
function exact(a: ArrayLike<number>, b: ArrayLike<number>) {
  assert.equal(a.length, b.length)
  for (let i = 0; i < a.length; i++)
    if (!Object.is(a[i], b[i])) assert.fail('Sample ' + i + ' differs by ' + (a[i] - b[i]))
}
test('fixed-size WebAssembly has no imports and the native state stays in two 64 KiB pages', () => {
  assert.equal(vocalReady, true)
  const built = new WebAssembly.Module(vocalBytes)
  assert.deepEqual(WebAssembly.Module.imports(built), [])
  const api = new WebAssembly.Instance(built).exports as unknown as {
    memory: WebAssembly.Memory
    stateSize: () => number
    init(rate: number): void
    process(...v: number[]): void
  }
  const memory = api.memory.buffer
  assert.equal(memory.byteLength, 131072)
  assert.ok(api.stateSize() < 100000)
  for (const rate of standard) {
    api.init(rate)
    for (const size of [1, 128, 1024, -1, 1025]) api.process(size, 4095, 1, 0, 0, 1, 1, 40, 1600, 1)
    assert.equal(api.memory.buffer, memory)
  }
})

test('wet, dry and unvoiced paths use one immutable latency, with an exact zero tail after an isolated impulse', () => {
  for (const rate of [32000, 41999, ...standard, 67531, 90000]) {
    const delay = Math.ceil(rate * 0.016)
    assert.equal(vocalLatency(rate), delay)
    const x = new Float64Array(5000)
    x[0] = 0.75
    x[3107] = -2.125
    x[4999] = 0.3125
    const r = x.map((v) => v * 0.125)
    const z = run(rate, x, {}, r, varied)
    assert.equal(z.k.available, true)
    assert.equal(z.latency, delay)
    exact(z.out, x)
    exact(z.right, r)
    const probe = tone(rate, 110.7, 0.18)
    probe[53] = 2.5
    probe[130] = -3.375
    for (const bypass of [{ amount: 0 }, { wet: 0 }, { mask: 0 }]) {
      const y = run(rate, probe, bypass, probe, varied)
      exact(y.out, probe)
      assert.equal(y.k.cents, 0)
    }
  }
})
test('unsupported rates are safe zero-delay passthroughs and hostile samples cannot poison the next estimate', () => {
  for (const rate of [-1, 0, 1, 31999, 96001, 48000.2, 192000, Number.NaN, Infinity]) {
    const k = new VocalKernel(rate)
    assert.equal(k.latency, 0)
    assert.equal(k.available, false)
    const x = Float64Array.of(0.25, -3.75, 0, NaN, Infinity, -Infinity, 1e240)
    const y = x.slice()
    processBlock(k, x, y, x.length)
    exact(x, [0.25, -3.75, 0, 0, 0, 0, 0])
    exact(y, x)
  }
  for (const peak of [NaN, Infinity, -Infinity, 1e12, 1e24, Number.MAX_VALUE, Number.MIN_VALUE]) {
    const input = tone(sampleRate, 203, 0.5)
    input.fill(peak, 0, 137)
    const y = run(sampleRate, input)
    assert.ok(y.out.every(Number.isFinite))
    near(y.readings.at(-30)!.hz, 203, 0.01)
    near(crossingRate(y.out.subarray(14800, 21500), sampleRate), nearest(203), 0.01)
  }
  const k = new VocalKernel(48000),
    x = tone(48000, 154, 0.4),
    y = x.slice()
  for (let i = 0; i < 24; i++) k.process(x, y, 457, -1, NaN, Infinity, -Infinity, NaN, 1e100, 1e70, 0, NaN)
  assert.ok(x.every(Number.isFinite))
  assert.ok([k.hz, k.confidence, k.cents].every(Number.isFinite))
})

test('chromatic correction tracks 40–1600 Hz across the supported rate range including noninteger periods', () => {
  let worstInput = 0,
    worstOutput = 0
  for (const rate of [32000, 41999, ...standard]) {
    for (const f of [40, 48.1, 65.25, 107.83, 143.87, 226.2, 379.5, 553.45, 836.23, 1101, 1497, 1600]) {
      const x = tone(rate, f, 0.46, 0, 0, 0.382)
      const z = run(rate, x, {}, x, varied)
      const reading = z.readings.find((v) => v.frame > rate * 0.27)!
      const actual = crossingRate(z.out.subarray(Math.round(rate * 0.14), Math.round(rate * 0.42)), rate)
      worstInput = Math.max(worstInput, Math.abs(cents(reading.hz, f)))
      worstOutput = Math.max(worstOutput, Math.abs(cents(actual, nearest(f))))
      assert.ok(
        reading.confidence >= 0.97 && reading.confidence <= 1,
        'Confidence ' + rate + ' / ' + f + ' = ' + reading.confidence,
      )
      near(cents(reading.hz, f), 0, 0.16)
      near(cents(actual, nearest(f)), 0, 0.15)
    }
  }
  console.log('Steady 72-probe worst cents', { worstInput, worstOutput })
})
test('zero, half and full correction operate in cents, with all twelve pitch classes and a sparse six-semitone interval', () => {
  const rate = 48000,
    f = 183.4,
    x = tone(rate, f, 0.55)
  for (let key = 0; key < 12; key++) {
    const midi = 69 + 12 * Math.log2(f / 440)
    const target = key + 12 * Math.round((midi - key) / 12)
    const requested = (target - midi) * 100
    for (const amount of [0.25, 0.5, 1]) {
      const z = run(rate, x, { mask: 1 << key, amount })
      const measured = crossingRate(z.out.subarray(9600, 23600), rate)
      near(cents(measured, f), requested * amount, 0.05)
      near(z.readings.at(-25)!.cents, requested * amount, 0.02)
    }
  }
})
test('retune time controls the center and a mask change takes effect on the output grid', () => {
  const rate = 48000,
    x = tone(rate, 220, 0.64)
  const shifts = [0, 25, 120, 200].map((speed) => {
    const z = run(rate, x, { speed }, x, [32], (frame, s) => {
      s.mask = frame < 9600 ? 512 : 2048
    })
    const d = z.readings.find((v) => v.frame === 9600)!
    const after = z.readings.find((v) => v.frame === 9632)!
    near(d.cents, 0, 0.35)
    assert.ok(after.cents > d.cents)
    const at = z.readings.find((v) => v.frame >= 12000)!
    assert.ok(
      z.readings.every(
        (v) => Number.isFinite(v.hz) && Number.isFinite(v.cents) && Number.isFinite(v.confidence),
      ),
    )
    return at.cents
  })
  near(shifts[0], 200, 0.02)
  assert.ok(shifts[0] > shifts[1] && shifts[1] > shifts[2] && shifts[2] > shifts[3])
  near(shifts[3], 87, 3)
})

test('vibrato is independently adjustable near a chromatic midpoint without cycling through adjacent notes', () => {
  const rate = 48000,
    f = 226,
    depth = 38
  const input = tone(rate, f, 1.5, depth)
  const results = [0, 0.5, 1].map((vibrato) => {
    const { out } = run(rate, input, { vibrato })
    const track = stats(contour(out.subarray(12000, 69600), rate, 220))
    near(track.mean, 0, 2)
    return track.std
  })
  assert.ok(results[0] < 3)
  near(results[1], 13, 2)
  near(results[2], 26, 2)
  console.log('Output vibrato standard deviation, cents', results)
})

test('low vowels, harmonic excitation with no fundamental and simultaneous opposing stereo signals track coherently', () => {
  const rate = 48000
  for (const f of [42, 53, 95, 120, 226, 335]) {
    const x = vowel(rate, f, 0.5, 1250, 0, 0.002)
    const z = run(
      rate,
      x,
      {},
      x.map((v) => -0.25 * v),
      varied,
    )
    const active = z.readings.filter((v) => v.frame > rate * 0.16 && v.frame < rate * 0.43)
    assert.ok(active.every((r) => Math.abs(cents(r.hz, f)) < 2))
    assert.ok(Math.sqrt(power(z.out) / power(x)) > 0.88)
    assert.ok(z.out.every((v, i) => Math.abs(v * 0.25 + z.right[i]) < 1e-12))
  }
  const a = tone(rate, 207.6, 0.4),
    b = tone(rate, 311.4, 0.4)
  const x = a.map((v, i) => v * 0.6 + b[i] * 0.4)
  for (const left of [new Float64Array(x.length), x.map((v) => -v)]) {
    const z = run(rate, left, {}, x)
    near(z.readings.at(-30)!.hz, 103.8, 0.02)
    assert.ok(z.right.some((v, i) => Math.abs(v - x[i]) > 0.05))
    if (!left[1]) assert.ok(z.out.every((v) => v === 0))
    else assert.ok(z.out.every((v, i) => v === -z.right[i]))
  }
})

test('preservation keeps the first resonance near 1250 Hz on substantial upward and downward corrections', () => {
  for (const [f, target] of [
    [96, 110],
    [141, 110],
    [178, 220],
  ]) {
    const input = vowel(48000, f, 0.66)
    const original = centroid(input, 48000, f)
    const results = [0, 1].map((formant) => {
      const y = run(48000, input, { mask: 512, formant })
      return centroid(y.out.subarray(9600, 28800), 48000, target)
    })
    near(results[0].center, (original.center * target) / f, 8)
    near(results[1].center, original.center, 39)
    assert.ok(results[1].energy > 0.68 * original.energy)
    console.log('Resonance centroid Hz', {
      f,
      target,
      source: original.center,
      shifted: results[0].center,
      preserved: results[1].center,
    })
  }
})

test('separate consonant, noise, excluded voice and high-band probes pass through dry at unity', () => {
  for (const rate of [32000, ...standard]) {
    const air = noise(rate)
    for (const protect of [0, 1]) exact(run(rate, air, { protect }).out, air)
    for (const f of [48, 1380, 2050, 2450, 2650, 3000, 4880, 7500, 11670]) {
      const input = tone(rate, f, 0.17)
      exact(run(rate, input, { low: 65, high: 1100 }).out, input)
    }
  }
  const source = vowel(48000, 187, 1)
  const air = noise(10560).map((v) => v * 0.18)
  source.set(air, 14000)
  const protectedOutput = run(48000, source, { protect: 1 })
  const loose = run(48000, source, { protect: 0 })
  exact(protectedOutput.out.subarray(14000, 24560), air)
  assert.ok(loose.out.subarray(14000, 24560).some((v, i) => Math.abs(v - air[i]) > 0.005))
  assert.ok(protectedOutput.out.subarray(5000, 12000).some((v, i) => Math.abs(v - source[5000 + i]) > 0.1))
})
test('when formants follow pitch, upward shifts suppress the first folded image across all filter bands', () => {
  const rate = 48000,
    output = 220,
    h = 112
  let worst = -Infinity
  for (const factor of [1.03, 1.065, 1.12, 1.185, 1.235, 1.37]) {
    const hz = output / factor,
      x = tone(rate, hz, 0.86),
      upper = tone(rate, hz * h, 0.86)
    for (let i = 0; i < x.length; i++) x[i] += upper[i] * 0.25
    const { out } = run(rate, x, { mask: 512, formant: 0 })
    let real = 0,
      imag = 0
    for (let i = 12000; i < 36000; i++) {
      const phase = (2 * Math.PI * output * h * i) / rate
      real += out[i] * Math.cos(phase)
      imag += out[i] * Math.sin(phase)
    }
    const level = 20 * Math.log10(Math.hypot(real, imag) / (0.09 * 12000))
    worst = Math.max(worst, level)
    assert.ok(level < -50, 'folded image ' + level + ' dB at ratio ' + factor)
  }
  console.log('Worst measured folded image relative to injected partial, dB', worst)
})
test('variable block boundaries, inherited states, reset, in-place aliases and Float32 quantization preserve the signal', () => {
  const rate = 44100,
    x = tone(rate, 117.4, 0.6, 19)
  const settings = { ...hard, mask: 1 << 2, formant: 0.48, vibrato: 0.32 }
  const fixed = run(rate, x, settings, x, [16])
  const variable = run(rate, x, settings, x, varied)
  exact(variable.out, fixed.out)
  exact(variable.right, fixed.right)
  const k = new VocalKernel(rate),
    newKernel = new VocalKernel(rate)
  const a = x.slice(0, 12271)
  processBlock(k, a, a, a.length, settings)
  newKernel.inherit(k)
  const b = x.slice(a.length),
    c = b.slice()
  processBlock(k, b, b, b.length, settings)
  processBlock(newKernel, c, c, c.length, settings)
  exact(c, b)
  exact(b, fixed.out.subarray(a.length - k.latency, x.length - k.latency))
  const f32 = Float32Array.from(x)
  const reference = run(rate, Float64Array.from(f32), settings)
  k.reset()
  assert.equal(k.hz, 0)
  const before = f32.slice()
  processBlock(k, f32, f32, 128, settings)
  exact(f32.subarray(128), before.subarray(128))
  k.reset()
  processBlock(k, before, before, before.length, settings)
  exact(before.subarray(k.latency), Float32Array.from(reference.out.subarray(0, x.length - k.latency)))
  const other = new VocalKernel(48000)
  other.inherit(k)
  assert.equal(other.hz, 0)
})

test('an arbitrary-phase move to zero amount, zero wet or an empty mask ramps to exact bypass in 4 ms', () => {
  for (const rate of standard) {
    const input = tone(rate, 183.4, 0.5)
    const s = { ...hard, mask: 512 }
    const fixed = run(rate, input, s)
    let change = Math.floor(0.2 * rate)
    for (let i = change; i < 0.26 * rate; i++)
      if (Math.abs(fixed.out[i] - input[i]) > Math.abs(fixed.out[change] - input[change])) change = i
    assert.ok(Math.abs(fixed.out[change] - input[change]) > 0.6)
    const release = Math.ceil(rate * 0.004)
    for (const key of ['amount', 'wet', 'mask'] as const) {
      const k = new VocalKernel(rate),
        l = input.slice(),
        r = input.map((v) => -v)
      const at = change + k.latency
      processBlock(k, l, r, at, s)
      const off = { ...s, [key]: 0 }
      let n = at
      while (n < at + release * 4) {
        processBlock(k, l.subarray(n), r.subarray(n), 31, off)
        n += 31
      }
      assert.equal(k.cents, 0)
      assert.ok(Math.abs(l[at] - fixed.out[change]) < 0.001)
      exact(l.subarray(at + release - 1, n), input.subarray(change + release - 1, n - k.latency))
      processBlock(k, l.subarray(n), r.subarray(n), l.length - n, s)
      let step = 0
      for (let i = at; i < n + release * 2; i++) step = Math.max(step, Math.abs(l[i] - l[i - 1]))
      assert.ok(step < 0.025, 'bypass discontinuity ' + key + ' ' + rate + ' ' + step)
      assert.ok(l.every((v, i) => v === -r[i]))
      near(k.cents, cents(220, 183.4), 0.05)
    }
  }
})

test('breathy low-register modulation stays on the intended pitch rather than a formant or an octave', () => {
  const rate = 48000
  for (const hz of [51, 73]) {
    const input = vowel(rate, hz, 0.95, 1300, 34, 0.0009)
    const target = nearest(hz),
      mask = 1 << (Math.round(69 + 12 * Math.log2(hz / 440)) % 12)
    const spread = [0, 1].map((vibrato) => {
      const y = run(rate, input, { mask, vibrato })
      const active = y.readings.filter((v) => v.frame > 0.2 * rate && v.frame < 0.9 * rate)
      assert.ok(active.every((v) => v.hz && Math.abs(cents(v.hz, hz)) < 57))
      return stats(contour(y.out.subarray(16000, 40000), rate, target, 4 / hz)).std
    })
    assert.ok(spread[0] < 5 && spread[1] > 18 && spread[1] < 25)
  }
})

test('a continuous excitation crossing vocal registers reacquires without clicks or stale tuning', () => {
  const rate = 48000
  for (const [a, b] of [
    [68, 96],
    [163, 270],
    [436, 210],
    [220, 235],
    [710, 53],
  ]) {
    let phase = 0.45
    const boundary = 14400
    const input = Float64Array.from({ length: 2 * boundary }, (_, i) => {
      const v = 0.3 * Math.sin(phase)
      phase += (2 * Math.PI * (i < boundary ? a : b)) / rate
      return v
    })
    const z = run(rate, input, {}, input, [64])
    const after = z.readings.filter(
      (r) => r.frame >= boundary + rate * 0.09 && r.frame < 2 * boundary - rate * 0.03,
    )
    assert.ok(after.every((r) => Math.abs(cents(r.hz, b)) < 1.0))
    near(cents(crossingRate(z.out.subarray(boundary + 5800, -1500), rate), nearest(b)), 0, 0.12)
    let step = 0
    for (let i = boundary - 1200; i < boundary + 4000; i++)
      step = Math.max(step, Math.abs(z.out[i] - z.out[i - 1]))
    assert.ok(
      step < 0.02 + (0.3 * 2 * Math.PI * Math.max(a, b)) / rate,
      'new edge ' + a + ' ' + b + ' ' + step,
    )
  }
})

test('low-pass turbulence, modulated breath and separated clicks stay fully dry even at minimum protection', () => {
  const rate = 48000,
    source = noise(4 * rate, 70913)
  let slow = 0,
    smooth = 0
  const bass = source.map((v) => {
    slow += 0.03 * (v - slow)
    smooth += 0.09 * (slow - smooth)
    return smooth
  })
  const air = source.map((v, i) => (0.45 * v + bass[i]) * Math.sin((70 * i) / rate) ** 8)
  const clicks = source.map((v, i) => (i % 2521 ? 0 : v))
  for (const x of [bass, air, clicks])
    for (const protect of [0, 1]) {
      const y = run(rate, x, { protect })
      exact(y.out, x)
      assert.ok(y.readings.every((r) => !r.hz && !r.confidence && !r.cents))
    }
})

test('the dormant path clears old audio, preserves block invariance and resumes its fixed delay', () => {
  const rate = 48000,
    x = new Float64Array(2 * rate)
  x.set(tone(rate, 104.3, 0.34))
  x[rate + 73] = -0.8125
  x.set(tone(rate, 214.2, 0.55), rate + 12000)
  const a = run(rate, x),
    b = run(rate, x, {}, x, varied)
  exact(a.out, b.out)
  exact(a.out.subarray(17000, 59000), x.subarray(17000, 59000))
  near(crossingRate(a.out.subarray(72000, 83200), rate), 220, 0.01)
  assert.equal(a.readings.at(-1)!.hz, 0)
})

test('a realm without WebAssembly retains exact compensated fallback and reset semantics', async () => {
  const prior = Object.getOwnPropertyDescriptor(globalThis, 'WebAssembly')!
  const js = '../src/vocal/dsp/kernel.ts?no-wasm'
  try {
    Object.defineProperty(globalThis, 'WebAssembly', { ...prior, value: undefined })
    const unsupported: typeof import('../src/vocal/dsp/kernel') = await import(js)
    assert.equal(unsupported.vocalReady, false)
    const a = new unsupported.VocalKernel(96000),
      b = new unsupported.VocalKernel(96000)
    assert.equal(a.available, false)
    const x = noise(4600),
      first = x.slice(0, 2000),
      later = x.slice(2000)
    processBlock(a, first, first, first.length)
    exact(first.subarray(0, 1536), new Float64Array(1536))
    exact(first.subarray(1536), x.subarray(0, 464))
    b.inherit(a)
    processBlock(b, later, later, later.length)
    exact(later, x.subarray(464, 464 + later.length))
    b.reset()
    const tail = new Float64Array(2048)
    processBlock(b, tail, tail, tail.length)
    assert.ok(tail.every((v) => v === 0))
  } finally {
    Object.defineProperty(globalThis, 'WebAssembly', prior)
  }
})

test('an impulse on a sustained carrier or modulated vowel stays at its original sample', () => {
  let peak = 0
  for (const rate of [32000, ...standard]) {
    for (const f of [40, 48, 61, 73, 105, 162, 220.8, 310.4])
      for (const formant of [0, 0.5, 1]) {
        const x = tone(rate, f, 0.48).map((v) => v * 0.26),
          at = Math.round(rate * 0.317)
        x[at] += 0.75
        const y = run(rate, x, { protect: 0.75, mask: 512, formant }, x, varied)
        assert.equal(y.out[at], x[at])
        for (let i = 0; i < x.length; i++) if (i !== at) peak = Math.max(peak, Math.abs(y.out[i]))
      }
  }
  console.log('Largest sample away from 120 protected impulses on a 0.0936-amplitude carrier', peak)
  assert.ok(peak < 0.106)
  for (const frequency of [53, 79, 115, 220, 444]) {
    const x = vowel(sampleRate, frequency, 0.5, 1450, 24, 0.003).map((v) => v * 0.26)
    const at = 16133
    x[at] += 0.62
    const z = run(sampleRate, x, { mask: 512 })
    assert.equal(z.out[at], x[at])
    assert.ok(z.out.subarray(at - 630, at + 640).every((v, i) => i === 630 || Math.abs(v) < 0.2))
  }
})
