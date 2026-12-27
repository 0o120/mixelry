import { Transport, type WriteMonitorEntry } from '../src/engine/live'
import { testClip, testEffect, testSession, testTrack } from './engine-fixtures'

type Signal = { l: Float32Array; r: Float32Array }
async function until(yes: () => boolean, reason: string) {
  const deadline = performance.now() + 4000
  while (!yes()) {
    if (performance.now() > deadline) throw new Error(reason)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

/** Read actual PCM at a silent post-worklet sink. The reference here is
 * analytic, independent of the renderer and of the editor's saved points. */
export async function writeProof() {
  const errors: string[] = [],
    results = []
  for (const rate of [44100, 48000]) {
    const t = new Transport({ sampleRate: rate })
    t.onerror = (message) => errors.push(message)
    const { song, sources, track, left, right } = testSession(rate * 4, rate)
    left.fill(0.25)
    right.fill(-0.125)
    const key = testTrack('source')
    key.clips = [testClip('detector', 192000)]
    key.effects = [testEffect('limiter', { threshold: 0, lookahead: 5 })]
    sources.detector = { rate, channels: [new Float32Array(rate * 4).fill(0.5)] }
    track.solo = true
    track.automation = [
      {
        param: 'gainDb',
        points: [{ frame: 0, value: -2, curve: 0 }],
        lfo: { shape: 'square', depth: 1, periodTicks: 9600 },
        mod: { source: 'follower', trackId: key.id, depth: -4, attack: 0, release: 0 },
      },
    ]
    track.macros = [{ id: 'gain', name: 'Level', value: 0.5, targets: [{ param: 'gainDb', amount: 2 }] }]
    song.tracks.push(key)
    const expected = JSON.stringify(song)
    t.update(song, sources)
    let tap: AudioWorkletNode | undefined
    try {
      await t.resume()
      const ctx = t.context!
      await ctx.audioWorklet.addModule('./probe.js')
      tap = new AudioWorkletNode(ctx, 'probe', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [2],
      })
      t.output!.connect(tap)
      tap.connect(ctx.destination)
      let ready = false,
        result: Signal | undefined
      tap.port.onmessage = (e) => {
        if (e.data === 'ready') ready = true
        if (e.data?.l) result = e.data
      }
      tap.port.postMessage(Math.round(rate * 0.7))
      await until(() => ready, 'Probe did not arm')
      let reached = false,
        latest = 0
      t.onmeter = (levels) => {
        const report = levels['mod:audio:gainDb']
        if (report && report[1] > 9000 && report[1] < 23000 && Math.abs(report[0] + 22) < 1e-7) reached = true
        latest = levels.master[0]
      }
      await t.play(0)
      const entry: WriteMonitorEntry = {
        trackId: track.id,
        param: 'gainDb',
        value: -2,
        trim: false,
        start: 8000,
        end: 26000,
        min: -60,
        max: 12,
        pass: 0,
      }
      t.writeMonitor([entry])
      for (let i = 1; i <= 200; i++) t.writeMonitor([{ ...entry, value: -2 - i / 10 }])
      await until(() => !!result, 'The monitoring probe did not receive a complete buffer.')
      let error = 0,
        step = 0
      const l = result!.l,
        r = result!.r
      for (let i = 0; i < l.length; i++) {
        const frame = (i * 48000) / rate
        if (i) step = Math.max(step, Math.abs(l[i] - l[i - 1]))
        if (
          (frame >= entry.start && frame < entry.start + 241) ||
          (frame > entry.end - 241 && frame < entry.end)
        )
          continue
        const gain = 10 ** ((frame < entry.start || frame >= entry.end ? -2 : -22) / 20)
        error = Math.max(error, Math.abs(l[i] - 0.25 * gain), Math.abs(r[i] + 0.125 * gain))
      }
      const d = t.diagnostics
      if (!reached || d.writePlans !== 1 || d.writeMoves !== 200 || !(error < 1e-7 && step < 0.004)) {
        throw new Error(
          'Incorrect live automation ' + JSON.stringify({ error, reached, step, diagnostics: d }),
        )
      }
      const now = t.frame()
      t.writeMonitor([{ ...entry, start: now, end: 190000, value: -30 }])
      await until(() => latest > 0 && latest < 0.01, 'Write value was not held')
      t.writeMonitor([])
      await until(() => latest > 0.19, 'Cancelling did not restore the original lane')
      if (JSON.stringify(song) !== expected || t.diagnostics.faults)
        throw new Error('Live writing modified the project snapshot.')
      t.stop()
      const detector = structuredClone(song)
      const source = detector.tracks[0]
      source.automation = []
      source.macros = []
      source.effects = [
        {
          ...testEffect('compressor', { threshold: 0, ratio: 4, attack: 0.0001, release: 0.005 }),
          sidechain: key.id,
        },
      ]
      t.update(detector, sources)
      let reduction = 0
      t.onmeter = (levels) => {
        reduction = levels['gr:test-compressor']?.[0] ?? 0
        latest = levels.master[0]
      }
      await t.play(0)
      await until(() => latest === 0.25, 'Unexpected initial gain on the live detector')
      t.writeMonitor([
        {
          ...entry,
          param: 'fx:test-compressor:threshold',
          min: -80,
          max: 0,
          start: t.frame(),
          end: 190000,
          value: 20 * Math.log10(0.5) - 24,
        },
      ])
      await until(
        () => Math.abs(reduction - 18) < 1e-5 && Math.abs(latest - 0.25 * 10 ** (-18 / 20)) < 1e-7,
        'The live detector did not follow the written threshold',
      )
      const measured = reduction
      t.writeMonitor([])
      await until(
        () => latest > 0.24999 && reduction < 0.001,
        'The sidechain release did not settle after cancelling',
      )
      t.stop()
      results.push({
        rate,
        samples: l.length,
        error,
        step,
        moves: d.writeMoves,
        reached,
        reduction: measured,
      })
    } finally {
      tap?.disconnect()
      await t.close()
    }
  }
  return { results, errors }
}
