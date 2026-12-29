import delayURL from './cue-delay-worklet.ts?worker&url'

const modules = new WeakMap<AudioContext, Promise<void>>()
export type BridgeDelay = { rate: number; median: number; low: number; high: number; frames: number[] }
/** Measure just the browser's digital stream transport. The coded pulses
 * never enter the studio processor, a track, or a listening output. */
export async function measureBridge(ctx: AudioContext, signal: AbortSignal): Promise<BridgeDelay> {
  signal.throwIfAborted()
  let ready = modules.get(ctx)
  if (!ready) {
    ready = ctx.audioWorklet.addModule(delayURL).catch((error) => {
      modules.delete(ctx)
      throw error
    })
    modules.set(ctx, ready)
  }
  await ready
  signal.throwIfAborted()
  const rate = ctx.sampleRate
  const buffer = ctx.createBuffer(1, Math.ceil(rate * 1.65), rate)
  const samples = buffer.getChannelData(0)
  for (const t of [0.3, 0.59, 0.94, 1.35]) {
    const start = Math.round(rate * t)
    samples.fill(0.03125, start, start + 32)
  }
  const player = ctx.createBufferSource()
  player.buffer = buffer
  const receiver = new AudioWorkletNode(ctx, 'mixelry-cue-delay', {
    numberOfInputs: 2,
    numberOfOutputs: 1,
    outputChannelCount: [1],
    channelCountMode: 'explicit',
    channelCount: 1,
  })
  const bridge = ctx.createMediaStreamDestination()
  let input: MediaStreamAudioSourceNode | undefined, timer: ReturnType<typeof setTimeout> | undefined
  let abort: (() => void) | undefined
  let started = false
  try {
    input = ctx.createMediaStreamSource(bridge.stream)
    player.connect(receiver, 0, 0)
    player.connect(bridge)
    input.connect(receiver, 0, 1)
    receiver.connect(ctx.destination)
    const result = await new Promise<BridgeDelay>((resolve, reject) => {
      abort = () => reject(signal.reason ?? new DOMException('Internal measurement cancelled.', 'AbortError'))
      signal.addEventListener('abort', abort, { once: true })
      timer = setTimeout(
        () => reject(Error('The browser did not provide a stable digital return. No delay was measured.')),
        3200,
      )
      receiver.onprocessorerror = () => reject(Error('The internal timing probe stopped.'))
      receiver.port.onmessage = ({ data }) => {
        if (data.error) return reject(Error(data.error))
        const frames: number[] = Array.from(data.data)
        if (frames.length !== 4 || frames.some((x) => !Number.isSafeInteger(x) || x < 0 || x >= rate * 0.2))
          return reject(Error('The internal return was incomplete.'))
        const sorted = frames.slice().sort((a, b) => a - b)
        resolve({ rate, frames, median: (sorted[1] + sorted[2]) / 2, low: sorted[0], high: sorted[3] })
      }
      player.start(ctx.currentTime + 0.06)
      started = true
    })
    signal.throwIfAborted()
    return result
  } finally {
    if (abort) signal.removeEventListener('abort', abort)
    clearTimeout(timer)
    receiver.port.onmessage = null
    receiver.onprocessorerror = null
    receiver.port.close()
    if (started) player.stop()
    player.disconnect()
    input?.disconnect()
    receiver.disconnect()
    bridge.disconnect()
    for (const track of bridge.stream.getTracks()) track.stop()
  }
}
