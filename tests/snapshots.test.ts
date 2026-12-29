import test from 'node:test'
import assert from 'node:assert/strict'
import { newTrack, fx, songTemplate } from '../src/domain'
import { Envelope } from '../src/engine/math'
import { captureValues, controls, preparePunch, punchLimits, reviewValues } from '../src/snapshots/snapshot'
import { validSnapshots } from '../src/snapshots/state'

function fixture() {
  const s = songTemplate('Mix'),
    a = newTrack('audio', 'Dialog'),
    b = newTrack('bus', 'Music')
  a.output = b.id
  a.automation = [
    {
      param: 'gainDb',
      points: [
        { frame: 0, value: -13, curve: 0.81 },
        { frame: 31288, value: -5.3, curve: -0.69 },
        { frame: 56000, value: 3.1, curve: 0 },
        { frame: 150000, value: -1, curve: 0 },
      ],
    },
    { param: 'pan', points: [{ frame: 0, value: 0, curve: 0 }], disabled: true },
  ]
  a.effects = [fx('delay')]
  b.effects = [{ ...fx('compressor'), locked: true }]
  b.automation = [{ param: 'width', points: [], lfo: { shape: 'sine', depth: 0.1, periodTicks: 960 } }]
  s.tracks = [a, b]
  return { s, a, b }
}
test('curved automation survives on either side of a multi-strip punch and ramp values hit the indicated samples', () => {
  const { s, a, b } = fixture()
  const list = controls(s)
  const keys = new Set(
    list.filter((c) => c.target.param === 'gainDb' || c.target.param === 'width').map((c) => c.key),
  )
  const snap = captureValues(list, keys, 'Balance', 120)
  assert.equal(snap.values.length, 6)
  const range = { start: 10517, end: 46800, enter: 310, leave: 621 }
  const result = preparePunch(s, snap, keys, range)
  assert.equal(result.written, 6)
  const before = new Envelope(a.automation[0].points)
  const after = new Envelope(result.next.tracks[0].automation[0].points)
  for (let f = 0; f < 150000; f += 13)
    if (f <= range.start || f >= range.end - 1)
      assert.ok(Math.abs(before.at(f) - after.at(f)) < 1e-7, 'outside range altered at ' + f)
  const { first, last } = result.limits
  for (const f of [first, 26000, last]) assert.ok(Math.abs(after.at(f) - before.at(120)) < 1e-7)
  assert.equal(result.next.tracks[0].automation[1], a.automation[1])
  assert.equal(result.next.tracks[1].automation[0].lfo, b.automation[0].lfo)
  assert.equal(a.automation[0].points.length, 4)
  assert.equal(s.master.automation.length, 0)
})
test('disabled, protected, missing, stale and unmapped controls stay untouched and have review reasons', () => {
  const { s, a, b } = fixture()
  const list = controls(s),
    keys = new Set(list.map((c) => c.key))
  const snap = captureValues(list, keys, 'Preset', 0)
  assert.ok(!snap.values.some((v) => v.track === a.id && v.param === 'pan'))
  assert.ok(!snap.values.some((v) => v.track === b.id && v.param.startsWith('fx:')))
  const changed = structuredClone(s)
  changed.tracks[0].effects[0].type = 'saturation'
  changed.tracks[1].locked = true
  changed.master.automation.push({ param: 'gainDb', disabled: true, points: [] })
  let status = reviewValues(changed, snap)
  assert.ok(status.some((x) => x.problem === 'Processor changed'))
  assert.ok(status.some((x) => x.problem === 'Locked track'))
  assert.ok(status.some((x) => x.problem === 'Read off'))
  changed.tracks[0].effects = []
  status = reviewValues(changed, snap)
  assert.ok(status.some((x) => x.problem === 'Missing control'))
  const plan = preparePunch(changed, snap, keys, { start: 18, end: 19, enter: 500, leave: 250 })
  assert.equal(plan.next.tracks[1], changed.tracks[1])
  assert.equal(
    plan.next.master.automation.find((l) => l.param === 'gainDb'),
    changed.master.automation[0],
  )
  assert.ok(plan.limits.shortened)
  assert.deepEqual([plan.limits.first, plan.limits.last], [18, 18])
  assert.throws(
    () => preparePunch(s, snap, new Set(), { start: 0, end: 20, enter: 0, leave: 0 }),
    /at least one/,
  )
  assert.throws(() => punchLimits({ start: 32, end: 1, enter: 0, leave: 2 }))
})
test('snapshot structure rejects oversize, duplicate and nonfinite data while keeping missing identities for safe review', () => {
  const { s } = fixture()
  const list = controls(s)
  const snap = captureValues(list, new Set([list[0].key]), 'Snapshot', 0)
  assert.equal(validSnapshots([snap]), true)
  assert.equal(validSnapshots([snap, snap]), false)
  assert.equal(validSnapshots([{ ...snap, values: [snap.values[0], snap.values[0]] }]), false)
  snap.values[0].track = 'missing'
  assert.equal(validSnapshots([snap]), true)
  snap.values[0].value = Infinity
  assert.equal(validSnapshots([snap]), false)
  assert.equal(validSnapshots(Array(65).fill(snap)), false)
})
