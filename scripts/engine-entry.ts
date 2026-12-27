import { Transport } from '../src/engine/live'
import { Renderer } from '../src/engine/render'
import { testSession, testEffect } from './engine-fixtures'
import { inspectPcm, recordingWave } from '../src/media/pcm'
import { streamSource } from '../src/media/stream'
import { stretch } from '../src/engine/stretch'
export { endurance } from './engine-endurance'
export { scaleProof } from './engine-scale'
export { lifecycleProof } from './engine-lifecycle'
export { scrubProof } from './engine-scrub'
export { channelProof } from './engine-analysis'
export { ratesProof } from './engine-rates'
export { streamProof } from './engine-streams'
export { voicesProof } from './engine-instrument-live'
export { inputsProof } from './engine-inputs'
export { continuityProof } from './engine-continuity'
export { writeProof } from './engine-write'

type Capture = { l: Float32Array; r: Float32Array; at: number }
function waitFor<T>(promise: Promise<T>, ms = 10000) {
  return Promise.race([
    promise,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error('Timed out waiting for live audio.')), ms),
    ),
  ])
}

/** Independent analytical oracle through the real post-fader live tap.
 * Includes bipolar channel coding, non-unity trim, pan and curved gain. */
export async function conversion(requireJs: boolean) {
  const t = new Transport()
  const errors: string[] = []
  t.onerror = (message) => errors.push(message)
  const results = []
  try {
    for (const native of [44100, 88200, 96000]) {
      const { song, sources, track, left, right } = testSession(native, native)
      const frequency = native === 44100 ? 20000 : 19300
      for (let i = 0; i < native; i++) {
        const sample = Math.sin((2 * Math.PI * frequency * i) / native)
        left[i] = 0.7 * sample
        right[i] = -0.42 * sample
      }
      track.trimDb = -3.5
      track.pan = -0.3
      track.automation = [
        {
          param: 'gainDb',
          points: [
            { frame: 0, value: -6, curve: 0.3 },
            { frame: 24000, value: 2, curve: 0 },
          ],
        },
      ]
      t.update(song, sources)
      await t.record(0, 0, { preRoll: 0, busId: track.id })
      const printed = await waitFor(t.finish(18000))
      const [a, b] = printed.pcm.channels
      if (printed.frames !== 18000 || printed.gaps || printed.interrupted)
        throw new Error('Conversion print was interrupted.')
      let error = 0,
        power = 0
      for (let i = 512; i < 17488; i++) {
        const sample = Math.sin((2 * Math.PI * frequency * i) / printed.pcm.rate)
        const gain = 10 ** ((-3.5 - 6 + 8 * (i / 24000) ** 1.9) / 20)
        const x = a[i] - 0.7 * sample * gain,
          y = b[i] + 0.42 * 0.7 * sample * gain
        error = Math.max(error, Math.abs(x), Math.abs(y))
        power += x * x + y * y
      }
      if (error > 1e-5) throw new Error('Converted high-frequency PCM error ' + error)
      results.push({ native, frequency, error, rmsErrorDb: 10 * Math.log10(power / (2 * (17488 - 512))) })
      t.stop()
    }
    const d = t.diagnostics
    const accelerated = d.resampleSimdFrames + d.resampleWasmFrames
    if (requireJs ? accelerated || !d.resampleJsFrames : !accelerated)
      throw new Error('Unexpected conversion path: ' + JSON.stringify(d))
    return {
      results,
      resampleSimdFrames: d.resampleSimdFrames,
      resampleWasmFrames: d.resampleWasmFrames,
      resampleJsFrames: d.resampleJsFrames,
      errors,
    }
  } finally {
    if (t.recording) await t.finish()
    await t.close()
  }
}

export async function proof(native = false) {
  const t = new Transport({ sampleRate: native ? 'device' : 48000 })
  const errors: string[] = []
  t.onerror = (m) => errors.push(m)
  const { song, sources, track, clip } = testSession()
  t.update(song, sources)
  await t.resume()
  const ctx = t.context!
  await ctx.audioWorklet.addModule('./probe.js')
  const probe = new AudioWorkletNode(ctx, 'probe', {
    numberOfInputs: 1,
    numberOfOutputs: 1,
    outputChannelCount: [2],
  })
  t.output!.connect(probe)
  probe.connect(ctx.destination)
  async function listen(start = 0) {
    const length = Math.floor(((clip.length - start) * ctx.sampleRate) / song.rate)
    let first = 0
    const armed = new Promise<void>((resolve) => {
      probe.port.onmessage = (e) => {
        if (e.data === 'ready') resolve()
      }
    })
    probe.port.postMessage(length)
    await waitFor(armed)
    const observed = new Promise<Capture>((resolve) => {
      probe.port.onmessage = (e) => {
        if (e.data === 'first') first = performance.now()
        else resolve(e.data)
      }
    })
    const ended = new Promise<void>((resolve) => {
      t.onended = resolve
    })
    const stamp = performance.now()
    await t.play(start)
    const actual = await waitFor(observed)
    await waitFor(ended)
    const expected = new Renderer(song, sources, ctx.sampleRate)
    expected.seek(start)
    const l = new Float32Array(length),
      r = new Float32Array(length)
    expected.render(l, r)
    let maxError = 0
    let peak = 0
    for (let i = 0; i < length; i++) {
      maxError = Math.max(maxError, Math.abs(actual.l[i] - l[i]), Math.abs(actual.r[i] - r[i]))
      peak = Math.max(peak, Math.abs(actual.l[i]), Math.abs(actual.r[i]))
    }
    if (maxError > 1e-6 || !(peak > 0.01))
      throw new Error(
        'Live PCM diverged from reference, error=' +
          maxError +
          ' peak=' +
          peak +
          ' actual first sample offset=' +
          l.indexOf(actual.l[0]),
      )
    return {
      maxError,
      peak,
      frames: length,
      playToFirstReportMs: first - stamp,
      elapsedMs: performance.now() - stamp,
    }
  }
  const direct = await listen()
  track.effects.push(testEffect('eq', { freq: 2300, q: 1.7, gain: 4 }))
  track.automation.push({
    param: 'gainDb',
    points: [
      { frame: 0, value: -12, curve: -0.7 },
      { frame: 8122, value: 1, curve: 0 },
    ],
  })
  t.update(song, sources)
  const processed = await listen()
  sources.fixture = testSession(42109).sources.fixture
  clip.length = sources.fixture.channels[0].length
  const file = recordingWave(sources.fixture)
  const streamed = await streamSource('fixture', file, await inspectPcm(file))
  t.update(song, { fixture: streamed })
  const streamedSeek = await listen(16299)
  if (t.diagnostics.missingFrames || !t.diagnostics.blocks)
    throw new Error('Missing streamed frames or cache inactive')
  const input = ctx.createMediaStreamDestination()
  const buffer = ctx.createBuffer(2, 8192, ctx.sampleRate)
  buffer.getChannelData(0).fill(0.125)
  buffer.getChannelData(1).fill(-0.125)
  const node = ctx.createBufferSource()
  node.buffer = buffer
  node.loop = true
  node.connect(input)
  node.start()
  await t.input(input.stream)
  await waitFor(
    new Promise<void>((resolve) => {
      t.onmeter = () => {
        if (t.diagnostics.inputChannels) resolve()
      }
    }),
  )
  let count = 0,
    written = 0
  const blocks = new Promise<void>((resolve) => {
    t.onchunk = (pcm, offset, index) => {
      if (count !== index || offset !== written) errors.push('Chunk discontinuity')
      count++
      written += pcm.channels[0].length
      if (count === 4) resolve()
    }
  })
  await t.record(4095, 1)
  await waitFor(blocks)
  const take = await waitFor(t.finish())
  if (crossOriginIsolated !== (t.diagnostics.capturePath === 'shared'))
    throw new Error('Unexpected capture transfer path')
  const l = take.pcm.channels[0],
    r = take.pcm.channels[1]
  if (take.start !== 4095 || written !== l.length || l.length < 16384 || take.gaps !== 0)
    throw new Error(
      'Invalid recording timeline ' + JSON.stringify({ written, count, start: take.start, gaps: take.gaps }),
    )
  const a = l[8192],
    b = r?.[8192]
  if (Math.abs(a - 0.125) > 0.001 || (r && Math.abs(b + 0.125) > 0.001))
    throw new Error('Input channel order changed, L=' + a + ' R=' + b)
  const recording = {
    blocks: count,
    frames: written,
    gaps: take.gaps,
    channels: take.pcm.channels.length,
    left: a,
    right: b,
  }
  await t.input(null)
  node.stop()
  input.stream.getTracks().forEach((track) => track.stop())
  song.master.effects = [testEffect('limiter', { lookahead: 5 })]
  t.update(song, sources)
  t.click(true)
  const printed = new Promise<void>((resolve) => {
    t.onchunk = (_pcm, _offset, index) => {
      if (index === 3) resolve()
    }
  })
  await t.record(0, 1, { busId: track.id })
  await waitFor(printed)
  const bus = await waitFor(t.finish())
  const comparison = new Renderer(song, sources, ctx.sampleRate)
  comparison.tap(track.id)
  const expected = [new Float32Array(bus.frames), new Float32Array(bus.frames)]
  comparison.render(expected[0], expected[1])
  let error = 0
  for (let c = 0; c < 2; c++)
    for (let i = 0; i < bus.frames; i++) {
      error = Math.max(error, Math.abs(bus.pcm.channels[c][i] - expected[c][i]))
    }
  if (error > 1e-6 || bus.gaps || bus.frames < 16384)
    throw new Error('Internal bus capture mismatch ' + error)
  const internal = { frames: bus.frames, error, latency: comparison.latency }
  t.onchunk = undefined
  t.click(false)
  const live = testSession(48000)
  t.update(live.song, live.sources)
  await t.play(0)
  t.continuous(true)
  const cancel = t.schedule(live.song, live.sources, 44001).then(
    () => false,
    (e) => e.name === 'AbortError',
  )
  t.cancelSchedule()
  if (!(await cancel)) throw new Error('Queued launch was not cancelled.')
  const changed = structuredClone(live.song)
  changed.tracks[0].polarity = true
  const future = 24317,
    start = 12176,
    stop = 32149
  const media = recordingWave(live.sources.fixture)
  const pages = await streamSource('fixture', media, await inspectPcm(media))
  const launched = t.schedule(changed, { fixture: pages }, future)
  await t.record(start, 0, { quantized: true, busId: live.track.id })
  const [activated, quantized] = await waitFor(Promise.all([launched, t.finish(stop)]))
  if (activated !== future || !t.playing || quantized.start !== start || quantized.gaps)
    throw new Error('Launch or quantized capture failed.')
  const scale = ctx.sampleRate / 48000
  const firstSample = Math.ceil(start * scale)
  const frames = Math.ceil(stop * scale) - firstSample
  if (quantized.frames !== frames)
    throw new Error('Wrong quantized take length ' + quantized.frames + ' vs ' + frames)
  const timeline = new Renderer(live.song, live.sources, ctx.sampleRate)
  const baseline = new Float32Array(firstSample + frames)
  timeline.render(baseline, new Float32Array(baseline.length))
  let difference = 0
  for (let i = 0; i < frames; i++) {
    const sample = firstSample + i
    const computed = baseline[sample] * (sample < Math.ceil(future * scale) ? 1 : -1)
    difference = Math.max(difference, Math.abs(computed - quantized.pcm.channels[0][i]))
  }
  if (difference > 1e-6) throw new Error('Queued scene timing mismatch ' + difference)
  const scheduled = { activated, frames, difference }
  t.stop()
  t.update(live.song, { fixture: pages })
  t.click(true)
  const punchStart = 19481,
    punchEnd = 28871,
    preRoll = 7533,
    postRoll = 4877
  const ended = new Promise<void>((resolve) => {
    t.onended = resolve
  })
  await t.record(punchStart, 1, { preRoll, busId: live.track.id })
  const takeResult = t.finish(punchEnd)
  const stopResult = t.scheduleStop(punchEnd + postRoll)
  const [punch, stopAt] = await waitFor(Promise.all([takeResult, stopResult, ended]))
  const punchExpected = Math.ceil((preRoll + punchEnd - punchStart) * scale) - Math.ceil(preRoll * scale)
  if (punch.gaps || punch.frames !== punchExpected || stopAt !== punchEnd + postRoll || t.playing) {
    throw new Error(
      'Incorrect automatic punch interval ' +
        JSON.stringify({ frames: punch.frames, punchExpected, stopAt, active: t.playing }),
    )
  }
  const punchTimeline = new Renderer(live.song, live.sources, ctx.sampleRate)
  punchTimeline.seek(punchStart - preRoll)
  const ref = new Float32Array(Math.ceil(preRoll * scale) + punch.frames)
  punchTimeline.render(ref, new Float32Array(ref.length))
  let punchError = 0
  for (let i = 0; i < punch.frames; i++)
    punchError = Math.max(
      punchError,
      Math.abs(ref[Math.ceil(preRoll * scale) + i] - punch.pcm.channels[0][i]),
    )
  if (punchError > 1e-6) throw new Error('Incorrect auto-punch PCM ' + punchError)
  const roll = { frames: punch.frames, stopAt, punchError }
  t.click(false)
  t.update(live.song, live.sources)
  await t.resume()
  const priorPlans = t.diagnostics.plans
  const priorCoalesced = t.diagnostics.coalesced
  for (let i = 1; i <= 200; i++) {
    t.update({ ...live.song, tracks: [{ ...live.track, gainDb: -i / 20 }] }, live.sources)
  }
  await t.record(0, 0, { preRoll: 0, busId: live.track.id })
  const gesture = await waitFor(t.finish(9000))
  t.stop()
  const gainRef = new Renderer(
    { ...live.song, tracks: [{ ...live.track, gainDb: -10 }] },
    live.sources,
    ctx.sampleRate,
  )
  const finalGain = new Float32Array(gesture.frames)
  gainRef.render(finalGain, new Float32Array(gesture.frames))
  let gestureDelta = 0
  for (let i = 0; i < gesture.frames; i++)
    gestureDelta = Math.max(gestureDelta, Math.abs(finalGain[i] - gesture.pcm.channels[0][i]))
  const updates = {
    error: gestureDelta,
    plans: t.diagnostics.plans - priorPlans,
    coalesced: t.diagnostics.coalesced - priorCoalesced,
  }
  if (gestureDelta > 1e-6 || updates.plans !== 0 || updates.coalesced < 198)
    throw new Error('Stale fader graph ' + JSON.stringify(updates))
  const effectSong = structuredClone(live.song)
  const ir = new Float32Array(684)
  ir[0] = 0.8
  ir[136] = -0.25
  ir[683] = 0.2
  const inputSources = { ...live.sources, ir: { channels: [ir], rate: 48000 } }
  effectSong.master.effects = [
    { ...testEffect('convolution'), assetId: 'ir' },
    testEffect('saturation', { drive: 3, oversample: 4 }),
    testEffect('limiter', { lookahead: 2, threshold: -1 }),
  ]
  t.update(effectSong, inputSources)
  const bypassed = t.lowLatency(true)
  if (bypassed.length !== 3) throw new Error('Tracking bypass list incomplete.')
  await t.record(0, 0, { busId: 'master', preRoll: 0 })
  const quick = await waitFor(t.finish(5800))
  if (t.diagnostics.latency !== 0 || quick.gaps) throw new Error('Tracking override retained latency.')
  t.stop()
  t.lowLatency(false)
  await t.record(0, 0, { busId: 'master', preRoll: 0 })
  const highQuality = await waitFor(t.finish(5800))
  const reference = new Renderer(effectSong, inputSources, ctx.sampleRate)
  const expectedPrint = new Float32Array(highQuality.frames)
  reference.render(expectedPrint, new Float32Array(expectedPrint.length))
  let printError = 0
  for (let i = 0; i < highQuality.frames; i++)
    printError = Math.max(printError, Math.abs(expectedPrint[i] - highQuality.pcm.channels[0][i]))
  if (
    printError > 1e-6 ||
    highQuality.gaps ||
    t.diagnostics.latency !== reference.latency ||
    t.diagnostics.irBanks !== 1
  ) {
    throw new Error(
      'IR transfer or tracking restore failed ' + JSON.stringify({ printError, stats: t.diagnostics }),
    )
  }
  const compensation = { bypassed: bypassed.length, latency: reference.latency, printError }
  t.stop()
  const aux = testSession(48000)
  aux.left.fill(0.25)
  aux.right.fill(-0.125)
  aux.track.gainDb = -120
  const halfGain = 20 * Math.log10(0.5)
  aux.song.cue = { gainDb: halfGain, tracks: { [aux.track.id]: { db: halfGain, pre: true } } }
  t.update(aux.song, aux.sources)
  const cueSource = await t.cueStream()
  const virtual = ctx.createMediaStreamSource(cueSource)
  const auxProbe = new AudioWorkletNode(ctx, 'probe', {
    numberOfInputs: 1,
    numberOfOutputs: 1,
    outputChannelCount: [2],
  })
  virtual.connect(auxProbe)
  auxProbe.connect(ctx.destination)
  const heard = new Promise<Capture>((resolve) => {
    auxProbe.port.onmessage = (e) => {
      if (e.data.l) resolve(e.data)
    }
  })
  auxProbe.port.postMessage(4096)
  await t.auditionCue(true)
  if (!t.auditioningCue) throw new Error('Cue audition did not engage')
  await t.play(0)
  const observedCue = await waitFor(heard)
  t.stop()
  const cue = { left: observedCue.l[2500], right: observedCue.r[2500] }
  if (Math.abs(cue.left - 0.0625) > 0.001 || Math.abs(cue.right + 0.03125) > 0.001)
    throw new Error('Wrong virtual output ' + JSON.stringify(cue))
  await t.auditionCue(false)
  virtual.disconnect()
  auxProbe.disconnect()
  t.releaseCueStream()
  if (t.auditioningCue || cueSource.getTracks().some((tr) => tr.readyState !== 'ended'))
    throw new Error('Cue stream cleanup failed.')
  probe.disconnect()
  await t.close()
  const impulse = new Float32Array(48000)
  impulse[12000] = 1
  const bounce = await stretch({ channels: [impulse], rate: 48000 }, { length: 72000, semitones: 0 })
  let at = 0
  const result = bounce.channels[0]
  for (let i = 0; i < result.length; i++) if (Math.abs(result[i]) > Math.abs(result[at])) at = i
  if (Math.abs(at - 18000) > 16 || Math.abs(result[at]) < 0.1)
    throw new Error('Stretch impulse position changed: ' + at)
  const stretched = { length: result.length, impulseOffset: at - 18000 }
  if (errors.length) throw new Error(errors.join('\n'))
  return {
    direct,
    processed,
    streamedSeek,
    recording,
    internal,
    scheduled,
    roll,
    updates,
    compensation,
    cue,
    stretched,
    diagnostics: t.diagnostics,
    isolated: crossOriginIsolated,
  }
}
