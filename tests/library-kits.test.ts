import { strict as assert } from 'node:assert'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { drumPads } from '../src/engine/instruments'
import { Spectrum } from '../src/analysis/fft'
import { midiClip, newTrack, songTemplate, update } from '../src/domain'
import { RATE, type MediaFile, type Job } from '../src/model'
import { bankIds, isDrumKit, padPitches } from '../src/library/drum-map'
import {
  banks,
  hitFor,
  layerBreak,
  packFor,
  padSampler,
  sampleCount,
  totalHits,
  type Hit,
} from '../src/library/banks'
import { assembleKit, type HitRenderer } from '../src/library/build-kit'
import { synthesizeFile } from '../src/library/kit-pcm'
import { legacyPlan, recipeFor } from '../src/library/banks'
import type { KitKey } from '../src/library/drum-map'
import { kitDigests } from './library-kit-fixture'
import { applyKit } from '../src/library/install-bank'
import { catalogAssets, removeKit } from '../src/library/catalog'
import { decodeFile } from '../src/media/decode'
import { renderFile } from '../src/media/render'
import { ProgramMeter } from '../src/media/meter'
import { exportPack, importPack } from '../src/media/packs/archive'

const studio: HitRenderer = async (_recipe, pad, _strike, _index, job) => {
  const { blob } = await renderFile(legacyPlan(pad), {}, { format: 'wav', bits: 32 }, job)
  return decodeFile(blob, pad.name + '.wav', job)
}
const buildKit = (key: KitKey, job?: Job, ready?: (hit: Hit) => void) =>
  assembleKit(recipeFor(key), key === 'studio' ? studio : synthesizeFile, job, ready)

function signature(hits: Hit[]) {
  return createHash('sha256')
    .update(hits.map((h) => h.file.asset.id).join(''))
    .digest('hex')
}
function pcmSignature(file: MediaFile) {
  const hash = createHash('sha256')
  for (const plane of file.pcm.channels)
    hash.update(new Uint8Array(plane.buffer, plane.byteOffset, plane.byteLength))
  return hash.digest('hex')
}
function centroid(samples: Float32Array) {
  const fft = new Spectrum(2048)
  const power = new Float64Array(1025)
  for (let i = 0; i < Math.min(7200, samples.length - 2048); i += 1024) {
    fft.transform(samples, i)
    fft.addPower(power)
  }
  return power.reduce((n, x, i) => n + (x * i * RATE) / 2048, 0) / power.reduce((n, x) => n + x, 0)
}
function similarity(a: Float32Array, b: Float32Array) {
  let x = 0,
    y = 0,
    z = 0
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    x += a[i] * a[i]
    y += b[i] * b[i]
    z += a[i] * b[i]
  }
  return z / Math.sqrt(x * y)
}

test('Studio hits retain all original byte identities and drum pad order', async () => {
  const old = await buildKit('studio')
  assert.equal(old.hits.length, 16)
  assert.equal(old.bytes, 6574976)
  assert.deepEqual(
    old.hits.map((h) => h.pitch),
    padPitches,
  )
  assert.deepEqual(
    drumPads.map((p) => p.pitch),
    padPitches,
  )
  // The digest covers all sixteen concatenated source SHA-256 identifiers,
  // captured from the original Studio hits recipe before adding the browser.
  assert.equal(signature(old.hits), kitDigests['Studio hits'])
  assert.ok(old.hits.every((hit) => hit.file.asset.bits === 32 && hit.file.asset.channels === 2))
  assert.ok(isDrumKit(padSampler(old)))
  const sampler = padSampler(old)
  sampler.zones!.pop()
  assert.equal(isDrumKit(sampler), false)
  assert.equal(isDrumKit({ type: 'sampler', params: {} }), false)
})

test('kit preparation is cancellable without publishing a partial sampler or project', async () => {
  const controller = new AbortController()
  const before = songTemplate()
  let count = 0
  await assert.rejects(
    buildKit('circuit', { signal: controller.signal }, () => {
      if (++count === 2) controller.abort()
    }),
    { name: 'AbortError' },
  )
  assert.equal(count, 2)
  assert.equal(before.collection, undefined)
  assert.equal(before.tracks.length, 0)
  await assert.rejects(buildKit('close', { signal: AbortSignal.abort() }), { name: 'AbortError' })
})

test('map and remove specific percussion collections without disturbing user tags, used sounds or other banks', async () => {
  const soft = await buildKit('brush')
  const direct = await buildKit('close')
  const media = [...soft.hits, ...direct.hits].map((hit) => hit.file)
  const assets = Object.fromEntries(media.map((f) => [f.asset.id, f.asset]))
  const project = { assets }
  const song = songTemplate()
  applyKit(song, soft, undefined, soft.hits[3])
  assert.equal(song.tracks.length, 0)
  assert.equal(song.collection!.length, 1)
  song.collection![0].tags = ['Private grouping']
  applyKit(song, soft)
  applyKit(song, soft)
  assert.equal(song.collection!.length, 32)
  assert.deepEqual(song.collection![0].tags, ['Private grouping'])
  applyKit(song, direct, 1373)
  assert.equal(song.collection!.length, 64)
  const track = song.tracks[0]
  assert.equal(track.clips[0].start, 1373)
  assert.equal(track.clips[0].kind, 'midi')
  assert.equal(track.clips[0].notes.length, 0)
  assert.ok(isDrumKit(track.instrument))
  assert.equal(track.instrument!.params.oneShot, 1)
  const next = update(song, (s) => removeKit(s, assets, bankIds.brush))
  assert.equal(next.collection!.length, 32)
  assert.equal(catalogAssets({ project, song: next }).length, 32)
  assert.equal(catalogAssets({ project, song: next }, true).length, 64)
  const removed = update(next, (s) => removeKit(s, assets, bankIds.close))
  assert.equal(removed.collection!.length, 0)
  assert.equal(catalogAssets({ project, song: removed }).length, 32)
  assert.equal(song.collection!.length, 64)
  assert.throws(() => removeKit(song, assets, 'unrelated'), /bundled/)
})

test('velocity split, linked hats and one-shot tails survive exported pack round trip', async () => {
  const bank = await buildKit('arena')
  const data = await exportPack(packFor(bank))
  const restored = await importPack({ name: 'Arena.mxpack', path: 'Arena.mxpack', blob: data })
  assert.equal(restored.files.length, 32)
  assert.deepEqual(restored.instrument, padSampler(bank))
  assert.ok(isDrumKit(restored.instrument))
  assert.ok(restored.credit.origin.includes(bankIds.arena))
  for (const pad of drumPads) {
    const zones = restored.instrument.zones!.filter((zone) => zone.low === pad.pitch)
    assert.equal(zones.length, 2)
    assert.deepEqual(
      zones.map((zone) => [zone.minVelocity, zone.maxVelocity]),
      [
        [1, layerBreak],
        [layerBreak + 1, 127],
      ],
    )
    assert.ok(zones.every((z) => z.group === ([42, 44, 46].includes(pad.pitch) ? 1 : undefined)))
    assert.ok(zones.every((z) => z.loopStart === undefined && z.loopEnd === undefined))
  }
  const sources = Object.fromEntries(restored.files.map((f) => [f.asset.id, f.pcm]))
  for (const velocity of [layerBreak, layerBreak + 1]) {
    const pitch = 49
    const target = hitFor(bank, pitch, velocity)!.file.pcm
    const song = songTemplate()
    const track = newTrack('instrument', 'Single test strike')
    track.instrument = restored.instrument
    const clip = midiClip(song, 0, 'Release probe')
    clip.length = 2400
    clip.lengthTicks = 96
    clip.notes.push({ id: 'press', pitch, velocity, tick: 95, duration: 1 })
    track.clips.push(clip)
    song.tracks.push(track)
    const { blob } = await renderFile(song, sources, { format: 'wav', bits: 32, tail: true })
    const { pcm } = await decodeFile(blob, 'answer.wav')
    const start = 2375
    assert.ok(pcm.channels[0].length >= start + target.channels[0].length)
    let peak = 0
    for (let c = 0; c < 2; c++)
      for (let i = 0; i < pcm.channels[c].length; i++) {
        const expected = (((target.channels[c][i - start] ?? 0) * velocity) / 127) * 10 ** (-3 / 20)
        peak = Math.max(peak, Math.abs(expected - pcm.channels[c][i]))
      }
    assert.ok(peak < 4e-8, 'Single strike peak error ' + peak)
  }
})

if (process.env.MX_KIT_AUDIT === '1')
  test('all generated bank signals have unique audio, velocity contrast, headroom, click-safe endpoints and bounded size', async (t) => {
    const pcmIds = new Set<string>()
    const files = new Set<string>()
    let bytes = 0,
      pcmBytes = 0,
      worstPeak = -Infinity,
      maxDc = 0,
      maxCorr = 0,
      minStereo = 1
    const centroids = new Map<string, number>()
    for (const { key, name } of banks) {
      const begin = performance.now()
      const bank = await buildKit(key)
      const ms = Math.round(performance.now() - begin)
      t.diagnostic([key, signature(bank.hits), bank.bytes + ' bytes', ms + ' ms'].join(' · '))
      assert.equal(bank.hits.length, sampleCount(key))
      assert.equal(signature(bank.hits), kitDigests[name])
      assert.ok(bank.bytes + bank.pcmBytes <= 32 * 1024 ** 2)
      bytes += bank.bytes
      pcmBytes += bank.pcmBytes
      for (const hit of bank.hits) {
        files.add(hit.file.asset.id)
        pcmIds.add(pcmSignature(hit.file))
        assert.equal(hit.file.asset.metadata?.mixelryKit, bankIds[key])
        assert.equal(hit.file.pcm.rate, 48000)
        assert.equal(hit.file.asset.frames, hit.file.pcm.channels[0].length)
        assert.ok(hit.tags.includes('One-shot') && hit.tags.includes(hit.strike))
        if (key === 'studio') continue
        assert.equal(hit.file.asset.bits, 24)
        const [l, r = l] = hit.file.pcm.channels
        const meter = new ProgramMeter(48000, 2)
        meter.add(l, r, l.length)
        const report = meter.finish(0)
        worstPeak = Math.max(worstPeak, report.truePeakDb)
        minStereo = Math.min(minStereo, report.correlation)
        assert.ok(report.rmsDb > -55)
        for (const ch of hit.file.pcm.channels) {
          assert.equal(ch[0], 0)
          assert.equal(ch.at(-1), 0)
          assert.ok(ch.every((v) => Number.isFinite(v) && Math.abs(v) < 1))
          const dc = Math.abs(ch.reduce((a, b) => a + b, 0) / ch.length)
          maxDc = Math.max(maxDc, dc)
          assert.ok(ch.subarray(-64).every((v) => Math.abs(v) < 0.00004))
        }
      }
      if (key !== 'studio') {
        for (const pitch of padPitches) {
          const soft = hitFor(bank, pitch, 1)!,
            firm = hitFor(bank, pitch, 127)!
          const a = soft.file.pcm.channels[0],
            b = firm.file.pcm.channels[0]
          const corr = Math.abs(similarity(a, b))
          maxCorr = Math.max(corr, maxCorr)
          assert.ok(corr < 0.72, key + ' ' + pitch + ' layers are too similar')
          assert.ok(firm.peak > soft.peak)
          if (pitch === 38) {
            assert.ok(centroid(b) > centroid(a))
            centroids.set(key, centroid(b))
          }
        }
      }
    }
    assert.equal(totalHits, 240)
    assert.equal(files.size, totalHits)
    assert.equal(pcmIds.size, totalHits)
    assert.ok(bytes < 40 * 1024 ** 2)
    assert.ok(worstPeak < -4)
    assert.ok(maxDc < 1e-7)
    assert.ok(minStereo > 0.35)
    assert.ok(centroids.get('close')! > 3 * centroids.get('sub')!)
    assert.ok(centroids.get('brush')! > 4 * centroids.get('wood')!)
    t.diagnostic(JSON.stringify({ bytes, pcmBytes, worstPeak, maxDc, maxCorr, minStereo }))
  })
