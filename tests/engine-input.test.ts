import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CHUNK, MAX_INPUT_CHANNELS, PROCESSOR, type Report, type Request } from '../src/engine/protocol'
import { CaptureRing } from '../src/engine/capture-ring'
import { testSong } from '../scripts/engine-fixtures'

class Port {
  onmessage?: (message: { data: Request }) => void
  readonly log: Report[] = []
  transfers = 0
  postMessage(message: Report, transfer: ArrayBuffer[] = []) {
    this.transfers += transfer.length
    this.log.push(structuredClone(message, { transfer }))
  }
  send(data: Request) {
    this.onmessage!({ data })
  }
}
class TestProcessor {
  readonly port = new Port()
}
type Runtime = TestProcessor & { process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean }
type Constructor = new () => Runtime

function probe(c: number, index: number) {
  const sign = c % 2 ? -1 : 1
  return sign * ((c + 1) * 0.15625 + ((index + c * 23) & 127) / 4096)
}
function signal(channels: number, n: number, offset = 0) {
  return Array.from({ length: channels }, (_, c) =>
    Float32Array.from({ length: n }, (_, i) => probe(c, offset + i)),
  )
}

/** Install only the three worklet primitives in this isolated test worker.
 * Import and drive the production processor, including real buffer
 * detachment and shared-ring ownership. No synthetic audio device. */
test('variable worklet blocks preserve up to eight discrete input planes, fixed packet layout and gap positions', async () => {
  const scope = globalThis as unknown as Record<string, unknown>
  let Processor!: Constructor
  const globals = {
    sampleRate: 48000,
    currentFrame: 0,
    AudioWorkletProcessor: TestProcessor,
    registerProcessor: (name: string, ctor: Constructor) => {
      assert.equal(name, PROCESSOR)
      Processor = ctor
    },
  }
  const original = Object.getOwnPropertyDescriptors(scope)
  Object.assign(scope, globals)
  try {
    await import('../src/engine/worklet')
    function setup(exposed: number, shared: boolean) {
      const engine = new Processor()
      const port = engine.port
      const count = Math.min(exposed, MAX_INPUT_CHANNELS)
      const ring = shared ? new CaptureRing(count) : undefined
      port.send({
        op: 'plan',
        kernels: [],
        remove: [],
        serial: 1,
        revision: 0,
        song: testSong(),
        sources: {},
      })
      port.send({ op: 'stabilize', epoch: 2 })
      let time = 0
      function run(planes: Float32Array[], n: number) {
        const l = new Float32Array(n),
          r = new Float32Array(n)
        scope.currentFrame = time
        assert.ok(
          engine.process(
            [planes],
            [
              [l, r],
              [new Float32Array(n), new Float32Array(n)],
            ],
          ),
        )
        time += n
        return [l, r]
      }
      const quiet = signal(exposed, 128)
      for (let i = 0; i < 41; i++) {
        const [a, b] = run(quiet, 128)
        assert.ok(a.every((x) => x === 0) && b.every((x) => x === 0))
      }
      const meter = port.log.filter((m) => m.op === 'clock').at(-1)!
      assert.equal(meter.inputChannels, exposed)
      assert.ok(meter.inputSteady > 3840)
      for (let c = 0; c < MAX_INPUT_CHANNELS; c++) {
        const expected = c < count ? (c + 1) * 0.15625 + 127 / 4096 : 0
        assert.equal(meter.inputPeaks[c], expected)
      }
      assert.equal(meter.meters.input[1], meter.inputPeaks[count === 1 ? 0 : 1])
      port.send({ op: 'record', gen: 1, frame: 0, beats: 0, channels: count === 1 ? 2 : 1 })
      assert.match(port.log.filter((m) => m.op === 'armed').at(-1)!.error ?? '', /layout/)
      port.send({ op: 'monitor', enabled: true })
      const [start] = run(quiet, 128)
      assert.equal(start[0], 0)
      assert.ok(start[127] > 0 && start[127] < quiet[0][127] * 0.5)
      run(quiet, 128)
      port.send({ op: 'record', gen: 2, frame: 0, beats: 0, channels: count, memory: ring?.memory })
      assert.equal(port.log.filter((m) => m.op === 'armed').at(-1)!.error, undefined)
      function finish(total: number, gaps: number) {
        port.send({ op: 'finish', gen: 3 })
        const end = port.log.filter((m) => m.op === 'done').at(-1)!
        assert.equal(end.frames, total)
        assert.equal(end.gaps, gaps)
        const result = Array.from({ length: count }, () => new Float32Array(total))
        const packets = port.log.filter((m) => m.op === 'chunk' || m.op === 'shared')
        assert.equal(packets.length, Math.ceil(total / CHUNK))
        for (const [i, packet] of packets.entries()) {
          assert.equal(packet.index, i)
          assert.equal(packet.offset, CHUNK * i)
          const data = packet.op === 'shared' ? ring!.read(i, packet.length) : packet.channels
          assert.equal(data.length, count)
          for (let c = 0; c < count; c++) result[c].set(data[c].subarray(0, packet.length), packet.offset)
        }
        assert.equal(port.transfers, shared ? 0 : packets.length * count)
        const packet = packets[0]
        if (packet.op === 'chunk') port.send({ op: 'recycle', channels: packet.channels })
        run(signal(exposed, 128), 128)
        assert.equal(port.log.filter((m) => m.op === 'clock').at(-1)!.free, 0)
        return result
      }
      return { run, finish, port }
    }

    for (const shared of [false, true]) {
      for (const channels of [1, 2, 3, 4, 5, 6, 7, 8, 10]) {
        const { run, finish, port } = setup(channels, shared)
        let total = 0
        for (let k = 0; k < 6; k++)
          for (const n of [1, 7, 113, 128, 257, 513, 1024]) {
            const planes = signal(channels, n, total)
            const [l, r] = run(planes, n)
            for (let i = 0; i < n; i++) {
              assert.equal(l[i], planes[0][i] * 0.5)
              assert.equal(r[i], planes[channels > 1 ? 1 : 0][i] * 0.5)
            }
            total += n
          }
        const data = finish(total, 0)
        for (let c = 0; c < data.length; c++) {
          for (let i = 0; i < total; i++) assert.equal(data[c][i], probe(c, i))
        }
        assert.ok(!port.log.some((m) => m.op === 'inputLayout'))
      }
      const { run, finish, port } = setup(8, shared)
      run(signal(8, 100), 100)
      const short = signal(8, 13, 100)
      short[4] = short[4].slice(0, 5)
      short[3][2] = NaN
      short[5][10] = Infinity
      run(short, 13)
      run(signal(6, 37, 113), 37)
      run([], 23)
      run(signal(8, 71, 173), 71)
      const captured = finish(244, 9 + 37 + 23)
      assert.deepEqual(
        port.log.filter((m) => m.op === 'inputLayout'),
        [{ op: 'inputLayout', expected: 8, observed: 6 }],
      )
      for (let c = 0; c < 8; c++)
        for (let i = 0; i < 244; i++) {
          const lost =
            (i >= 150 && i < 173) ||
            (c >= 6 && i >= 113 && i < 150) ||
            (c === 4 && i >= 105 && i < 113) ||
            (c === 3 && i === 102) ||
            (c === 5 && i === 110)
          assert.equal(captured[c][i], lost ? 0 : probe(c, i))
        }
    }
  } finally {
    for (const key of Object.keys(globals)) {
      if (original[key]) Object.defineProperty(scope, key, original[key])
      else delete scope[key]
    }
  }
})

test('capture ring rejects invalid channel counts and read sizes', () => {
  for (const count of [0, 1.5, -1, NaN, Infinity, 9]) assert.throws(() => new CaptureRing(count), RangeError)
  const ring = new CaptureRing(MAX_INPUT_CHANNELS)
  ring.publish()
  for (const length of [0, NaN, 0.2, 4097]) assert.throws(() => ring.read(0, length))
  assert.equal(ring.read(0, 1).length, MAX_INPUT_CHANNELS)
})
