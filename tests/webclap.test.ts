import test from 'node:test'
import assert from 'node:assert/strict'
import { gzipSync } from 'node:zlib'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { midiClip, newTrack, songTemplate, update } from '../src/domain'
import { RATE } from '../src/model'
import { complete, planTransfer } from '../src/transfer/plan'
import { audioClip } from '../src/domain'
import { testSession } from '../scripts/engine-fixtures'
import { VocalKernel } from '../src/vocal/dsp/kernel'
import { pitchMask, toneScales } from '../src/vocal/settings'
import { payload, boundedModule, extractModule } from '../src/webclap/bundle'
import { Library, type DeviceInfo, type Event } from '../src/webclap/device'
import { vocalModule } from '../src/webclap/vocal-built'
import { checked, sequence, print, canMute, type Stage } from '../src/webclap/project'
import { execute, type Input, type Loaded, type Rendered } from '../src/webclap/run'
import { validateWebClap, type WebClapPrint } from '../src/webclap/state'

const key = 'io.github.0o120.mixelry.vocal-tune'
const plan = boundedModule(vocalModule)
const program = { 1: 100, 2: 0, 3: 0, 4: 100, 5: 75, 6: 100, 7: 9, 8: 1 }
const noop = () => {}
function tone(rate: number, length: number) {
  return Float32Array.from({ length }, (_, i) => 0.18 * Math.sin((2 * Math.PI * 230 * i) / rate))
}
function renderInput(frames = 48000, tail = 0): Input {
  return {
    frames,
    start: 1023,
    tempo: [{ tick: 0, bpm: 120 }],
    audio: [tone(RATE, frames)],
    tail,
    events: [],
  }
}
function tar(entries: [string, Uint8Array, number?][]) {
  const files: Buffer[] = []
  for (const [path, data, kind = 48] of entries) {
    const header = Buffer.alloc(512)
    header.write(path)
    header[156] = kind
    header.write(data.length.toString(8).padStart(11, '0'), 124)
    header.fill(32, 148, 156)
    const sum = header.reduce((a, x) => a + x, 0)
    header.write(sum.toString(8).padStart(6, '0') + '\0 ', 148)
    files.push(header, Buffer.from(data), Buffer.alloc((512 - (data.length % 512)) % 512))
  }
  return Buffer.concat([...files, Buffer.alloc(1024)])
}
test('Standalone WCLAP initialization, multiple distinct instances, state, text values and orderly teardown', () => {
  const lib = new Library(plan)
  assert.equal(WebAssembly.Module.imports(plan.module).length, 0)
  assert.equal(lib.catalog[0].id, key)
  assert.throws(() => lib.open('wrong'), /Choose a plug-in/)
  const a = lib.open(key),
    b = lib.open(key)
  const first = a.configure(48000, program),
    second = b.configure(96000)
  assert.equal(first.latency, 768)
  assert.equal(second.latency, 1536)
  assert.equal(first.params.length, 22)
  assert.deepEqual(
    first.params.slice(0, 3).map((p) => p.formatted),
    ['100%', '0 ms', '0%'],
  )
  assert.equal(second.params[0].value, 85)
  assert.equal(a.get(7), 9)
  assert.equal(a.format(8, 1), 'Major')
  assert.equal(a.format(2, 99.55), '99.55 ms')
  assert.equal(a.format(1, 999), '100%')
  const state = a.save()
  assert.equal(state.length, 184)
  assert.equal(b.get(7), 0)
  a.close()
  b.close()
  const c = lib.open(key)
  const restored = c.configure(44100, {}, state)
  assert.equal(restored.latency, 706)
  assert.equal(c.get(7), 9)
  assert.deepEqual(c.save(), state)
  c.close()
  for (const bad of [
    state.slice(0, 50),
    new Uint8Array(184),
    new Uint8Array(184).fill(255),
    new Uint8Array(),
  ]) {
    const v = lib.open(key)
    assert.throws(() => v.configure(48000, {}, bad))
    assert.equal(v.get(7), 0)
    v.close()
  }
  const bad = state.slice()
  new DataView(bad.buffer).setFloat64(8, NaN, true)
  const v = lib.open(key)
  assert.throws(() => v.configure(48000, {}, bad))
  assert.equal(v.get(1), 85)
  v.close()
  lib.close()
})
test('Standalone output is bit-identical to the shared processor at all tuning scales and host rates', () => {
  for (const rate of [32000, 44100, 48000, 64000, 88200, 96000]) {
    const lib = new Library(plan)
    const length = Math.round(0.3 * rate)
    for (const [index, s] of toneScales.entries()) {
      const plug = lib.open(key)
      const root = (index * 7 + 1) % 12
      const settings = { ...program, 7: root, 8: index }
      plug.configure(rate, settings)
      const a = tone(rate, length),
        b = Float32Array.from(a, (x) => -x)
      const src = [a, b]
      const buffer = [new Float32Array(a.length), new Float32Array(b.length)]
      plug.start()
      for (let at = 0; at < length; at += 311) plug.process(Math.min(311, length - at), src, buffer, at)
      plug.stop()
      plug.close()
      const kernel = new VocalKernel(rate)
      kernel.process(a, b, a.length, pitchMask(root, s.steps), 1, 0, 0, 1, 0.75, 65, 1050, 1)
      const mismatch = a.findIndex((x, i) => x !== buffer[0][i] || b[i] !== buffer[1][i])
      assert.equal(mismatch, -1, rate + ' ' + s.name + ' at sample ' + mismatch)
    }
    lib.close()
  }
})
test('Time-stamped parameter events honor sub-block boundaries, bypass and tail alignment', async () => {
  const file = new Blob([vocalModule]),
    input = renderInput(50123, 2497)
  input.events = [
    { frame: 13201, param: 10, value: 1 },
    { frame: 27777, param: 10, value: 0 },
  ]
  const printed = (await execute(
    { file, request: { op: 'render', id: key, params: program, input } },
    noop,
  )) as Rendered
  const dry = input.audio[0],
    left = printed.pcm.channels[0]
  assert.equal(left.length, 52620)
  assert.equal(printed.gainDb, 0)
  assert.equal(printed.latency, 768)
  const k = new VocalKernel(48000)
  const direct = new Float32Array(left.length + k.latency)
  direct.set(dry)
  const right = direct.slice()
  for (const [start, end, wet] of [
    [0, 13201, 1],
    [13201, 27777, 0],
    [27777, direct.length, 1],
  ]) {
    k.process(
      direct.subarray(start, end),
      right.subarray(start, end),
      end - start,
      pitchMask(9, toneScales[1].steps),
      1,
      0,
      0,
      1,
      0.75,
      65,
      1050,
      wet,
    )
  }
  assert.equal(
    left.findIndex((x, i) => x !== direct[i + k.latency]),
    -1,
  )
  assert.equal(
    left.slice(15000, 26000).findIndex((x, i) => x !== dry[i + 15000]),
    -1,
  )
  assert.ok(left.subarray(-800).every((v) => v === 0))
})
test('Only a single bounded module is extracted. Archive sidecar scripts never run and checksum, path, links and size are checked', async () => {
  const data = tar([
    ['A.wclap/ui.html', new TextEncoder().encode('<b>Ignored</b>')],
    ['A.wclap/module.wasm', vocalModule],
  ])
  assert.equal(Buffer.compare(await payload(gzipSync(data)), vocalModule), 0)
  const result = (await execute(
    { file: new Blob([gzipSync(data)]), request: { op: 'scan' } },
    noop,
  )) as Loaded
  assert.equal(result.catalog.length, 1)
  assert.match(result.hash, /^[a-f0-9]{64}$/)
  const corrupt = data.slice()
  corrupt[10] ^= 1
  assert.throws(() => extractModule(corrupt), /Damaged/)
  assert.throws(() => extractModule(tar([['../module.wasm', vocalModule]])), /Unsafe/)
  assert.throws(() => extractModule(tar([['module.wasm', vocalModule, 50]])), /files and directories/)
  assert.throws(
    () =>
      extractModule(
        tar([
          ['module.wasm', vocalModule],
          ['nested/module.wasm', vocalModule],
        ]),
      ),
    /one module/,
  )
  assert.throws(() => extractModule(tar([['other.wasm', vocalModule]])), /no module/)
  assert.throws(() => boundedModule(vocalModule.slice(0, 55)), /Truncated/)
  assert.throws(
    () => boundedModule(Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0, 5, 4, 1, 0, 128, 9)),
    /initial memory/,
  )
  await assert.rejects(payload(Uint8Array.of(77, 90, 0, 0, 0, 0, 0, 0, 0)), /native/)
  await assert.rejects(payload(new Uint8Array(32 * 1024 ** 2 + 1)), /32 MiB/)
})
test('A print stores numeric settings, preserves the source and rejects unsafe settings, locked mutes and stale renders', async () => {
  const file = new Blob([vocalModule]),
    input = renderInput()
  const info = (await execute({ file, request: { op: 'describe', id: key, params: {} } }, noop)) as DeviceInfo
  const { song, track, clip } = testSession(48000)
  const params = checked(info, program),
    ramp = checked(info, { 1: 70 }, true)
  const recipe: WebClapPrint = {
    version: 1,
    name: 'Device',
    plugin: key,
    digest: '5'.repeat(64),
    params,
    ramp,
    source: clip.id,
    tail: 0,
  }
  for (const invalid of [
    { version: 2 },
    { params: { '01': 0 } },
    { ramp: { '0': NaN } },
    { tail: 11 },
    { url: 'unavailable' },
    { state: new Uint8Array() },
    { digest: 'invalid' },
  ]) {
    assert.throws(() => validateWebClap({ ...recipe, ...invalid } as WebClapPrint))
  }
  assert.throws(() => checked(info, { 1: 333 }))
  assert.throws(() => checked(info, { 8: 3.2 }))
  assert.throws(() => checked(info, { 0: 1 }))
  input.events = sequence(song, clip, info, params, ramp)
  assert.deepEqual(input.events.at(-1), { frame: 47999, param: 1, value: 70 })
  assert.ok(input.events.length > 200)
  const rendered = (await execute(
    { file, request: { op: 'render', id: key, input, params } },
    noop,
  )) as Rendered
  const item = { clip, track },
    stage: Stage = { recipe, item, rendered }
  const asset = {
    id: 'print',
    name: 'Pitch.wav',
    codec: 'wav',
    rate: 48000,
    frames: 48000,
    size: 384096,
    channels: 2,
  }
  assert.ok(canMute(song, item))
  assert.throws(() =>
    update(song, (s) => {
      s.tracks[0].locked = true
      print(s, stage, asset, true)
    }),
  )
  assert.throws(() => update(song, (s) => print(s, stage, { ...asset, frames: 99 }, true)))
  const next = update(song, (s) => print(s, stage, asset, true))
  assert.equal(clip.muted, undefined)
  assert.equal(next.tracks[0].clips[0].muted, true)
  const result = next.tracks[1].clips[0]
  assert.ok(result.kind === 'audio')
  assert.deepEqual(result.webclap, recipe)
  assert.equal(result.start, clip.start)
  assert.equal(result.assetId, asset.id)
})
test('Clip-relative note times respect tempo, channel, release velocity, probability and event ordering', () => {
  const song = songTemplate(),
    t = newTrack('instrument', 'Source')
  song.tempo = [
    { tick: 0, bpm: 120 },
    { tick: 1920, bpm: 60 },
  ]
  const c = midiClip(song, 24000, 'Input', 2)
  c.notes = [
    { id: 'm1', tick: 0, pitch: 62, velocity: 127, duration: 960, channel: 1, releaseVelocity: 12 },
    { id: 'm2', tick: 960, pitch: 62, velocity: 90, duration: 960, channel: 1 },
    { id: 'm3', tick: 900, pitch: 71, velocity: 80, duration: 20, probability: 0 },
  ]
  c.controllers = [{ tick: 0, cc: 1, channel: 1, value: 24 }]
  t.clips = [c]
  song.tracks = [t]
  const events = sequence(song, c, { notes: 'midi' } as DeviceInfo, {}, {})
  assert.deepEqual(
    events.map((e) => e.frame),
    [0, 0, 24000, 24000, 72000],
  )
  assert.deepEqual(events[0], { frame: 0, midi: [177, 1, 24] })
  assert.ok('on' in events[2] && !events[2].on && events[2].velocity === 12 / 127)
  assert.ok('on' in events[3] && events[3].on)
})
const independentlyBuilt = [
  ['basics.wclap.tar.gz', '79fff879aca3aff7042344fff1ae905230a63e7bc30a2faac8cea72b640ff9a2'],
  ['example-plugins.wclap.tar.gz', '0d783de56bd311a84c05976b60c04100a4d1f630d37ff15ae7313ec51c8798ac'],
  ['example.wclap.wasm', 'f6dd0cd7901ace23907a39a889fe7f21101b97dbb9625d6216be0465a965c2c1'],
]
const external = process.env.MX_WEBCLAP_SAMPLES
if (external)
  test('Independent WebCLAP gallery files · eight effects, two synths and two intentionally declined note-only devices', async () => {
    const metrics = []
    let synths = 0,
      effects = 0,
      skips = 0
    for (const [name, hash] of independentlyBuilt) {
      const bytes: Buffer = readFileSync(join(external, name))
      assert.equal(createHash('sha256').update(bytes).digest('hex'), hash)
      const file = new Blob([new Uint8Array(bytes)])
      const catalog = (await execute({ file, request: { op: 'scan' } }, noop)) as Loaded
      for (const item of catalog.catalog) {
        const { id } = item
        if (item.name.includes('Keyboard') || item.name.includes('Note Plugin')) {
          await assert.rejects(
            execute({ file, request: { op: 'describe', id, params: {} } }, noop),
            /no audio/,
          )
          skips++
          continue
        }
        const params = {}
        const info = (await execute({ file, request: { op: 'describe', id, params } }, noop)) as DeviceInfo
        const input = renderInput()
        if (info.notes) {
          input.audio = []
          input.events = [
            { frame: 6149, on: true, note: 0, pitch: 69, channel: 0, velocity: 1 },
            { frame: 32543, on: false, note: 0, pitch: 69, channel: 0, velocity: 0 },
          ] satisfies Event[]
          synths++
        } else effects++
        const result = (await execute(
          { file, request: { op: 'render', id, input, params } },
          noop,
        )) as Rendered
        assert.ok(result.peak > 0.0001 && result.peak <= 16, item.name)
        assert.equal(result.pcm.channels[0].length, 48000)
        if (info.notes) {
          const n = result.pcm.channels[0].findIndex((x) => Math.abs(x) > 0.0001)
          assert.ok(n >= 6149 && n < 6250, item.name + ' first sample ' + n)
        }
        if (info.state && info.params.length) {
          const state = (await execute({ file, request: { op: 'save', id, params } }, noop)) as Uint8Array
          const restored = (await execute(
            { file, request: { op: 'describe', id, params, state } },
            noop,
          )) as DeviceInfo
          for (const [i, p] of restored.params.entries())
            assert.ok(Math.abs(p.value - info.params[i].value) < 0.0001, p.name)
        }
        metrics.push({
          name: item.name,
          ms: Math.round(result.spent * 10) / 10,
          peak: result.peak,
          latency: info.latency,
        })
      }
    }
    console.log(metrics)
    assert.deepEqual([effects, synths, skips], [8, 2, 2])
  })

test('moving WebCLAP tracks into another project preserves the dry link only if its source was included', () => {
  const dry = {
    id: 'a'.repeat(64),
    name: 'Audio.wav',
    codec: 'wav',
    rate: 48000,
    size: 384000,
    frames: 48000,
    channels: 2,
  }
  const wet = { ...dry, id: 'b'.repeat(64), name: 'Print.wav' }
  const song = songTemplate()
  const original = audioClip(dry)
  const printed = audioClip(wet)
  printed.webclap = {
    version: 1,
    source: original.id,
    plugin: key,
    name: 'Vocal tune',
    digest: '6'.repeat(64),
    params: program,
    ramp: {},
    tail: 0,
  }
  const source = newTrack('audio', 'Original')
  const target = newTrack('audio', 'Print')
  target.clips = [printed]
  source.clips = [original]
  song.tracks = [target, source]
  const destination = songTemplate()
  destination.tracks.push({ ...newTrack('audio', 'Old copy'), clips: [structuredClone(original)] })
  for (const selections of [[target, source], [target]]) {
    const output = planTransfer(
      destination,
      { [dry.id]: dry },
      song,
      { [dry.id]: dry, [wet.id]: wet },
      {
        parts: complete,
        picks: new Map(selections.map((t) => [t.id, ''])),
        placement: { basis: 'seconds', offset: 130 },
        contributors: true,
      },
    ).song
    const print = output.tracks.find((t) => t.name === 'Print')!.clips[0]
    assert.ok(print.kind === 'audio' && print.webclap)
    const linked = print.webclap.source
    assert.notEqual(linked, original.id)
    const copied = output.tracks.find((t) => t.name === 'Original')
    if (copied) assert.equal(linked, copied.clips[0].id)
    else assert.ok(!output.tracks.some((t) => t.clips.some((c) => c.id === linked)))
    assert.equal(printed.webclap?.source, original.id)
  }
})
