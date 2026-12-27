import { MAX_INPUT_CHANNELS, Transport } from '../src/engine/live'
import type { Recorded } from '../src/engine/protocol'
import { testSong } from './engine-fixtures'

const after = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
async function until(test: () => boolean, message: string) {
  const end = performance.now() + 5000
  while (!test()) {
    if (performance.now() > end) throw new Error(message)
    await after(10)
  }
}
const guard = [0.09375, -0.0625]
const sourceValue = (channel: number, index: number) =>
  (channel % 2 ? -1 : 1) * ((channel + 1) / 16 + ((index + channel * 11) & 63) / 2048)
const value = (channel: number, index: number) => sourceValue(channel, index) + (guard[channel] ?? 0)

function verify(take: Recorded, usable: number, sample = value) {
  if (take.channelCount !== 8 || take.pcm.channels.length !== 8 || usable < 8192)
    throw new Error('Incorrect eight-channel layout.')
  const first = Math.round((take.pcm.channels[0][0] - sample(0, 0)) * 2048)
  let peak = 0
  for (let c = 0; c < 8; c++)
    for (let i = 0; i < usable; i++) {
      peak = Math.max(peak, Math.abs(take.pcm.channels[c][i] - sample(c, first + i)))
    }
  if (!(peak < 1e-7)) throw new Error('Channel identity or phase changed. Peak discrepancy ' + peak)
  return peak
}

/** A generated two-plane media track satisfies the normal input lifecycle. An
 * eight-channel AudioBufferSourceNode connects directly to the production
 * worklet so no MediaStream implementation can silently remap our probe.
 * A second test reports the browser's own virtual stream behavior. */
export async function inputsProof() {
  const t = new Transport()
  const errors: string[] = []
  t.onerror = (message) => errors.push(message)
  t.update(testSong(), {})
  await t.resume()
  const context = t.context!,
    d = t.diagnostics
  const device = context.createMediaStreamDestination()
  const carrier = context.createBufferSource()
  const base = context.createBuffer(2, 48000, context.sampleRate)
  base.getChannelData(0).fill(guard[0])
  base.getChannelData(1).fill(guard[1])
  carrier.buffer = base
  carrier.loop = true
  carrier.connect(device)
  carrier.start()
  const source = context.createBufferSource()
  const data = context.createBuffer(MAX_INPUT_CHANNELS, 4096, context.sampleRate)
  for (let c = 0; c < data.numberOfChannels; c++) {
    const channel = data.getChannelData(c)
    for (let i = 0; i < channel.length; i++) channel[i] = sourceValue(c, i)
  }
  source.buffer = data
  source.loop = true
  let virtual: MediaStreamAudioDestinationNode | undefined
  let probe: AudioWorkletNode | undefined
  let started = false
  try {
    await t.input(device.stream)
    const unavailable = await t.record(0, 0, { preRoll: 0, requiredChannels: 8 }).then(
      () => '',
      (cause) => String(cause),
    )
    if (!unavailable.includes('Input 8') || t.playing || t.recording)
      throw new Error('A missing high input check failed. ' + JSON.stringify({ unavailable, diagnostics: d }))
    source.connect(t.output!)
    source.start()
    started = true
    await until(
      () => d.inputChannels === 8 && d.inputSteadyFrames > 5000,
      'No eight-channel signal on discrete input.',
    )
    const peaks = Array.from(d.inputPeaks)
    for (let c = 0; c < 8; c++) {
      if (peaks[c] !== (c + 1) / 16 + 63 / 2048 + Math.abs(guard[c] ?? 0))
        throw new Error('Invalid channel peak ' + c + ' ' + peaks[c])
    }
    await context.audioWorklet.addModule('./probe.js')
    probe = new AudioWorkletNode(context, 'probe', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [2],
    })
    t.output!.connect(probe)
    probe.connect(context.destination)
    let monitor: { l: Float32Array; r: Float32Array } | undefined
    probe.port.onmessage = (e) => {
      if (e.data?.l) monitor = e.data
    }
    t.monitor(true)
    await after(40)
    probe.port.postMessage(1024)
    await until(() => !!monitor, 'Missing input monitor data.')
    const first = Math.round((monitor!.l[0] * 2 - value(0, 0)) * 2048)
    for (let i = 0; i < monitor!.l.length; i++) {
      if (monitor!.l[i] !== value(0, first + i) * 0.5 || monitor!.r[i] !== value(1, first + i) * 0.5) {
        throw new Error('Other input planes leaked into the stereo monitor.')
      }
    }
    let packets = 0
    t.onchunk = (pcm, offset) => {
      if (pcm.channels.length !== 8 || offset !== packets * 4096)
        errors.push('Channel layout or packet order changed.')
      packets++
    }
    await t.record(100, 0, { requiredChannels: 8 })
    await until(() => packets >= 3, 'No capture packets.')
    const take = await t.finish()
    const mismatch = verify(take, take.frames)
    if (take.gaps || take.interrupted || (d.capturePath === 'shared') !== crossOriginIsolated) {
      throw new Error('Unexpected capture failure ' + JSON.stringify(d))
    }
    packets = 0
    const reason: string[] = []
    let drain: Promise<Recorded> | undefined
    t.oncapturestop = (message) => {
      reason.push(message)
      drain = t.finish()
    }
    await t.record(0, 0, { requiredChannels: 7 })
    await until(() => packets >= 2, 'No packets before layout change.')
    source.disconnect(t.output!)
    await until(() => !!drain, 'The changed input layout did not request a drain.')
    const shortened = await drain!
    const usable = shortened.frames - shortened.gaps
    verify(shortened, usable)
    if (!shortened.interrupted || shortened.gaps <= 0 || d.inputLayoutChanges !== 1 || reason.length !== 1) {
      throw new Error('Unreported input change ' + JSON.stringify({ gaps: shortened.gaps, reason }))
    }
    for (let c = 2; c < 8; c++) {
      if (!shortened.pcm.channels[c].subarray(usable).every((x) => x === 0))
        throw new Error('A missing plane was remapped.')
    }
    t.onchunk = t.oncapturestop = undefined
    t.monitor(false)
    await t.input(null)
    const media = {
      deviceChannels: 0,
      trackChannels: 0,
      exposedChannels: 0,
      supported: false,
      frames: 0,
      error: 0,
      refused: false,
    }
    try {
      virtual = new MediaStreamAudioDestinationNode(context, {
        channelCount: 8,
        channelCountMode: 'explicit',
        channelInterpretation: 'discrete',
      })
      source.connect(virtual)
      await t.input(virtual.stream)
      await until(() => d.inputSteadyFrames > 5000, 'Virtual media stream did not stabilize.')
      media.deviceChannels = virtual.channelCount
      media.trackChannels = virtual.stream.getAudioTracks()[0].getSettings().channelCount ?? 0
      media.exposedChannels = d.inputChannels
      media.supported = media.exposedChannels === 8
    } catch (cause) {
      if (!(cause instanceof DOMException)) throw cause
    }
    if (media.supported) {
      packets = 0
      t.onchunk = () => {
        packets++
      }
      await t.record(0, 0, { requiredChannels: 8 })
      await until(() => packets >= 3, 'No packets on the native virtual media path.')
      const actual = await t.finish()
      media.frames = actual.frames
      media.error = verify(actual, actual.frames, sourceValue)
      if (actual.interrupted || actual.gaps) throw new Error('Virtual media input changed while recording.')
    } else if (media.exposedChannels) {
      media.refused = await t.record(0, 0, { requiredChannels: 8 }).then(
        () => false,
        (cause) => String(cause).includes('Input 8'),
      )
      if (!media.refused || t.recording)
        throw new Error('Track metadata overrode actual Web Audio channel capacity.')
    }
    return {
      path: d.capturePath,
      frames: take.frames,
      mismatch,
      peaks,
      reason,
      usable,
      gapFrames: shortened.gaps,
      media,
      errors,
    }
  } finally {
    if (t.recording) await t.finish()
    await t.input(null)
    probe?.disconnect()
    if (started) source.stop()
    carrier.stop()
    for (const dest of [device, virtual]) dest?.stream.getTracks().forEach((track) => track.stop())
    await t.close()
  }
}
