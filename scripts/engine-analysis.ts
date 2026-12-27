import { Transport } from '../src/engine/live'
import { Renderer } from '../src/engine/render'
import { testClip, testEffect, testSession, testTrack } from './engine-fixtures'
import { inspectPcm, recordingWave } from '../src/media/pcm'
import { streamSource } from '../src/media/stream'

async function until(test: () => boolean, reason: string) {
  const stop = performance.now() + 4000
  while (!test()) {
    if (performance.now() > stop) throw new Error(reason)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

/** Verify the opt-in stereo analysis tap and latest-version handoff in a
 * production worklet with a separately streamed B revision. */
export async function channelProof() {
  const t = new Transport()
  const errors: string[] = []
  t.onerror = (e) => errors.push(e)
  try {
    const { song, track, sources } = testSession(144000)
    track.effects = [
      testEffect('lowShelf', { freq: 738, q: 0.75, gain: 9 }),
      testEffect('notch', { freq: 2722, q: 6 }),
    ]
    const expected = new Renderer(song, sources)
    const l = new Float32Array(4096),
      r = new Float32Array(l.length)
    expected.render(l, r)
    track.gainDb = -120
    t.update(song, sources)
    const windows: Float32Array[][] = []
    const old = t.observeChannel('master', () => errors.push('Replaced tap delivered PCM.'))
    const off = t.observeChannel(track.id, (a, b, rate) => {
      if (a.length !== 4096 || b.length !== a.length || rate !== 48000) errors.push('Wrong spectrum window.')
      windows.push([a, b])
    })
    old()
    if (t.context) throw new Error('Subscription activated a device.')
    await t.play(0)
    await until(() => windows.length >= 4, 'Missing analysis window')
    let delta = 0
    const [a, b] = windows[0]
    if (!a.length || !b.length) throw new Error('Detached an observer snapshot.')
    for (let i = 0; i < l.length; i++) delta = Math.max(delta, Math.abs(l[i] - a[i]), Math.abs(r[i] - b[i]))
    if (delta > 1e-7) throw new Error('Unexpected post-insert spectrum PCM ' + delta)
    const beforePlans = t.diagnostics.plans,
      initialWindows = windows.length
    for (let i = 0; i < 30; i++) {
      const first = track.effects[0]
      const next = {
        ...first,
        params: { ...first.params, freq: i % 2 ? 11200 : 110, q: 3, gain: i % 2 ? 6 : -7 },
      }
      t.update({ ...song, tracks: [{ ...track, effects: [next, track.effects[1]] }] }, sources)
      await new Promise((resolve) => setTimeout(resolve, 13))
    }
    const liveMoves = t.diagnostics.mixerBatches
    if (
      t.diagnostics.plans !== beforePlans ||
      !liveMoves ||
      windows.length < initialWindows + 3 ||
      windows.some((p) => p.some((plane) => plane.some((x) => !Number.isFinite(x) || Math.abs(x) > 4)))
    ) {
      throw new Error('Live controls reset spectrum history or produced invalid samples.')
    }
    t.stop()
    await t.record(0, 0, { preRoll: 0, busId: track.id })
    const before = windows.length
    const printed = await t.finish(13200)
    if (before !== windows.length || printed.pcm.channels[0].some((x) => x !== 0))
      throw new Error('Observer interfered with capture.')
    off()
    t.stop()

    const base = testSession(240000)
    base.left.fill(0.25)
    base.right.fill(-0.125)
    const comparison = structuredClone(base.song)
    const clip = comparison.tracks[0].clips[0]
    if (clip.kind !== 'audio') throw new Error('Bad fixture.')
    clip.assetId = 'reference'
    const remote = {
      rate: 48000,
      channels: [new Float32Array(240000).fill(-0.5), new Float32Array(240000).fill(0.125)],
    }
    const file = recordingWave(remote)
    const reference = await streamSource('reference', file, await inspectPcm(file))
    const files = { ...base.sources, reference }
    t.update(base.song, files)
    let peak = 0
    t.onmeter = (meters) => {
      peak = meters.master[0]
    }
    await t.play(0)
    await until(() => peak === 0.25, 'Missing A output')
    t.compare(comparison, files, 'b')
    await until(() => peak === 0.5 && !t.buffering, 'Missing streamed B output')
    t.switch('difference')
    await until(() => peak === 0.75, 'Difference meter did not observe A minus B')
    t.compare(null, files)
    await until(
      () => peak === 0.25 && !t.diagnostics.bytes && !t.buffering,
      'Reference media were not released',
    )
    t.compare(base.song, files, 'difference')
    await until(() => peak === 0 && t.playing, 'Identical active signals failed to null')
    t.compare(null, files)
    await until(() => peak === 0.25, 'Main did not return after null comparison')
    if (windows.length !== before || t.diagnostics.missingFrames)
      throw new Error('Stale observer or streamed underrun.')
    t.stop()
    const control = testSession(96000)
    control.left.fill(0.25)
    control.right.fill(-0.125)
    const key = testTrack('key')
    key.clips = [testClip('side', 96000)]
    key.effects = [testEffect('limiter', { threshold: 0, lookahead: 5 })]
    control.sources.side = { rate: 48000, channels: [new Float32Array(96000).fill(0.75)] }
    control.song.tracks.push(key)
    control.track.solo = true
    control.track.effects = [testEffect('eq', { gain: 0, freq: 1200, q: 3 })]
    control.track.automation = [
      {
        param: 'gainDb',
        points: [],
        mod: {
          source: 'follower',
          trackId: key.id,
          depth: -12,
          attack: 0,
          release: 0,
        },
      },
    ]
    control.track.macros = [
      {
        id: 'm',
        name: 'Control',
        value: 0.5,
        targets: [
          { param: 'fx:test-eq:freq', amount: 12000 },
          { param: 'gainDb', amount: 6 },
        ],
      },
    ]
    let value = 0,
      frequency = 0,
      audible = 0,
      frame = 0
    t.onmeter = (meters) => {
      const report = meters['mod:audio:gainDb']
      if (report) {
        value = report[0]
        frame = report[1]
        frequency = meters['mod:audio:fx:test-eq:freq']?.[0]
        audible = meters.master[0]
      }
    }
    t.update(control.song, control.sources)
    await t.play(0)
    await until(() => frame > 4000, 'The modulation readout was not sampled.')
    if (value !== -6 || frequency !== 7200 || Math.abs(audible - 0.25 * 10 ** (-6 / 20)) > 1e-7) {
      throw new Error('Wrong control or audio meter ' + JSON.stringify({ value, frequency, frame, audible }))
    }
    t.stop()
    return {
      windows: before,
      liveMoves,
      delta,
      finalMeter: peak,
      modulation: { value, frame, frequency, audible },
      underruns: t.diagnostics.underruns,
      remainingPages: t.diagnostics.blocks,
      errors,
    }
  } finally {
    if (t.recording) await t.finish()
    await t.close()
  }
}
