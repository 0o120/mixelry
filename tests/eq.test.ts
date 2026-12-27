import { test } from 'node:test'
import { strict as a } from 'node:assert'
import { ChannelSpectrum } from '../src/analysis/channel-spectrum'
import { filterBand, frequencyX, removeInsert, response, xFrequency } from '../src/equalizer'
import { newTrack } from '../src/domain'

test('channel FFT preserves anti-phase power, calibrated sine level, sub-bin placement and finite silence', () => {
  const analyzer = new ChannelSpectrum()
  const left = Float32Array.from(
    { length: 4096 },
    (_, i) => 0.25 * Math.sin((i * 2 * Math.PI * 1125) / 48000),
  )
  const right = left.map((v) => -v)
  const result = analyzer.measure({ left, right, rate: 48000 })
  a.ok(Math.abs(result.hz - 1125) < 0.0001)
  a.ok(Math.abs(result.level - 20 * Math.log10(0.25)) < 1e-5)
  right.fill(0)
  a.ok(Math.abs(analyzer.measure({ left, right, rate: 48000 }).level - result.level + 3.01029995664) < 1e-5)
  left.fill(0)
  const out = analyzer.measure({ left, right, rate: 48000 })
  a.equal(out.hz, 0)
  a.ok(out.db.every(Number.isFinite))
  for (let i = 0; i < left.length; i++) left[i] = Math.sin((i * 2 * Math.PI * 997) / 48000)
  a.ok(Math.abs(analyzer.measure({ left, right, rate: 48000 }).hz - 997) < 0.3)
})
test('combined EQ trace follows wet/dry and complex serial and parallel sums, shelving and bypass', () => {
  const bell = filterBand('eq', 1200, 8),
    cut = filterBand('eq', 1200, -4)
  const db = (a: number) => 20 * Math.log10(a)
  const lin = (v: number) => 10 ** (v / 20)
  for (const rate of [44100, 48000, 96000]) {
    a.ok(Math.abs(response([bell, cut], rate)(1200) - 4) < 1e-9)
    a.ok(Math.abs(response([{ ...bell, wet: 0.25 }], rate)(1200) - db(0.75 + 0.25 * lin(8))) < 1e-9)
    a.ok(
      Math.abs(
        response(
          [
            { ...bell, parallel: 'split' },
            { ...cut, parallel: 'split' },
          ],
          rate,
        )(1200) - db((lin(8) + lin(-4)) / 2),
      ) < 1e-9,
    )
    a.ok(Math.abs(response([{ ...bell, enabled: false }, cut], rate)(1200) + 4) < 1e-8)
    a.ok(Math.abs(response([filterBand('lowShelf', 200, 6)], rate)(1) - 6) < 0.001)
    a.ok(Math.abs(response([filterBand('highShelf', 7000, -5)], rate)(rate / 2 - 1) + 5) < 0.001)
    a.ok(response([filterBand('notch', 1875)], rate)(1875) < -120)
  }
  for (const f of [20, 130, 730, 6670, 18505, 20000]) a.equal(xFrequency(frequencyX(f)), f)
})
test('deleting an insert prunes its own automation and macro references only', () => {
  const t = newTrack('audio', 'Channel'),
    e = filterBand('eq', 1200)
  const key = 'fx:' + e.id + ':freq'
  t.effects.push(e)
  t.automation = [
    { param: key, points: [] },
    { param: 'gainDb', points: [] },
  ]
  t.macros = [
    {
      id: 'macro',
      name: 'Depth',
      value: 0.2,
      targets: [
        { param: key, amount: 0.2 },
        { param: 'pan', amount: 0.15 },
      ],
    },
  ]
  removeInsert(t, e.id)
  a.equal(t.effects.length, 0)
  a.deepEqual(t.automation, [{ param: 'gainDb', points: [] }])
  a.deepEqual(t.macros[0].targets, [{ param: 'pan', amount: 0.15 }])
})
