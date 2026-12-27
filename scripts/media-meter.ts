import assert from 'node:assert/strict'
import { ProgramMeter } from '../src/media/meter'
import { rate, tone, truePeakVectors } from './media-meter-signals'

const comparisons: { id: string; value: number; expected: number }[] = []
function check(id: string, value: number, expected: number, tolerance = 0.1) {
  assert.ok(Math.abs(value - expected) <= tolerance, id + ' expected ' + expected + ' but measured ' + value)
  comparisons.push({ id, value, expected })
}

const programs = [
  [[20, -23]],
  [[20, -33]],
  [
    [10, -36],
    [60, -23],
    [10, -36],
  ],
  [
    [10, -72],
    [10, -36],
    [60, -23],
    [10, -36],
    [10, -72],
  ],
  [
    [20, -26],
    [20.1, -20],
    [20, -26],
  ],
]
for (const [i, program] of programs.entries()) {
  const meter = new ProgramMeter(rate, 2)
  for (const [seconds, db] of program) tone(meter, seconds, db)
  const report = meter.finish()
  const expected = i === 1 ? -33 : -23
  check('3341-' + (i + 1) + '-I', report.lufs, expected)
  if (i < 2) {
    check('3341-' + (i + 1) + '-M', report.momentaryLufs, expected)
    check('3341-' + (i + 1) + '-S', report.shortTermLufs, expected)
  }
}

for (const [id, high, low, count] of [
  [9, 1.34, 1.66, 5],
  [12, 0.18, 0.22, 25],
]) {
  const meter = new ProgramMeter(rate, 2)
  for (let n = 0; n < count; n++) {
    tone(meter, high, -20)
    tone(meter, low, -30)
    const result = meter.snapshot()
    if (id === 9 || n > 1)
      check('3341-' + id + '-' + n, id === 9 ? result.shortTermLufs : result.momentaryLufs, -23)
  }
}
for (const [id, length, jump] of [
  [10, 3, 0.15],
  [11, 3, 0.15],
  [13, 0.4, 0.02],
  [14, 0.4, 0.02],
]) {
  const live = id === 11 || id === 14
  const meter = new ProgramMeter(rate, 2)
  for (let i = 0; i < 20; i++) {
    if (!live) meter.reset()
    const level = live ? -38 + i : -23
    tone(meter, i * jump, -Infinity)
    tone(meter, length, level)
    tone(meter, live ? length - i * jump : 1, -Infinity)
    const result = live ? meter.snapshot() : meter.finish()
    check('3341-' + id + '-' + i, id < 12 ? result.maxShortTermLufs : result.maxMomentaryLufs, level)
  }
}

for (const [i, levels] of [
  [-20, -30],
  [-20, -15],
  [-40, -20],
  [-50, -35, -20, -35, -50],
].entries()) {
  const meter = new ProgramMeter(rate, 2)
  for (const db of levels) tone(meter, 20, db)
  check('3342-' + (i + 1), meter.finish().rangeLu, [10, 5, 20, 15][i], 1)
}
const truePeak = truePeakVectors()
for (const test of truePeak) {
  const error = test.measured - test.expected
  assert.ok(error >= -0.4 && error <= 0.2, JSON.stringify(test))
}
const loudness = comparisons.filter((c) => c.id.startsWith('3341'))
const worst = loudness.reduce((a, b) =>
  Math.abs(a.value - a.expected) >= Math.abs(b.value - b.expected) ? a : b,
)
console.log(
  JSON.stringify(
    {
      rate,
      comparisons: comparisons.length + truePeak.length,
      worst,
      loudnessRange: comparisons.filter((c) => c.id.startsWith('3342')),
      truePeak,
    },
    null,
    2,
  ),
)
