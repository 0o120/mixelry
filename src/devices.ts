import type { Studio } from './studio'
import { estimateLoopback } from './calibration'
import testURL from './loopback-worklet.ts?worker&url'

export type RoutedContext = AudioContext & { sinkId?: string; setSinkId?: (id: string) => Promise<void> }
export function available() {
  return {
    secure: window.isSecureContext,
    audio: !!window.AudioContext && typeof AudioWorkletNode === 'function',
    microphone: !!navigator.mediaDevices?.getUserMedia,
    sink: typeof (window.AudioContext?.prototype as RoutedContext | undefined)?.setSinkId === 'function',
    midi: typeof navigator.requestMIDIAccess === 'function',
    isolation: crossOriginIsolated,
    idb: !!window.indexedDB,
    locks: !!navigator.locks,
    filesystem: typeof navigator.storage?.getDirectory === 'function',
    codecs: typeof AudioDecoder === 'function',
    offline: !!navigator.serviceWorker && !!window.caches,
    webAssembly: !!globalThis.WebAssembly,
  }
}
export function report(u: Studio) {
  const d = u.transport.diagnostics
  return {
    schema: 1,
    app: 'mixelry',
    observed: new Date().toISOString(),
    capabilities: available(),
    audio: {
      state: u.transport.context?.state ?? 'idle',
      ...d,
      deviceStats: u.transport.playbackStats,
      mode: u.latencyMode,
      trackingOverride: u.transport.lowLatencyActive,
    },
    resources: {
      tracks: u.song.tracks.length,
      clips: u.song.tracks.reduce((n, t) => n + t.clips.length, 0),
      sources: u.library.size,
      streamed: Object.values(u.sources).filter((v) => v.stream).length,
      pcmAndPeakBytes: u.pcmMemory.bytes,
      pagedShortSources: u.pcmMemory.paged,
      pcmAboveTargetBytes: u.pcmMemory.over,
    },
    recording: {
      active: u.capture.active,
      incomplete: u.capture.incomplete,
      offset: u.capture.offset,
      currentInput: u.capture.stream?.active
        ? {
            requested: u.capture.requestedChannels,
            reported: u.capture.settings?.channelCount,
            delivered: d.inputSteadyFrames ? u.capture.channels : undefined,
            inputRate: u.capture.settings?.sampleRate,
            autoGainControl: u.capture.settings?.autoGainControl,
            echoCancellation: u.capture.settings?.echoCancellation,
            noiseSuppression: u.capture.settings?.noiseSuppression,
            monitor: u.capture.monitor,
          }
        : undefined,
      lastTake: u.capture.lastTake,
      roundTrip: u.capture.roundTrip,
    },
    storage: {
      readOnly: u.files.readOnly,
      dirty: u.files.dirty,
      unavailable: u.files.missing.length,
      offlineReady: u.files.offline,
    },
  }
}
type Measurement = ReturnType<typeof estimateLoopback>

function analyzePulses(samples: Float32Array, rate: number, signal: AbortSignal) {
  signal.throwIfAborted()
  const worker = new Worker(new URL('./loopback-analysis.ts', import.meta.url), { type: 'module' })
  let timer = 0
  let interrupted: () => void
  return new Promise<Measurement>((resolve, reject) => {
    interrupted = () => reject(Error('Loopback cancelled.'))
    signal.addEventListener('abort', interrupted, { once: true })
    timer = window.setTimeout(() => reject(Error('Analysis timed out. Use a manual offset.')), 5000)
    worker.onmessage = (ev: MessageEvent<{ measurement?: Measurement; error?: string }>) => {
      if (ev.data.measurement) resolve(ev.data.measurement)
      else reject(Error(ev.data.error || 'Could not verify the loopback.'))
    }
    worker.onmessageerror = () => reject(Error('Could not read the loopback result.'))
    worker.onerror = (ev) => {
      ev.preventDefault()
      reject(Error('Loopback analysis is unavailable. Use a manual offset.'))
    }
    worker.postMessage({ samples, rate }, [samples.buffer])
  }).finally(() => {
    signal.removeEventListener('abort', interrupted)
    window.clearTimeout(timer)
    worker.terminate()
  })
}

async function runLoopback(ctx: AudioContext, stream: MediaStream, signal: AbortSignal) {
  await ctx.audioWorklet.addModule(testURL)
  signal.throwIfAborted()
  if (!stream.active || stream.getAudioTracks()[0]?.muted) throw Error('The input is no longer live.')
  const input = ctx.createMediaStreamSource(stream)
  const probe = new AudioWorkletNode(ctx, 'mixelry-wired-test', {
    numberOfInputs: 1,
    numberOfOutputs: 1,
    outputChannelCount: [1],
    channelInterpretation: 'discrete',
  })
  const route = ctx.createChannelMerger(2)
  let timer = 0
  let interrupted: () => void
  const result = await new Promise<Float32Array>((resolve, reject) => {
    interrupted = () => reject(Error('Loopback cancelled.'))
    signal.addEventListener('abort', interrupted, { once: true })
    timer = window.setTimeout(
      () => reject(Error('Input timed out. Reconnect it or use a manual offset.')),
      3500,
    )
    probe.onprocessorerror = () => reject(Error('The loopback processor failed.'))
    probe.port.onmessage = (e) => resolve(e.data)
    input.connect(probe)
    probe.connect(route, 0, 0)
    route.connect(ctx.destination)
    probe.port.postMessage(true)
  }).finally(() => {
    window.clearTimeout(timer)
    signal.removeEventListener('abort', interrupted)
    probe.port.postMessage(false)
    probe.port.close()
    probe.disconnect()
    input.disconnect()
    route.disconnect()
  })
  return analyzePulses(result, ctx.sampleRate, signal)
}
export async function wiredLoopback(u: Studio, controller: AbortController) {
  const c = u.capture,
    stream = c.stream
  if (!stream?.active) throw Error('Connect a line input first.')
  if (
    !c.wired ||
    c.monitor ||
    u.playing ||
    u.timingLocked ||
    u.job ||
    u.cueDevice.attached ||
    u.cueDeviceB.attached ||
    u.audition ||
    u.pairOwner
  )
    throw Error('Stop playback, disconnect any separate cue and switch off monitoring first.')
  const { signal } = controller
  const key = c.key
  const cancel = () => controller.abort()
  signal.throwIfAborted()
  c.calibration = controller
  u.notify()
  const ctx = u.transport.context
  navigator.mediaDevices.addEventListener?.('devicechange', cancel)
  ctx?.addEventListener('sinkchange', cancel)
  window.addEventListener('pagehide', cancel)
  try {
    u.transport.panic()
    await u.transport.resume()
    signal.throwIfAborted()
    if (!ctx || c.stream !== stream || c.key !== key || ctx !== u.transport.context || !c.wired)
      throw Error('The audio path changed. Check the wiring again.')
    const result = await runLoopback(ctx, stream, signal)
    signal.throwIfAborted()
    if (c.stream !== stream || c.key !== key) throw Error('The audio path changed during calibration.')
    c.rememberMeasurement(result)
    return { ...result, key }
  } finally {
    navigator.mediaDevices.removeEventListener?.('devicechange', cancel)
    ctx?.removeEventListener('sinkchange', cancel)
    window.removeEventListener('pagehide', cancel)
    if (c.calibration === controller) c.calibration = undefined
    u.notify()
  }
}
