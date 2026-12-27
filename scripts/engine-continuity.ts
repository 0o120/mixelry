import { Transport } from '../src/engine/live'
import { Renderer } from '../src/engine/render'
import type { Song } from '../src/model'
import { inspectPcm, recordingWave } from '../src/media/pcm'
import { streamSource } from '../src/media/stream'
import { testEffect, testSession, testSong, testTrack } from './engine-fixtures'

function latency(song: Song, delay: number) {
  return {
    ...song,
    master: {
      ...song.master,
      effects: delay ? [testEffect('limiter', { threshold: 0, lookahead: delay })] : [],
    },
  }
}
const after = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
async function until(test: () => boolean, message: string) {
  const limit = performance.now() + 4000
  while (!test()) {
    if (performance.now() > limit) throw new Error(message)
    await after(10)
  }
}
type Signal = { l: Float32Array; r: Float32Array }
function peakStep(x: Float32Array) {
  let step = 0
  for (let i = 1; i < x.length; i++) step = Math.max(step, Math.abs(x[i] - x[i - 1]))
  return step
}

/** The test-only silent sink observes the post-transition monitor path.
 * The internal recorder independently verifies the dry program owner. */
export async function continuityProof() {
  const t = new Transport()
  const errors: string[] = []
  t.onerror = (message) => errors.push(message)
  t.oncapturestop = (reason) => errors.push(reason)
  let sink: AudioWorkletNode | undefined
  try {
    const { song, sources, track } = testSession(96000)
    track.effects = [
      testEffect('delay', { time: 0.027, feedback: 0.5 }),
      testEffect('reverb', { decay: 1, preDelay: 0 }, 0.35),
    ]
    track.automation = [
      {
        param: 'gainDb',
        points: [
          { frame: 0, value: -4, curve: 0.63 },
          { frame: 48000, value: -1, curve: 0 },
        ],
      },
    ]
    t.update(song, sources)
    await t.resume()
    const context = t.context!
    if (context.sampleRate !== 48000) throw new Error('Use a 48 kHz context for this signal check.')
    await context.audioWorklet.addModule('./probe.js')
    sink = new AudioWorkletNode(context, 'probe', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [2],
    })
    t.output!.connect(sink)
    sink.connect(context.destination)
    const delays = [7, 0, 20, 2, 11, 0, 1, 14, 5, 0]
    let toggles = 0
    t.onchunk = (_pcm, _frame, block) => {
      if (block < delays.length) {
        t.update(latency(song, delays[block]), sources)
        toggles++
      }
    }
    await t.record(0, 0, { preRoll: 0, busId: 'master' })
    const take = await t.finish(48000)
    t.onchunk = undefined
    t.stop()
    const a = new Float32Array(48000),
      b = new Float32Array(a.length)
    new Renderer(song, sources).render(a, b)
    let delta = 0
    for (let i = 0; i < a.length; i++) {
      delta = Math.max(
        delta,
        Math.abs(a[i] - take.pcm.channels[0][i]),
        Math.abs(b[i] - take.pcm.channels[1][i]),
      )
    }
    if (
      take.interrupted ||
      take.frames !== a.length ||
      take.gaps ||
      !(delta < 1e-6) ||
      toggles !== delays.length
    ) {
      throw new Error(
        'Latency change broke the live print ' +
          JSON.stringify({ delta, toggles, gaps: take.gaps, frames: take.frames }),
      )
    }
    const paths = structuredClone(song)
    const key = testTrack('detector')
    key.clips = [{ ...paths.tracks[0].clips[0], id: 'key-source' }]
    paths.tracks.push(key)
    paths.tracks[0].solo = true
    paths.tracks[0].automation[0].mod = {
      source: 'follower',
      trackId: key.id,
      depth: -12,
      attack: 0.15,
      release: 0.34,
    }
    let edits = 0
    t.update(paths, sources)
    t.onchunk = (_pcm, _frame, block) => {
      if (block >= delays.length) return
      const edited = structuredClone(paths)
      if (delays[block]) {
        edited.tracks[1].effects = [testEffect('limiter', { threshold: 0, lookahead: delays[block] })]
      }
      t.update(edited, sources)
      edits++
    }
    await t.record(0, 0, { preRoll: 0, busId: 'master' })
    const routed = await t.finish(48000)
    t.onchunk = undefined
    t.stop()
    new Renderer(paths, sources).render(a, b)
    let followerError = 0
    for (let i = 0; i < a.length; i++) {
      followerError = Math.max(
        followerError,
        Math.abs(a[i] - routed.pcm.channels[0][i]),
        Math.abs(b[i] - routed.pcm.channels[1][i]),
      )
    }
    if (
      routed.interrupted ||
      routed.frames !== a.length ||
      routed.gaps ||
      !(followerError < 1e-6) ||
      edits !== delays.length
    ) {
      throw new Error(
        'Follower timeline changed while retiming ' +
          JSON.stringify({ edits, followerError, frames: routed.frames }),
      )
    }
    const dc = testSession(240000)
    dc.left.fill(0.75)
    dc.right.fill(-0.375)
    dc.left.fill(-0.5, 120000)
    dc.right.fill(0.25, 120000)
    const file = recordingWave(dc.sources.fixture)
    const pages = await streamSource('fixture', file, await inspectPcm(file))
    t.update(dc.song, { fixture: pages })
    await t.resume()
    await after(100)
    let seen = false
    let output: Signal | undefined
    sink.port.onmessage = (msg) => {
      if (msg.data === 'first') seen = true
      if (msg.data.l) output = msg.data
    }
    sink.port.postMessage(24576)
    await t.play(0)
    await until(() => seen, 'Missing streamed signal')
    await after(75)
    t.seek(151000)
    await until(() => !!output, 'The streamed seek did not resume')
    const seek = peakStep(output!.l)
    if (output!.l.at(-1) !== -0.5 || !(seek < 0.008)) throw new Error('Audible streamed seek step ' + seek)
    t.stop()
    await after(80)
    const keys = testSong(),
      voice = testTrack('held', 'instrument')
    voice.instrument = { type: 'synth', params: { attack: 0, release: 0.005, gainDb: -6 } }
    keys.tracks = [voice]
    t.update(keys, {})
    await t.resume()
    const parked = t.frame()
    let peak = 0
    t.onmeter = (levels) => {
      peak = levels.master[0]
    }
    t.note(voice.id, 69, 127)
    await until(() => peak > 0.45, 'Missing parked voice')
    for (const ms of [12, 2, 7, 0]) {
      t.update(latency(keys, ms), {})
      await after(110)
      if (peak < 0.45 || t.frame() !== parked || t.playing)
        throw new Error('A held key vanished after a graph replacement.')
    }
    t.note(voice.id, 69, 0)
    await until(() => peak === 0, 'Key release did not settle')
    if (t.diagnostics.missingFrames) throw new Error('A streamed seek read an unavailable source page.')
    return {
      toggles,
      delta,
      frames: take.frames,
      edits,
      followerError,
      seek,
      missing: t.diagnostics.missingFrames,
      errors,
    }
  } finally {
    sink?.disconnect()
    if (t.recording) await t.finish()
    await t.close()
  }
}
