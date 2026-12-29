import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Report, Request } from '../src/engine/protocol'
import { testSession } from '../scripts/engine-fixtures'

/** Simulate the callback contract, including an actual Chromium cold-start
 * pattern. The separate browser harness exercises the native worklet. */
class Port {
  reports: Report[] = []
  onmessage?: (m: { data: Request }) => void
  postMessage(report: Report) {
    this.reports.push(structuredClone(report))
  }
}
type Engine = {
  port: Port
  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean
}
let Processor: new () => Engine
const host = globalThis as typeof globalThis & { currentFrame: number; sampleRate: number }
Object.assign(host, {
  sampleRate: 48000,
  currentFrame: 0,
  AudioWorkletProcessor: class {
    port = new Port()
  },
  registerProcessor: (_name: string, ctor: new () => Engine) => {
    Processor = ctor
  },
})
await import('../src/engine/worklet')

function worklet() {
  const node = new Processor()
  const { song, sources, left, right } = testSession(16384)
  const l = new Float32Array(128),
    r = new Float32Array(128)
  const input = [new Float32Array(128).fill(0.125), new Float32Array(128).fill(-0.125)]
  host.currentFrame = 0
  const send = (data: Request) => node.port.onmessage!({ data })
  send({ op: 'plan', serial: 1, song, sources, kernels: [], remove: [], revision: 0 })
  send({ op: 'stabilize', epoch: 1 })
  const run = (blocks = 1, gap = 0) => {
    host.currentFrame += gap
    for (let i = 0; i < blocks; i++) {
      l.fill(0)
      r.fill(0)
      assert.equal(node.process([input], [[l, r]]), true)
      host.currentFrame += l.length
    }
  }
  return { send, run, left, right, outL: l, outR: r, reports: node.port.reports }
}

test('a cold sink jump resets both readiness counters and a device replacement starts a fresh epoch', () => {
  const { send, run, reports } = worklet()
  run()
  run(1, 2048)
  run(30)
  const clocks = reports.filter((m) => m.op === 'clock')
  assert.equal(clocks[1].steady, 128)
  assert.equal(clocks[1].inputSteady, 128)
  assert.equal(clocks.at(-1)!.steady, 3968)
  assert.ok(clocks.at(-1)!.inputSteady > 48000 * 0.08)
  assert.deepEqual(
    reports.filter((m) => m.op === 'interrupted'),
    [{ op: 'interrupted', skipped: 2048, affected: false, delta: 2048, at: 2176 }],
  )
  send({ op: 'stabilize', epoch: 2 })
  run()
  const fresh = reports.filter((m) => m.op === 'clock').at(-1)!
  assert.equal(fresh.epoch, 2)
  assert.equal(fresh.steady, 128)
  assert.equal(fresh.inputSteady, 128)
})

test('sink discontinuities during pre-roll and internal bus printing leave all rendered PCM intact', () => {
  const { send, run, reports, left, right } = worklet()
  send({ op: 'record', gen: 2, frame: 1024, beats: 0, channels: 2, preRoll: 1024, busId: 'master' })
  send({ op: 'finish', gen: 3, frame: 5600 })
  run()
  run(17, 1536)
  run(26, 2048)
  const packets = reports.filter((m) => m.op === 'chunk')
  const done = reports.find((m) => m.op === 'done')
  assert.equal(done?.frames, 4576)
  assert.equal(done?.gaps, 0)
  assert.equal(packets.length, 2)
  assert.deepEqual(
    reports.filter((m) => m.op === 'interrupted').map((m) => m.affected),
    [false, false],
  )
  for (const packet of packets) {
    const start = 1024 + packet.offset
    assert.deepEqual(packet.channels[0].slice(0, packet.length), left.slice(start, start + packet.length))
    assert.deepEqual(packet.channels[1].slice(0, packet.length), right.slice(start, start + packet.length))
  }
})

test('a device gap after actual microphone samples remains an interruption and the partial block drains', () => {
  const { send, run, reports } = worklet()
  // The production arm command is sent only after the channel layout is
  // stable. Exercise the pre-roll jump and the separate active-take jump.
  run(40)
  const warm = 40 * 128
  send({ op: 'record', gen: 2, frame: 1024, beats: 0, channels: 2, preRoll: 1024 })
  assert.equal(reports.find((m) => m.op === 'armed')?.error, undefined)
  run()
  run(10, 2048)
  run(2, 256)
  send({ op: 'finish', gen: 3 })
  assert.deepEqual(
    reports.filter((m) => m.op === 'interrupted'),
    [
      { op: 'interrupted', skipped: 2048, affected: false, delta: 2048, at: warm + 2176 },
      { op: 'interrupted', skipped: 256, affected: true, delta: 256, at: warm + 3712 },
    ],
  )
  const packet = reports.find((m) => m.op === 'chunk')!
  assert.equal(packet.length, 640)
  assert.ok(packet.channels[0].slice(0, 640).every((x) => x === 0.125))
  assert.ok(packet.channels[1].slice(0, 640).every((x) => x === -0.125))
  assert.equal(reports.find((m) => m.op === 'done')?.frames, 640)
})

test('a repeated device timestamp immediately corrected by the following callback keeps both delivered input blocks', () => {
  const { send, run, reports } = worklet()
  run(40)
  send({ op: 'record', gen: 2, frame: 0, beats: 0, channels: 2 })
  run(2)
  run(1, -128)
  run(3, 128)
  send({ op: 'finish', gen: 3 })
  const observations = reports.filter((m) => m.op === 'interrupted')
  assert.deepEqual(
    observations.map((m) => [m.delta, m.corrected, m.affected]),
    [
      [-128, true, false],
      [128, true, false],
    ],
  )
  const result = reports.find((m) => m.op === 'done')
  assert.equal(result?.frames, 6 * 128)
  assert.equal(result?.gaps, 0)
  const data = reports.find((m) => m.op === 'chunk')!
  assert.ok(data.channels[0].slice(0, 6 * 128).every((x) => x === 0.125))
})

test('a final unconfirmed microphone timestamp jump is flagged before drain', () => {
  const { send, run, reports } = worklet()
  run(40)
  send({ op: 'record', gen: 2, frame: 0, beats: 0, channels: 2 })
  run(2)
  run(1, 512)
  send({ op: 'finish', gen: 3 })
  assert.equal(reports.find((m) => m.op === 'interrupted')?.affected, true)
  assert.ok(reports.findIndex((m) => m.op === 'interrupted') < reports.findIndex((m) => m.op === 'done'))
})

test('retiring a streamed source during a live edit keeps its final fade resident and releases pages after the graph switches', () => {
  const { send, run, outL, reports } = worklet()
  const { song, sources } = testSession(16384)
  const lane = new Float32Array(16384).fill(0.25)
  const port = new Port()
  send({ op: 'feeder', port: port as unknown as MessagePort })
  send({
    op: 'plan',
    serial: 2,
    revision: 0,
    remove: [],
    kernels: [],
    song,
    sources: {
      fixture: {
        rate: 48000,
        channels: [],
        stream: { id: 'fixture', frames: 16384, channels: 1, blockSize: 16384 },
      },
    },
  })
  const reply = port.onmessage as unknown as (e: { data: unknown }) => void
  reply({ data: { op: 'block', revision: 0, page: { id: 'fixture', index: 0, channels: [lane] } } })
  send({ op: 'play', gen: 1, frame: 0 })
  run()
  assert.ok(outL.every((x) => x === 0.25))
  send({
    op: 'plan',
    serial: 3,
    revision: 0,
    remove: ['fixture'],
    kernels: [],
    song: { ...song, tracks: [] },
    sources: {},
  })
  run()
  assert.ok(outL[127] > 0.13 && outL[127] < 0.15)
  assert.ok(!reports.some((m) => m.op === 'retired'))
  run(2)
  assert.ok(reports.some((m) => m.op === 'retired'))
  assert.ok(outL.slice(33).every((x) => x === 0))
  send({ op: 'reclaim' })
  run(18)
  const last = reports.filter((m) => m.op === 'clock').at(-1)!
  assert.equal(last.stream.bytes, 0)
  assert.equal(last.stream.underruns, 0)
  assert.equal(last.stream.missingFrames, 0)
  assert.equal(sources.fixture.channels.length, 2)
})

test('a delayed streamed seek fades to silence, waits and resumes without replaying an old held sample', () => {
  const { send, run, outL, reports, left, right } = worklet()
  left.fill(0.75)
  right.fill(-0.25)
  left.fill(-0.5, 6000)
  right.fill(0.25, 6000)
  const feeder = new Port()
  send({ op: 'feeder', port: feeder as unknown as MessagePort })
  const reply = feeder.onmessage as unknown as (e: { data: unknown }) => void
  send({ op: 'play', gen: 1, frame: 0 })
  run(2)
  assert.equal(outL[127], 0.75)
  send({ op: 'prune', revision: 2, sources: {}, remove: [] })
  send({ op: 'seek', gen: 2, frame: 6000 })
  const signal: number[] = [outL[127]]
  for (let i = 0; i < 17; i++) {
    run()
    signal.push(...outL)
  }
  assert.equal(reports.filter((m) => m.op === 'clock').at(-1)!.frame, 6000)
  assert.ok(outL.every((x) => x === 0))
  reply({ data: { op: 'ready', token: 2, revision: 2 } })
  for (let i = 0; i < 4; i++) {
    run()
    signal.push(...outL)
  }
  assert.ok(outL.every((x) => x === -0.5))
  let peakStep = 0
  for (let i = 1; i < signal.length; i++) peakStep = Math.max(peakStep, Math.abs(signal[i] - signal[i - 1]))
  assert.ok(peakStep < 0.005, 'Largest discontinuity ' + peakStep)
})

test('direct monitor toggles slew without changing captured input or master meters', () => {
  const { send, run, outL, outR, reports } = worklet()
  run(40)
  send({ op: 'monitor', enabled: true })
  run()
  assert.equal(outL[0], 0)
  assert.ok(outL[127] > 0 && outL[127] < 0.0625)
  run(2)
  assert.equal(outL[0], 0.0625)
  assert.equal(outR[0], -0.0625)
  send({ op: 'monitor', enabled: false })
  run()
  assert.equal(outL[0], 0.0625)
  assert.ok(outL[127] > 0 && outL[127] < 0.0625)
  run(2)
  assert.ok(outL.every((x) => x === 0) && outR.every((x) => x === 0))
  assert.deepEqual(reports.filter((m) => m.op === 'clock').at(-1)!.meters.master, [0, 0])
})

for (const cancel of [false, true])
  test(
    'quantized ' +
      (cancel ? 'early cancellation' : 'recording') +
      ' preserves a pending stream wait across capture generations',
    () => {
      const { send, run, reports, left, outL } = worklet()
      left.fill(0.25)
      run(40)
      const feeder = new Port()
      send({ op: 'feeder', port: feeder as unknown as MessagePort })
      const reply = feeder.onmessage as unknown as (e: { data: unknown }) => void
      send({ op: 'prune', revision: 2, sources: {}, remove: [] })
      send({ op: 'play', gen: 1, frame: 0, continuous: true })
      run()
      send({ op: 'record', gen: 2, frame: 256, channels: 2, beats: 0, quantized: true })
      run()
      assert.equal(reports.find((r) => r.op === 'armed')?.error, undefined)
      if (cancel) send({ op: 'finish', gen: 3 })
      run(4)
      assert.ok(
        outL.every((x) => x === 0),
        'Playback advanced before the source was ready',
      )
      reply({ data: { op: 'ready', token: 1, revision: 2 } })
      run(5)
      assert.ok(
        outL.every((x) => x === 0.25),
        'The original stream reservation should wake playback',
      )
      if (!cancel) send({ op: 'finish', gen: 3 })
      const done = reports.find((r) => r.op === 'done')
      assert.equal(done?.frames, cancel ? 0 : 384)
      assert.equal(done?.gaps, 0)
    },
  )
