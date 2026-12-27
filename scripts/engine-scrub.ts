import { Transport } from '../src/engine/live'
import { inspectPcm, recordingWave } from '../src/media/pcm'
import { streamSource } from '../src/media/stream'
import { testSession } from './engine-fixtures'
import type { Meters } from '../src/engine/render'

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
async function within<T>(task: Promise<T>): Promise<T> {
  return Promise.race([
    task,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error('Scrub operation timed out.')), 5000),
    ),
  ])
}

export async function scrubProof() {
  const t = new Transport()
  const errors: string[] = []
  t.onerror = (message) => errors.push(message)
  const { song, sources, track, left, right, clip } = testSession(240000)
  const file = recordingWave(sources.fixture)
  const source = await streamSource('fixture', file, await inspectPcm(file))
  const options = { clipIds: [clip.id], gainDb: 0 }
  track.gainDb = -120
  song.master.gainDb = -120
  const library = { fixture: source }
  t.update(song, library)
  t.seek(4321)
  const start = t.beginScrub(20000, 1, options)
  if (!t.scrubbing) throw new Error('Preview flag was not synchronous.')
  t.scrub(40000, -2)
  const cancel = await t.endScrub()
  await start
  if (cancel !== 4321 || t.scrubbing || t.playing)
    throw new Error('Cold cancellation changed the playback cursor.')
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
  let meter = 0
  t.onmeter = (readings: Meters) => {
    meter = Math.max(meter, readings.scrub?.[0] ?? 0)
  }
  let error = 0
  const results: number[] = []
  for (const sign of [1, -1]) {
    const level = sign > 0 ? 1 : 0.5
    if (sign < 0) {
      const next = { ...song, tracks: [{ ...track, clips: [{ ...clip, gainDb: 20 * Math.log10(level) }] }] }
      const plans = t.diagnostics.plans
      t.update(next, library)
      await t.resume()
      if (t.diagnostics.plans !== plans) throw new Error('A clip gain gesture rebuilt the graph.')
    }
    const ready = new Promise<void>((resolve) => {
      probe.port.onmessage = (e) => {
        if (e.data === 'ready') resolve()
      }
    })
    probe.port.postMessage(4096)
    await within(ready)
    const received = new Promise<{ l: Float32Array; r: Float32Array }>((resolve) => {
      probe.port.onmessage = (e) => {
        if (e.data.l) resolve(e.data)
      }
    })
    const frame = sign === 1 ? 16111 : 131682
    await within(t.beginScrub(frame, sign, options))
    const data = await within(received)
    for (let i = 400; i < data.l.length; i++) {
      // Index zero at the relocation boundary is silent. The sink arms on
      // the first nonzero frame, one sample into the raised cosine.
      const sample = frame + sign * (i + 1)
      error = Math.max(
        error,
        Math.abs(data.l[i] - level * left[sample]),
        Math.abs(data.r[i] - level * right[sample]),
      )
    }
    const refused = await t.record(0, 0, { busId: track.id }).then(
      () => false,
      () => true,
    )
    if (!refused) throw new Error('Recording began while scrubbing.')
    for (let j = 0; j < 80; j++) t.scrub(3000 + j * 1703, (j % 4) - 1.5)
    t.scrub(55001, 0)
    await delay(100)
    if (t.scrubFrame() !== 55001) throw new Error('Stale parked scrub position ' + t.scrubFrame())
    results.push(await within(t.endScrub(sign === 1 ? 31501 : undefined)))
  }
  if (error > 1e-6 || !meter || results.some((x) => x !== 31501))
    throw new Error('Dry scrub signal mismatch ' + JSON.stringify({ error, meter, results }))
  const back = await within(t.jog(31501, -6512, options))
  if (back !== 24989 || t.frame() !== 24989 || t.scrubbing)
    throw new Error('Reverse jog landed on wrong boundary.')
  await t.play(0, { continuous: true })
  await delay(130)
  await within(t.beginScrub(176000, 1, options))
  await delay(140)
  const held = await within(t.endScrub())
  if (held > 12000 || !t.playing) throw new Error('Escape did not restore held playback.')
  await delay(150)
  if (t.buffering || t.frame() <= held) throw new Error('Streamed playback did not resume.')
  t.stop()
  probe.disconnect()
  await t.close()
  return { cancel, results, meter, back, held, error, gaps: t.diagnostics.missingFrames, errors }
}
