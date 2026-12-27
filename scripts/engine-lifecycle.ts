import { Transport } from '../src/engine/live'
import type { Recorded } from '../src/engine/protocol'
import { testSession } from './engine-fixtures'

function after(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
async function wait<T>(task: Promise<T>) {
  let timer = 0
  try {
    return await Promise.race([
      task,
      new Promise<never>((_, reject) => {
        timer = window.setTimeout(() => reject(new Error('Transport lifecycle timeout')), 6000)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

/** Fault injection uses an explicitly generated stereo virtual microphone,
 * a real test-only processing exception, and a deliberately stalled
 * packet consumer. No device permission is requested. */
export async function lifecycleProof() {
  const t = new Transport()
  const errors: string[] = []
  const messages: string[] = []
  const reasons: string[] = []
  const rounds: number[] = []
  let restarts = 0,
    lostFrames = 0,
    inputInterrupts = 0,
    lastPacket = 0
  let delivered = 0,
    earlyFrames = 0
  let injectProcessorError = false
  t.onerror = (message) => {
    if (injectProcessorError && message.includes('Audio processing stopped')) messages.push(message)
    else errors.push(message)
  }
  let partial: Promise<Recorded> | undefined
  const pending = (): Promise<Recorded> | undefined => partial
  t.oncapturestop = (reason) => {
    reasons.push(reason)
    partial = t.finish()
  }
  const assertSignal = (data: Recorded) => {
    if (data.frames < 4096 || data.gaps || data.streamed || data.pcm.channels.length !== 2)
      throw new Error('Unexpected virtual input layout')
    const [a, b] = data.pcm.channels
    for (let i = 0; i < data.frames; i++) {
      if (Math.abs(a[i] - 0.09375) > 0.001 || Math.abs(b[i] + 0.0625) > 0.001)
        throw new Error('Modified dry PCM at ' + i)
    }
    delivered += data.frames
  }
  for (let i = 0; i < 10; i++) {
    partial = undefined
    const { song, sources, track } = testSession(48000)
    track.gainDb = -12
    track.pan = 0.21
    song.cue = { gainDb: -12, tracks: { [track.id]: { db: -6, pre: i % 2 === 0 } } }
    t.update(song, sources)
    if (i === 0) {
      const opening = t.play(480)
      t.stop()
      await wait(opening)
      if (t.playing) throw new Error('A stopped cold launch restarted after asynchronous context activation.')
    }
    await t.resume()
    const context = t.context!
    const device = context.createMediaStreamDestination()
    const input = context.createBuffer(2, 48000, 48000)
    input.getChannelData(0).fill(0.09375)
    input.getChannelData(1).fill(-0.0625)
    const source = context.createBufferSource()
    source.buffer = input
    source.loop = true
    source.connect(device)
    source.start()
    if (i === 1) {
      const opening = t.input(device.stream, true)
      await t.input(null)
      await wait(opening)
      await after(140)
      if (t.diagnostics.inputChannels) throw new Error('A stale input request reconnected after disarming.')
    }
    await t.input(device.stream, i % 2 === 1)
    const start = performance.now()
    let next = 0
    const missing: { from: number; to: number }[] = []
    const written = new Promise<void>((resolve) => {
      t.onchunk = (pcm, offset, index) => {
        if (i !== 4 && offset !== next) errors.push('Missing transfer on cycle ' + i)
        if (offset > next) missing.push({ from: next, to: offset })
        next = offset + pcm.channels[0].length
        if (index === 1) resolve()
      }
    })
    await wait(t.record(241 + i)).catch((e) => {
      throw new Error('Cycle ' + i + ' arm failed: ' + String(e) + ' ' + JSON.stringify(t.diagnostics))
    })
    if (t.diagnostics.inputSteadyFrames <= 0.08 * context.sampleRate)
      throw new Error('Capture armed before a stable input clock.')
    rounds.push(+(performance.now() - start).toFixed(2))
    const cue = await t.cueStream()
    await wait(written)
    if (!t.recording || pending())
      throw new Error(
        'Unexpected stop ' + JSON.stringify({ i, reasons, messages, diagnostics: t.diagnostics }),
      )
    if (i === 2) {
      await t.input(null)
      const drain = pending()
      if (!drain)
        throw new Error(
          'Unplug failed to request a drain ' +
            JSON.stringify({ i, reasons, messages, diagnostics: t.diagnostics }),
        )
      const recorded = await wait(drain)
      if (!recorded.interrupted || recorded.frames < 8192)
        throw new Error('Unplug failed to preserve partial input.')
      inputInterrupts++
    } else if (i === 3) {
      injectProcessorError = true
      ;(t.output! as AudioWorkletNode).port.postMessage({ op: 'lifecycleFault' })
      const until = performance.now() + 4000
      while (!pending() && performance.now() < until) await after(10)
      const drain = pending()
      if (!drain)
        throw new Error(
          'Processor failure did not request a drain ' +
            JSON.stringify({ i, reasons, messages, diagnostics: t.diagnostics }),
        )
      const recorded = await wait(drain)
      if (!recorded.interrupted || recorded.gaps || recorded.frames < 8192)
        throw new Error('Failed to preserve acknowledged input on processor loss.')
      lastPacket = recorded.frames
      await wait(t.resume())
      injectProcessorError = false
      if (!t.output || t.context !== context || messages.length !== 1)
        throw new Error('Processor restart did not reuse the context.')
      restarts++
      const done = new Promise<void>((resolve) => {
        t.onended = resolve
      })
      await t.play(0, { until: 2517 })
      await wait(done)
      if (t.playing || t.frame() !== 2517)
        throw new Error('Restarted transport failed to stop at the exact sample')
    } else if (i === 4) {
      // Keep the main thread occupied beyond either bounded capture queue.
      // The worklet must continue without waiting and must report the gap.
      const deadline = performance.now() + 1800
      let spin = 0
      while (performance.now() < deadline) spin = (spin + 1) & 0xffff
      if (spin < 0) throw new Error('Invalid workload')
      const result = await wait(t.finish())
      if (result.frames > next) missing.push({ from: next, to: result.frames })
      const skipped = missing.reduce((sum, gap) => sum + gap.to - gap.from, 0)
      if (!(result.gaps > 0) || result.gaps !== skipped || result.streamed)
        throw new Error('Expected a reported capture gap at the exact missing offsets.')
      for (const range of missing)
        for (let j = range.from; j < range.to; j++) {
          if (result.pcm.channels[0][j] !== 0 || result.pcm.channels[1][j] !== 0)
            throw new Error('The missing capture interval was incorrectly filled.')
        }
      lostFrames = result.gaps
    } else {
      const recorded = await wait(t.finish())
      if (recorded.interrupted || recorded.start !== 241 + i)
        throw new Error('Unexpected input interruption or start.')
      assertSignal(recorded)
    }
    source.stop()
    source.disconnect()
    device.stream.getTracks().forEach((tr) => tr.stop())
    await t.input(null)
    if (i === 9) {
      t.onchunk = undefined
      await wait(t.record(11, 0, { busId: 'master', preRoll: 0 }))
      const scheduled = t.finish(3600 * 48000)
      await after(4300)
      if (!t.recording) throw new Error('A progressing long punch ended after one watchdog interval.')
      const early = t.finish()
      if (scheduled !== early) throw new Error('A second Stop created a second capture drain.')
      const take = await wait(early)
      if (take.interrupted || take.gaps || take.frames < context.sampleRate * 4)
        throw new Error('The early stop lost capture data.')
      earlyFrames = take.frames
      t.stop()
    }
    await t.close()
    if (
      context.state !== 'closed' ||
      t.output ||
      t.cueOutput ||
      t.context ||
      t.playing ||
      t.recording ||
      cue.getTracks().some((tr) => tr.readyState !== 'ended')
    ) {
      throw new Error('A transport resource survived close on pass ' + i)
    }
    await after(10)
  }
  return {
    isolated: crossOriginIsolated,
    launches: rounds.length,
    armMs: rounds,
    delivered,
    lastPacket,
    inputInterrupts,
    restarts,
    lostFrames,
    earlyFrames,
    errors,
  }
}
