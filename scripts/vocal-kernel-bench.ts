/** No audio device or media fixtures. Synthetic nonmusical signal probes.
 * Preparation, input creation and reporting stay outside timed callbacks. */
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { VocalKernel } from '../src/vocal/dsp/kernel'
import { vocalBytes } from '../src/vocal/dsp/kernel-built'
import {
  cents,
  crossingRate,
  hard,
  nearest,
  noise,
  tone,
  processBlock,
  run,
  type Settings,
} from '../tests/vocal-kernel-probes'

const rates = [44100, 48000, 88200, 96000]
const deep = process.argv.includes('--deep')
const blocks = deep ? 5000 : 780
const quantum = 128

type Voice = { k: VocalKernel; l: Float64Array; r: Float64Array }
function one(rate: number, n: number): Voice {
  return { k: new VocalKernel(rate), l: new Float64Array(n), r: new Float64Array(n) }
}
function processVoice({ k, l, r }: Voice, settings: Settings) {
  processBlock(k, l, r, l.length, settings)
}
function summary(times: Float64Array, frames: number, rate: number) {
  times.sort()
  const q = (p: number) => Number(times[Math.floor(p * times.length)].toFixed(4))
  const total = times.reduce((a, b) => a + b, 0)
  return {
    p50: q(0.5),
    p95: q(0.95),
    p99: q(0.99),
    max: +times[times.length - 1].toFixed(4),
    msPerSecond: +((total * rate) / frames).toFixed(3),
  }
}
function measure(rate: number, label: string, settings: Settings, count = 1, n = quantum) {
  const bank = Array.from({ length: count }, () => one(rate, n))
  const run = Math.max(blocks, Math.ceil((rate * 1.25) / n))
  const warm = Math.ceil((rate * 0.72) / n)
  const length = (run + warm) * n
  const input =
    label === 'silent'
      ? new Float64Array(length)
      : label === 'noise'
        ? noise(length)
        : tone(rate, label === 'low' ? 61.75 : 183.4, length / rate, 31, 5.3)
  const times = new Float64Array(run)
  let checksum = 0
  for (let i = 0; i < run + warm; i++) {
    const source = input.subarray(i * n, (i + 1) * n)
    for (let j = 0; j < count; j++) {
      bank[j].l.set(source)
      bank[j].r.set(source)
    }
    const t = performance.now()
    for (let j = 0; j < count; j++) processVoice(bank[j], settings)
    const elapsed = performance.now() - t
    if (i >= warm) times[i - warm] = elapsed
    checksum += bank[0].l[n >> 1]
  }
  assert.ok(Number.isFinite(checksum))
  return {
    rate,
    n,
    voices: count,
    mode: label,
    budgetMs: +((1000 * n) / rate).toFixed(3),
    ...summary(times, run * n, rate),
  }
}
const natural = { ...hard, speed: 45, amount: 0.85, vibrato: 0.85, protect: 0.9 }
const extreme = { ...hard, mask: 1 << 9, formant: 0.5 }
console.log('Render costs in milliseconds. Audio input and logging excluded.')
const report = []
for (const rate of rates) {
  report.push(measure(rate, 'natural', natural))
  report.push(measure(rate, 'upward partial formant', extreme))
  if (rate === 48000 || rate === 96000) {
    report.push(measure(rate, 'low', hard))
    report.push(measure(rate, 'noise', natural))
    report.push(measure(rate, 'silent', natural))
    report.push(measure(rate, '16-frame controls', natural, 1, 16))
    report.push(measure(rate, 'parallel', natural, 8))
    report.push(measure(rate, 'parallel upward', extreme, 8))
  }
}
console.table(report)

type Api = {
  memory: WebAssembly.Memory
  left(): number
  right(): number
  init(rate: number): void
  process(
    n: number,
    mask: number,
    amount: number,
    speed: number,
    vibrato: number,
    formant: number,
    protect: number,
    low: number,
    high: number,
    wet: number,
  ): void
}
if (process.argv.includes('--simd')) {
  const candidate = readFileSync(new URL('../artifacts/vocal/dsp/vocal-simd.wasm', import.meta.url))
  const implementations = [vocalBytes, candidate].map((bytes) => new WebAssembly.Module(bytes))
  function direct(built: WebAssembly.Module, rate: number, x: Float64Array, settings: Settings) {
    const api = new WebAssembly.Instance(built).exports as unknown as Api
    api.init(rate)
    const l = new Float64Array(api.memory.buffer, api.left(), 128)
    const r = new Float64Array(api.memory.buffer, api.right(), 128)
    const out = new Float64Array(x.length),
      times = new Float64Array(x.length / 128)
    const { mask, amount, speed, vibrato, formant, protect, low, high, wet } = settings
    for (let i = 0; i < times.length; i++) {
      const block = x.subarray(i * 128, (i + 1) * 128)
      l.set(block)
      r.set(block)
      const time = performance.now()
      api.process(128, mask, amount, speed, vibrato, formant, protect, low, high, wet)
      times[i] = performance.now() - time
      out.set(l, i * 128)
    }
    return { out, ...summary(times.subarray(64), x.length - 8192, rate) }
  }
  for (const rate of [48000, 96000]) {
    const x = tone(rate, 183.4, (blocks * 128) / rate, 31, 5.3)
    for (const s of [natural, extreme]) {
      const [base, simd] = implementations.map((module) => direct(module, rate, x, s))
      assert.ok(base.out.every((v, i) => v === simd.out[i]))
      console.log('Identical output, scalar → SIMD, direct WASM ms per second', {
        rate,
        formant: s.formant,
        base: base.msPerSecond,
        simd: simd.msPerSecond,
      })
    }
  }
}

if (process.argv.includes('--float')) {
  const built = new WebAssembly.Module(
    readFileSync(new URL('../artifacts/vocal/dsp/vocal-float.wasm', import.meta.url)),
  )
  assert.deepEqual(WebAssembly.Module.imports(built), [])
  const api = new WebAssembly.Instance(built).exports as unknown as Api
  const l = new Float32Array(api.memory.buffer, api.left(), 1024)
  const r = new Float32Array(api.memory.buffer, api.right(), 1024)
  let checked = 0
  for (const rate of rates) {
    api.init(rate)
    const k = new VocalKernel(rate)
    const input = tone(rate, 183.4, 1.75, 24)
    const a = new Float32Array(1024),
      b = a.slice()
    for (let i = 0, index = 0; i < input.length; index++) {
      const count = Math.min([1, 128, 17, 44, 511, 1024][index % 6], input.length - i)
      const s = index % 31 < 14 ? natural : extreme
      for (let j = 0; j < count; j++) {
        l[j] = a[j] = input[i + j]
        r[j] = b[j] = -input[i + j] * 0.45
      }
      api.process(count, s.mask, s.amount, s.speed, s.vibrato, s.formant, s.protect, s.low, s.high, s.wet)
      processBlock(k, a, b, count, s)
      for (let j = 0; j < count; j++) {
        assert.equal(l[j], a[j])
        assert.equal(r[j], b[j])
      }
      checked += count
      i += count
    }
  }
  console.log('Bit-identical float32 direct and float64 adapter stereo frames', checked)
}

if (process.argv.includes('--sweep')) {
  let tests = 0,
    excluded = 0,
    worst = 0
  for (const rate of [32000, 40000, 41999, ...rates]) {
    for (let i = 0; i < 148; i++) {
      const f = 40 * 40 ** (i / 147),
        x = tone(rate, f, 0.35, 0, 0, i * 7.331)
      const z = run(rate, x, {}, x, [256])
      const h = crossingRate(z.out.subarray(0.18 * rate, 0.33 * rate), rate)
      const error = Math.abs(cents(h, nearest(f)))
      const input = Math.abs(cents(z.readings.at(-20)!.hz, f))
      assert.ok(input < 1 && error < 0.2, 'Outlier ' + f + ' Hz at ' + rate + ' Hz · ' + error + ' cents')
      worst = Math.max(worst, error)
      tests++
    }
    for (let i = 0; i < 80; i++) {
      const f = i < 10 ? 40 + 2 * i : 1110 + 31 * (i - 10)
      const x = tone(rate, f, 0.154 + Math.cos(i * 21) * 0.02, 0, 0, (i * 3.7) % 6.28)
      const y = run(rate, x, { low: 65, high: 1100 })
      assert.ok(
        y.out.every((v, j) => v === x[j]),
        'Excluded pitch tracked ' + f + ' Hz at ' + rate + ' Hz',
      )
      excluded++
    }
  }
  console.log('Extended pitch and range checks', { tests, excluded, worstOutputCents: worst })
}
