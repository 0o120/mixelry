import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHash } from 'node:crypto'
import { fx, head, midiClip, newProject, newTrack, songTemplate, update } from '../src/domain'
import { makeInstrument, instrumentPresets } from '../src/engine/instruments'
import { effectSpecs } from '../src/engine/effect-core'
import { mixerMoves, sameRenderState } from '../src/engine/edits'
import { gain, envelope } from '../src/engine/math'
import { expandMidiRoutes } from '../src/engine/midi-route'
import { ModulationMatrix } from '../src/engine/modulation'
import { Renderer } from '../src/engine/render'
import { estimateResources } from '../src/engine/resources'
import { TempoMap } from '../src/engine/time'
import { VoiceBank } from '../src/engine/voices'
import { recordingWave } from '../src/media/pcm'
import type { Asset, MediaFile, MidiClip, PCM, Song, Sources, Track } from '../src/model'
import { packProject, unpackProject } from '../src/storage'
import { validateProject } from '../src/storage/validate'
import { addInput, describePatch, graph, instantiate, samples, type Patch } from '../src/patch/graph'
import { dependencies, locatePatch, readPatch, savePatch } from '../src/patch/file'
import { stagePatch } from '../src/patch/install'
import { validatePatch } from '../src/patch/validate'

async function sample(side: number): Promise<MediaFile> {
  const pcm: PCM = { rate: 48000, channels: [new Float32Array(16000), new Float32Array(16000)] }
  for (let i = 0; i < 16000; i++) pcm.channels[side][i] = 0.33 * Math.sin(i * 0.0519 * (side + 1))
  const blob = recordingWave(pcm)
  const id = createHash('sha256')
    .update(new Uint8Array(await blob.arrayBuffer()))
    .digest('hex')
  const asset: Asset = {
    id,
    name: 'Probe-' + side + '.wav',
    frames: 16000,
    rate: 48000,
    channels: 2,
    size: blob.size,
    codec: 'WAV',
    bits: 32,
  }
  return { asset, blob, pcm }
}
async function fixture() {
  const files = await Promise.all([sample(0), sample(1)])
  const sources: Sources = Object.fromEntries(files.map((f) => [f.asset.id, f.pcm]))
  const blobs = new Map(files.map((f) => [f.asset.id, f.blob]))
  const assets = Object.fromEntries(files.map((f) => [f.asset.id, f.asset]))
  const song = songTemplate('Do not package this session')
  const t = newTrack('instrument', 'Probe')
  t.notes = 'private track comment'
  t.instrument = makeInstrument('sampler')
  t.instrument.zones = files.map((f, i) => {
    const pitch = i ? 69 : 36
    return { root: pitch, low: pitch, high: pitch, assetId: f.asset.id }
  })
  const c = midiClip(song, 0, 'private clip')
  c.notes = [36, 69].map((pitch) => ({
    pitch,
    tick: 0,
    duration: 720,
    velocity: 114,
    channel: 2,
    id: 'note-' + pitch,
  }))
  c.controllers = [{ tick: 80, cc: 128 + 36, value: 127, channel: 2 }]
  t.clips = [c]
  song.tracks = [t]
  return { files, song, t, c, sources, blobs, assets }
}
function render(song: Song, sources: Sources, frames = 12000) {
  const left = new Float32Array(frames),
    right = new Float32Array(frames)
  new Renderer(song, sources).render(left, right)
  return { left, right }
}
async function composed() {
  const f = await fixture()
  const { t, song } = f
  const bus = newTrack('return', 'AUX'),
    key = newTrack('audio', 'Trigger')
  const unrelated = newTrack('instrument', 'Private unrelated channel')
  t.patch = { name: 'Instrument', columns: 3, pressure: { gainDb: -9, brightness: 0.45 } }
  t.instrument!.layers = [makeInstrument('fm')]
  t.instrument!.outputs = { '69': bus.id }
  t.effects = [fx('lowpass'), fx('highpass'), fx('delay'), fx('compressor')]
  t.effects[0].parallel = t.effects[1].parallel = 'source-group'
  t.effects[3].sidechain = key.id
  t.sends = [{ to: bus.id, db: -25, pre: false }]
  t.macros = [
    {
      id: 'old-parameter',
      name: 'Tone',
      value: 0.5,
      targets: [
        { param: 'fx:' + t.effects[0].id + ':freq', amount: 370 },
        { param: 'fx:' + t.effects[2].id + ':wet', amount: 0.3 },
      ],
    },
    {
      id: 'old-send',
      name: 'Space',
      value: 0.25,
      targets: [{ param: 'send:' + bus.id + ':db', amount: 12 }],
    },
  ]
  song.tracks.push(bus, key, unrelated)
  addInput(song, t.id, 0)
  const input = song.tracks[0]
  t.midiInput!.generator = { mode: 'echo', stepTicks: 240, repeats: 2, decay: 0.55 }
  t.automation = [
    {
      param: 'instrument:gainDb',
      points: [{ frame: 20, value: -9, curve: 0 }],
      mod: { source: 'cc', trackId: input.id, cc: 1, depth: 5 },
    },
    { param: 'macro:old-parameter', points: [], lfo: { shape: 'sine', depth: 0.1, periodTicks: 900 } },
    {
      param: 'fx:' + t.effects[2].id + ':feedback',
      points: [],
      mod: { source: 'follower', trackId: key.id, depth: 0.2 },
    },
  ]
  const patch = describePatch(song, f.assets, t.id, 'Voices')
  return { ...f, input, bus, key, patch }
}

test('Per-key poly pressure changes one same-channel held sample while every neighboring sample stays bit-identical', async () => {
  const { song, t, sources, c } = await fixture()
  const neutral = update(song, (s) => {
    ;(s.tracks[0].clips[0] as MidiClip).controllers = []
  })
  const active = update(song, (s) => {
    s.tracks[0].patch = { name: 'Expression', columns: 2, pressure: { gainDb: -12, brightness: 0 } }
  })
  const dry = render(neutral, sources),
    wet = render(active, sources),
    legacy = render(song, sources)
  assert.deepEqual(dry.right, wet.right)
  assert.deepEqual(dry.left.slice(0, 2000), wet.left.slice(0, 2000))
  assert.ok(dry.right.some((n) => Math.abs(n) > 0.1))
  for (let i = 2000; i < 12000; i++) {
    assert.ok(Math.abs(wet.left[i] - dry.left[i] * gain(-12)) < 1e-7)
    assert.ok(Math.abs(legacy.left[i] - dry.left[i] * 1.25) < 1e-7)
  }
  assert.equal(mixerMoves(song, active), undefined)
  assert.equal(sameRenderState(song, active), false)
  assert.equal(
    estimateResources(active, sources).voiceBytes - estimateResources(song, sources).voiceBytes,
    1024,
  )
  assert.equal(c.notes.length, 2)
  const bank = (track: Track) => {
    const voices = new VoiceBank(track, sources, new TempoMap(song.tempo), 48000, 48000)
    voices.note(36, 110, 2)
    voices.note(69, 110, 2)
    return voices
  }
  const left = new Float64Array(128),
    right = new Float64Array(128),
    l2 = new Float64Array(128),
    r2 = new Float64Array(128)
  const a = bank(active.tracks[0]),
    b = bank(t)
  a.control(164, 127, 2)
  a.mix(left, right, 0, 1, 128, true, Infinity)
  b.mix(l2, r2, 0, 1, 128, true, Infinity)
  assert.deepEqual(right, r2)
  for (let i = 0; i < 128; i++) assert.ok(Math.abs(left[i] - l2[i] * gain(-12)) < 1e-10)
})

test('Layered key brightness affects one output only and clearing controllers returns every layer to its neutral response', () => {
  const t = newTrack('instrument', 'Key pressure')
  t.instrument = makeInstrument('keys')
  t.instrument.layers = [makeInstrument('organ')]
  t.instrument.outputs = { '36': 'a', '69': 'b' }
  t.patch = { name: 'Brightness', columns: 2, pressure: { gainDb: 0, brightness: 0.85 } }
  const port = () => ({
    l: new Float64Array(128),
    r: new Float64Array(128),
    muted: false,
    audible: true,
    receivesVoice: false,
  })
  const bank = () => {
    const player = new VoiceBank(t, {}, new TempoMap([{ tick: 0, bpm: 120 }]), 48000, 48000)
    const a = port(),
      b = port()
    player.connect(
      new Map([
        ['a', a],
        ['b', b],
      ]),
    )
    player.note(36, 98, 2)
    player.note(69, 98, 2)
    return { a, b, player }
  }
  const dry = bank(),
    wet = bank()
  for (let i = 0; i < 6; i++) {
    if (i === 1) wet.player.control(164, 127, 2)
    if (i === 4) wet.player.control(121, 0, 2)
    for (const item of [dry, wet]) {
      for (const bus of [item.a, item.b]) {
        bus.l.fill(0)
        bus.r.fill(0)
      }
      item.player.mix(new Float64Array(128), new Float64Array(128), i * 128, 1, 128, true, Infinity)
    }
    assert.ok(wet.b.l.some((v) => v !== 0))
    assert.deepEqual(dry.b, wet.b)
    if (i > 0 && i < 4) assert.notDeepEqual(dry.a.l, wet.a.l)
    else assert.deepEqual(dry.a, wet.a)
  }
})

test('Compound graph transfer remaps all dependencies and controls, preserves sample bytes and omits performances', async () => {
  const { patch, blobs, song, files } = await composed()
  const original = structuredClone(song)
  const file = await savePatch(patch, blobs)
  const restored = await readPatch(file)
  assert.deepEqual(restored.patch, JSON.parse(JSON.stringify(patch)))
  const text = JSON.stringify(restored.patch)
  assert.doesNotMatch(text, /private|do not package|old-parameter|old-send|source-group/i)
  assert.ok(!text.includes(song.tracks[0].id))
  assert.equal(restored.patch.tracks.length, 4)
  assert.ok(restored.patch.tracks.every((t) => !t.clips.length && !t.automation.some((l) => l.points.length)))
  for (const f of files)
    assert.deepEqual(await restored.blobs.get(f.asset.id)!.arrayBuffer(), await f.blob.arrayBuffer())
  const receiver = songTemplate('Receiving project')
  receiver.tracks = [newTrack('audio', 'Voices')]
  const old = structuredClone(receiver)
  const a = instantiate(restored.patch, receiver, 1024)
  const b = instantiate(restored.patch, a.plan, 53000)
  assert.deepEqual(receiver, old)
  assert.deepEqual(song, original)
  assert.equal(a.root.name, 'Voices 2')
  assert.equal(a.root.patch?.columns, 3)
  assert.equal(a.clip.start, 1024)
  assert.equal(a.entry.muted, true)
  assert.equal(a.root.midiInput!.trackId, a.entry.id)
  assert.equal(a.root.midiInput!.generator!.repeats, 2)
  assert.equal(a.root.automation[0].mod!.trackId, a.entry.id)
  assert.equal(a.root.automation[2].mod!.trackId, a.root.effects[3].sidechain)
  assert.equal(a.root.instrument!.outputs!['69'], a.root.sends[0].to)
  assert.equal(a.root.instrument!.layers![0].type, 'fm')
  assert.equal(a.root.effects[0].parallel, a.root.effects[1].parallel)
  assert.notEqual(a.root.effects[0].parallel, b.root.effects[0].parallel)
  assert.notEqual(a.root.id, b.root.id)
  assert.notEqual(a.entry.id, b.entry.id)
  assert.notEqual(a.root.macros![0].id, b.root.macros![0].id)
  assert.notEqual(a.root.effects[2].id, b.root.effects[2].id)
  assert.equal(a.root.automation[1].param, 'macro:' + a.root.macros![0].id)
  assert.equal(a.root.macros![0].targets[1].param, 'fx:' + a.root.effects[2].id + ':wet')
  assert.equal(a.root.macros![1].targets[0].param, 'send:' + a.root.sends[0].to + ':db')
  const midi = expandMidiRoutes({
    ...a.plan,
    tracks: a.plan.tracks.map((t) =>
      t.id === a.entry.id
        ? {
            ...t,
            clips: [{ ...a.clip, notes: [{ id: 'tone', tick: 0, duration: 480, pitch: 36, velocity: 55 }] }],
          }
        : t,
    ),
  })
  const routed = midi.tracks.find((t) => t.id === a.root.id)!
  assert.deepEqual(
    (routed.clips[0] as MidiClip).notes.map((n) => n.tick),
    [0, 240, 480],
  )
  const p = newProject(b.plan)
  p.assets = patch.assets
  validateProject(p)
  const reopened = await unpackProject(await packProject(p, blobs, false))
  assert.deepEqual(JSON.parse(JSON.stringify(head(p).song)), head(reopened.project).song)
  assert.equal(reopened.blobs.size, 2)
})

test('Macro range reaches each remapped target and the same graph produces the same output after a new installation', async () => {
  const { patch, blobs, sources } = await composed()
  const reloaded = await readPatch(await savePatch(patch, blobs))
  const mapped = instantiate(reloaded.patch, songTemplate(), 0)
  mapped.clip.notes = [{ id: 'attack', tick: 0, pitch: 36, duration: 360, velocity: 106 }]
  const clock = new TempoMap(mapped.plan.tempo)
  const matrix = new ModulationMatrix(
    mapped.root,
    new Map(mapped.tracks.map((t) => [t.id, t])),
    clock,
    48000,
    48000,
  )
  const targets = matrix.track.automation
  const [filter, , delay] = mapped.root.effects
  const controlled = (key: string, base: number) => envelope(targets, key, clock, base)!.at(0)
  assert.equal(controlled('fx:' + filter.id + ':freq', filter.params.freq), filter.params.freq + 185)
  assert.equal(controlled('fx:' + delay.id + ':wet', delay.wet!), delay.wet! + 0.15)
  assert.equal(controlled('send:' + mapped.root.sends[0].to + ':db', -25), -22)
  const copy = instantiate(reloaded.patch, songTemplate(), 0)
  copy.clip.notes = structuredClone(mapped.clip.notes)
  const a = render(mapped.plan, sources)
  assert.ok(a.left.some((v) => Math.abs(v) > 0.001))
  assert.deepEqual(render(copy.plan, sources), a)
  const adjusted = update(copy.plan, (d) => {
    d.tracks.find((t) => t.id === copy.root.id)!.macros![0].value = 0.98
  })
  assert.notDeepEqual(render(adjusted, sources).left, a.left)
})

test('A reference-only file blocks missing samples and supports exact relinking, reuse and cancellation before applying', async () => {
  const { patch, blobs, files } = await composed()
  const file = await readPatch(await savePatch({ ...patch, bundled: false }, new Map()))
  assert.equal(file.blobs.size, 0)
  const destination = { song: songTemplate(), assets: {}, blobs: new Map(), sources: {}, start: 0 }
  const decode = async (a: Asset) => files.find((f) => f.asset.id === a.id)!
  assert.equal(dependencies(file, {}, destination.blobs).missing.length, 2)
  await assert.rejects(stagePatch(file, destination, decode), /Locate 2 missing/)
  const wrong = await locatePatch(file, [new Blob([new Uint8Array(files[0].blob.size)])])
  assert.equal(wrong.blobs.size, 0)
  const rebuilt = await locatePatch(
    file,
    files.map((f) => f.blob),
  )
  const stage = await stagePatch(rebuilt, destination, decode)
  assert.equal(stage.files.length, 2)
  assert.equal(file.blobs.size, 0)
  assert.equal(destination.song.tracks.length, 0)
  const existing = {
    ...destination,
    assets: patch.assets,
    blobs,
    sources: Object.fromEntries(files.map((f) => [f.asset.id, f.pcm])),
  }
  const reused = await stagePatch(file, existing, async () => {
    throw Error('Redundant decode')
  })
  assert.equal(reused.files.length, 0)
  const wrongFiles = new Map(blobs)
  wrongFiles.set(files[0].asset.id, files[1].blob)
  await assert.rejects(stagePatch(file, { ...existing, blobs: wrongFiles }, decode), /Original bytes differ/)
  await assert.rejects(stagePatch(rebuilt, destination, decode, { signal: AbortSignal.abort() }), /aborted/i)
})

test('Every bundled instrument preset and insert serializes with validated built-in device state', async () => {
  for (const preset of instrumentPresets) {
    if (preset.instrument.type === 'sampler') continue
    const s = songTemplate(),
      t = newTrack('instrument', 'Instrument')
    s.tracks = [t]
    t.instrument = makeInstrument(preset.id)
    validatePatch(describePatch(s, {}, t.id, 'Test'))
  }
  for (const type of Object.keys(effectSpecs)) {
    const s = songTemplate(),
      t = newTrack('instrument', 'Instrument')
    s.tracks = [t]
    t.effects = [fx(type)]
    validatePatch(describePatch(s, {}, t.id, 'Test'))
  }
})

test('Tampered metadata, assets, cycles, unknown devices and unsafe data never reach the project', async () => {
  const { patch, blobs } = await composed()
  const file = await savePatch(patch, blobs)
  for (const offset of [0, 8, 16, 49, file.size - 1]) {
    const data = new Uint8Array(await file.arrayBuffer())
    data[offset] ^= 11
    await assert.rejects(readPatch(new Blob([data])))
  }
  await assert.rejects(readPatch(file.slice(0, file.size - 3)))
  await assert.rejects(readPatch(new Blob([file, 'extra'])))
  const corrupt: ((p: Patch, t: Track) => void)[] = [
    (_, t) => {
      t.output = t.id
    },
    (_, t) => {
      t.midiInput!.trackId = t.id
    },
    (_, t) => {
      t.effects[3].sidechain = t.id
    },
    (_, t) => {
      t.instrument!.type = 'unsupported'
    },
    (_, t) => {
      t.instrument!.params.gainDb = 999
    },
    (_, t) => {
      t.effects[0].type = 'untrusted'
    },
    (_, t) => {
      t.patch!.columns = 17
    },
    (_, t) => {
      t.patch!.pressure!.brightness = 2
    },
    (_, t) => {
      t.macros![0].targets[0].param = 'macro:' + t.macros![0].id
    },
    (_, t) => {
      t.macros![0].targets[0].param = 'fx:missing:freq'
    },
    (_, t) => {
      t.automation[0].mod!.trackId = 'missing'
    },
    (p) => {
      p.tracks.push(newTrack('audio', 'Unrelated'))
    },
    (p, t) => {
      delete p.assets[t.instrument!.zones![0].assetId]
    },
    (_, t) => {
      Object.assign(t, { script: 'not allowed' })
    },
    (_, t) => {
      t.automation[0].points.push({ frame: 0, value: 1, curve: 0 })
    },
  ]
  for (const change of corrupt) {
    const clone = structuredClone(patch)
    change(clone, clone.tracks[0])
    assert.throws(() => validatePatch(clone))
  }
  assert.equal(samples(graph(patch.tracks, patch.root).included).length, 2)
})
