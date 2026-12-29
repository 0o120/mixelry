import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { effectDigest, parameters, readDevice, readKit, runtimeSize, maxPasses } from '../src/vst3/kit'
import { readCatalog, encodeAudio, checkOutput, display, type JobRequest } from '../src/vst3/packets'
import { validateWebClap } from '../src/webclap/state'
import { audioClip, newProject, newTrack, songTemplate } from '../src/domain'
import { validateProject } from '../src/storage/validate'

const testCatalog = () =>
  new TextEncoder().encode(
    parameters
      .map((id, i) => {
        const continuous = [0, 1, 3, 8].includes(i)
        const values = Array.from({ length: continuous ? 101 : 2 }, (_, n) =>
          continuous ? String(n) : n ? 'On' : 'Off',
        )
        return [
          id,
          continuous ? 0 : 1,
          [37 / 73, 0.5, 0, 0.5, 0, 0, 0, 0, Math.sqrt(100 / 480)][i] || 0,
          'Control ' + i,
          ...values,
        ].join('\t')
      })
      .join('\n') + '\n',
  )

test('Win64 lab rejects unrelated files before creating an emulated machine', async () => {
  await assert.rejects(readDevice(new Blob(['not a plug-in'])), /Open Utility/)
  await assert.rejects(readDevice(new Blob([new Uint8Array(6220020)])), /Open Utility/)
  await assert.rejects(readKit(new Blob(['wrong'])), /matching/)
  const bytes = testCatalog()
  assert.throws(() => readCatalog(bytes.slice(0, 30)), /controls/)
  const different = bytes.slice()
  different[0] = 57
  assert.throws(() => readCatalog(different), /unexpected control layout/i)
})
test('Windows x64 host packet has a stable device order and converts dB, width, bass frequency and toggles', () => {
  const info = readCatalog(testCatalog())
  assert.deepEqual(
    info.params.map((p) => p.initial),
    [0, 0, 0, 100, 0, 0, 0, 0, 120, 0, 0, 0, 0],
  )
  assert.equal(display(info.params[0], -37), '−∞ dB')
  assert.equal(display(info.params[1], 0), 'Center')
  assert.equal(display(info.params[4], 1), 'On')
  const n = 1985
  const request: JobRequest = {
    op: 'render',
    serial: 2,
    audio: [new Float32Array(n).fill(0.5), new Float32Array(n).fill(-0.25)],
    values: { 3165055: -6, 870520734: 1 },
    ramp: { 3165055: 0 },
  }
  const a = encodeAudio(request, info)
  const view = new DataView(a.buffer)
  assert.equal(view.getUint32(0, true), 0x31584d56)
  assert.equal(view.getUint32(4, true), 2)
  assert.equal(view.getUint32(8, true), n)
  assert.equal(view.getUint32(12, true), 13)
  assert.equal(view.getFloat64(24, true), 31 / 73)
  assert.equal(view.getFloat64(32, true), 37 / 73)
  assert.equal(view.getFloat64(24 + 4 * 24, true), 1)
  assert.equal(view.getFloat64(24 + 8 * 24, true), Math.sqrt(100 / 480))
  const payload = 16 + 13 * 24
  assert.equal(view.getFloat32(payload, true), 0.5)
  assert.equal(view.getFloat32(payload + 4 * n, true), -0.25)
  for (const serial of [-1, 0, 1.5, maxPasses + 1])
    assert.throws(() => encodeAudio({ ...request, serial }, info))
  for (const step of [NaN, Infinity, 1.5, -1])
    assert.throws(() => encodeAudio({ ...request, values: { 870520734: step } }, info))
  request.audio[1][7] = NaN
  assert.throws(() => encodeAudio(request, info), /gain/)
})
test('Offline guest output requires an exact sequence, finite stereo and complete length before preview or saving', () => {
  const frames = 513,
    bytes = new Uint8Array(16 + frames * 8)
  const fields = new Uint32Array(bytes.buffer, 0, 4)
  fields.set([0x31584d56, 12, frames, 13])
  const audio = new Float32Array(bytes.buffer, 16)
  audio[0] = 2
  audio[frames + 1] = -0.75
  const result = checkOutput(bytes, frames, 12, 200)
  assert.equal(result.gainDb, -7.1)
  assert.equal(result.pcm.channels[1][1], -0.75)
  assert.equal(result.pcm.channels[0].length, frames)
  assert.throws(() => checkOutput(bytes, frames - 1, 12, 0))
  assert.throws(() => checkOutput(bytes, frames, 11, 0))
  fields[0] = 1
  assert.throws(() => checkOutput(bytes, frames, 12, 0))
  fields[0] = 0x31584d56
  for (const v of [17, Infinity, NaN]) {
    audio[0] = v
    assert.throws(() => checkOutput(bytes, frames, 12, 0), /output/)
  }
  assert.equal(result.pcm.channels[0][0], 2)
})
test('VST3 prints store numeric settings only, and the project reader validates the single active recipe', () => {
  const asset = {
    id: 'a'.repeat(64),
    name: 'Print.wav',
    codec: 'wav',
    rate: 48000,
    size: 384044,
    frames: 48000,
    channels: 2,
  }
  const s = songTemplate()
  const t = newTrack('audio', 'Print')
  const c = audioClip(asset)
  c.vstPrint = {
    version: 1,
    plugin: 'open-utility-win64-050',
    digest: effectDigest,
    name: 'Open Utility',
    params: { 3165055: -6 },
    ramp: {},
    tail: 0,
    source: 'source',
  }
  t.clips = [c]
  s.tracks = [t]
  const p = newProject(s)
  p.assets[asset.id] = asset
  validateProject(p)
  c.webclap = c.vstPrint
  assert.throws(() => validateProject(p), /one processor print/)
  delete c.webclap
  assert.throws(() => validateWebClap(Object.assign({}, c.vstPrint, { module: 'malformed' })))
})
const kit = process.env.MX_VST3_KIT,
  plugin = process.env.MX_VST3_OPEN_UTILITY
if (kit && plugin)
  test('Approved local guest kit and external ZIP retain exact reviewed bytes, independent of filename', async () => {
    const device = await readDevice(new Blob([new Uint8Array(readFileSync(plugin))]))
    assert.equal(device.length, 7137280)
    const bytes = new Uint8Array(readFileSync(kit))
    assert.equal(bytes.length, runtimeSize)
    const parts = await readKit(new Blob([bytes]))
    assert.equal(parts.length, 6)
    assert.deepEqual(Array.from(new Uint8Array(parts[1]).slice(0, 4)), [0, 97, 115, 109])
    bytes[65536] ^= 1
    await assert.rejects(readKit(new Blob([bytes])), /does not match/)
  })
