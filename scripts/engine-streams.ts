import { Transport } from '../src/engine/live'
import { Renderer } from '../src/engine/render'
import { inspectPcm, recordingWave } from '../src/media/pcm'
import { streamSource } from '../src/media/stream'
import { testClip, testEffect, testSession } from './engine-fixtures'

async function within<T>(promise: Promise<T>) {
  let timer = 0
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = window.setTimeout(() => reject(new Error('Streaming verification timeout.')), 5000)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

/** Process a lookahead chain deeper than the normal initial prefetch.
 * Then force a pending scene read to fail while a healthy bus is printing. */
export async function streamProof() {
  const t = new Transport()
  const errors: string[] = []
  t.onerror = (message) => errors.push(message)
  t.oncapturestop = (reason) => errors.push(reason)
  const { song, sources, left, right } = testSession(240000)
  const file = recordingWave(sources.fixture)
  const stream = await streamSource('fixture', file, await inspectPcm(file))
  const dive = structuredClone(song)
  dive.master.effects = Array.from({ length: 10 }, (_, i) => ({
    ...testEffect('limiter', { threshold: 0, lookahead: 20 }),
    id: 'lookahead-' + i,
  }))
  try {
    t.update(dive, { fixture: stream })
    const first = 8192,
      length = 12000
    await within(t.record(first, 0, { preRoll: 0, busId: 'master' }))
    const take = await within(t.finish(first + length))
    t.stop()
    let error = 0
    const latency = t.diagnostics.latency
    for (let i = 0; i < length; i++) {
      error = Math.max(
        error,
        Math.abs(take.pcm.channels[0][i] - left[first + i]),
        Math.abs(take.pcm.channels[1][i] - right[first + i]),
      )
    }
    if (
      take.frames !== length ||
      take.gaps ||
      take.interrupted ||
      error ||
      latency !== 9600 ||
      t.diagnostics.missingFrames
    ) {
      throw new Error(
        'Incomplete latency prefetch ' +
          JSON.stringify({ latency, error, frames: take.frames, diagnostics: t.diagnostics }),
      )
    }

    t.update(song, sources)
    await within(t.record(0, 0, { preRoll: 0, busId: 'master' }))
    const broken = { ...stream, stream: { ...stream.stream!, id: 'missing', blob: new Blob() } }
    const next = structuredClone(song)
    const clip = next.tracks[0].clips[0]
    if (clip.kind !== 'audio') throw new Error('Unexpected test clip')
    clip.assetId = 'missing'
    const detail = await within(
      t.schedule(next, { ...sources, missing: broken }, 24000).then(
        () => '',
        (cause) => String(cause),
      ),
    )
    if (!detail || !t.playing || !t.recording || t.scheduledFrame !== undefined) {
      throw new Error('A missing scene stopped the active arrangement. ' + detail)
    }
    const remaining = await within(t.finish(33000))
    for (let i = 0; i < remaining.frames; i++) {
      error = Math.max(
        error,
        Math.abs(remaining.pcm.channels[0][i] - left[i]),
        Math.abs(remaining.pcm.channels[1][i] - right[i]),
      )
    }
    if (
      remaining.frames !== 33000 ||
      remaining.gaps ||
      remaining.interrupted ||
      error ||
      !t.playing ||
      t.diagnostics.missingFrames
    ) {
      throw new Error(
        'Live source changed despite failed preparation. ' +
          JSON.stringify({ error, diagnostics: t.diagnostics }),
      )
    }
    t.stop()
    const opening = structuredClone(song)
    opening.tracks[0].effects = [
      testEffect('delay', { time: 0.017, feedback: 0.7 }, 0.44),
      testEffect('reverb', { decay: 0.7, damping: 0.18, preDelay: 0 }, 0.21),
    ]
    opening.master.effects = [testEffect('limiter', { threshold: 0, lookahead: 9 })]
    const scene = structuredClone(opening)
    scene.tracks[0].clips = [testClip('second', left.length)]
    const replacement = { rate: 48000, channels: [right, left] }
    const secondFile = recordingWave(replacement)
    const pages = await streamSource('second', secondFile, await inspectPcm(secondFile))
    const boundary = 17001,
      end = 31522
    t.update(opening, sources)
    await within(t.record(0, 0, { preRoll: 0, busId: 'master' }))
    const launch = t.schedule(scene, { ...sources, second: pages }, boundary)
    const [started, printed] = await within(Promise.all([launch, t.finish(end)]))
    const stitched = structuredClone(opening)
    stitched.tracks[0].clips = [
      testClip('fixture', boundary),
      testClip('second', left.length - boundary, boundary, boundary),
    ]
    const expected = new Renderer(stitched, { ...sources, second: replacement })
    const a = new Float32Array(end),
      b = new Float32Array(end)
    expected.render(a, b)
    let sceneError = 0
    for (let i = 0; i < end; i++) {
      sceneError = Math.max(
        sceneError,
        Math.abs(a[i] - printed.pcm.channels[0][i]),
        Math.abs(b[i] - printed.pcm.channels[1][i]),
      )
    }
    if (
      started !== boundary ||
      printed.frames !== end ||
      printed.interrupted ||
      printed.gaps ||
      sceneError > 1e-6 ||
      t.diagnostics.missingFrames
    ) {
      throw new Error(
        'A compensated scene lost signal history. ' +
          JSON.stringify({ started, sceneError, frames: printed.frames }),
      )
    }
    t.stop()
    return {
      latency,
      error,
      frames: take.frames,
      launchFailure: detail,
      preserved: remaining.frames,
      started,
      sceneError,
      errors,
    }
  } finally {
    if (t.recording) await t.finish()
    await t.close()
  }
}
