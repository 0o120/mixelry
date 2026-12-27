import { Transport } from '../src/engine/live'
import { Renderer } from '../src/engine/render'
import type { Recorded } from '../src/engine/protocol'
import { RATE, type Song, type Sources } from '../src/model'
import { testClip, testEffect, testSession, testSong, testTrack } from './engine-fixtures'

const rates = [24000, 44100, 48000, 88200, 96000]
const segment = RATE / 10
const duration = segment * rates.length
const level = 10 ** (-3.5 / 20)

async function timed<T>(promise: Promise<T>) {
  let timer = 0
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = window.setTimeout(() => reject(new Error('Rate verification timeout.')), 6000)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

function fixture(rate: number) {
  const song = testSong(),
    track = testTrack('channel')
  const sources: Sources = Object.create(null)
  const frequencies: number[] = []
  track.trimDb = -3.5
  track.pan = -0.3
  for (let k = 0; k < rates.length; k++) {
    const native = rates[k],
      id = 's' + k
    const hz = Math.min(native, rate) / 3 + k * 33
    frequencies.push(hz)
    const rejected = rate / 2 + 800
    const aliasProbe = native / 2 > rejected + 500
    const l = new Float32Array(native / 10),
      r = new Float32Array(l.length)
    for (let i = 0; i < l.length; i++) {
      const phase = (i * 2 * Math.PI) / native
      const alias = aliasProbe ? Math.sin(rejected * phase) * 0.28 : 0
      l[i] = 0.53 * Math.sin(hz * phase) + alias
      r[i] = -0.35 * Math.cos(hz * phase) - alias
    }
    sources[id] = { rate: native, channels: [l, r] }
    track.clips.push(testClip(id, segment, segment * k))
  }
  song.tracks.push(track)
  return { song, sources, frequencies }
}

function check(take: Recorded, rate: number) {
  if (
    take.frames !== rate / 2 ||
    take.interrupted ||
    take.gaps ||
    take.pcm.channels.length !== 2 ||
    take.pcm.rate !== rate ||
    take.streamed
  )
    throw new Error('Bad internal print at ' + rate + ' Hz')
}
async function print(t: Transport) {
  await timed(t.record(0, 0, { busId: 'master', preRoll: 0 }))
  const take = await timed(t.finish(duration))
  t.stop()
  return take
}
function analytical(take: Recorded, rate: number, frequencies: number[]) {
  check(take, rate)
  let peak = 0,
    error = 0,
    samples = 0
  const [a, b] = take.pcm.channels
  const width = rate / 10
  for (let k = 0; k < frequencies.length; k++) {
    const margin = Math.ceil(rate / 80)
    for (let j = margin; j < width - margin; j++) {
      const phase = (j * 2 * Math.PI * frequencies[k]) / rate
      const i = k * width + j
      const x = a[i] - 0.53 * level * Math.sin(phase)
      const y = b[i] + 0.35 * 0.7 * level * Math.cos(phase)
      peak = Math.max(peak, Math.abs(x), Math.abs(y))
      error += x * x + y * y
      samples += 2
    }
  }
  if (!(peak < 0.00002)) throw new Error('Analytical conversion error ' + peak + ' at ' + rate + ' Hz')
  return { peak, rmsDb: 10 * Math.log10(error / samples) }
}
function compare(take: Recorded, rate: number, song: Song, sources: Sources) {
  check(take, rate)
  const engine = new Renderer(song, sources, rate)
  const l = new Float32Array(take.frames),
    r = new Float32Array(take.frames)
  engine.render(l, r)
  let error = 0,
    peak = 0
  for (let i = 0; i < l.length; i++) {
    error = Math.max(
      error,
      Math.abs(take.pcm.channels[0][i] - l[i]),
      Math.abs(take.pcm.channels[1][i] - r[i]),
    )
    peak = Math.max(peak, Math.abs(l[i]), Math.abs(r[i]))
  }
  if (!(error < 1e-6 && peak > 0.001) || engine.faults)
    throw new Error('Live/offline mismatch at ' + rate + ' Hz, ' + error)
  return { error, latency: engine.latency }
}

/** Deliberately delay UI delivery of the worklet's launch acknowledgement.
 * Across that race a cancelled graph may already have rendered physical
 * samples. Its active bus must switch back and never disappear at prune. */
async function cancellationRace(t: Transport) {
  const { song, sources, left, right } = testSession(RATE * 2)
  left.fill(0.125)
  right.fill(-0.25)
  t.update(song, sources)
  const delivered = new Promise<void>((resolve) => {
    t.onchunk = () => resolve()
  })
  await timed(t.record(0, 0, { preRoll: 0, busId: 'master' }))
  await timed(delivered)
  const next = structuredClone(song)
  next.tracks[0].polarity = true
  const frame = t.renderFrame() + 4800
  const action = t.schedule(next, sources, frame).then(
    () => false,
    (e) => e.name === 'AbortError',
  )
  const until = performance.now() + 240
  while (performance.now() < until) {
    /* hold control-thread message delivery */
  }
  t.cancelSchedule()
  if (!(await action)) throw new Error('Scene cancellation was not delivered.')
  await new Promise((resolve) => setTimeout(resolve, 120))
  const take = await timed(t.finish())
  t.stop()
  t.onchunk = undefined
  const [l, r] = take.pcm.channels
  const switched = l.indexOf(-0.125, frame)
  const restored = l.indexOf(0.125, switched + 1)
  if (take.gaps || switched !== frame || restored <= switched || restored >= l.length - 512) {
    throw new Error(
      'Late cancellation did not restore the active source ' +
        JSON.stringify({ frame, switched, restored, frames: l.length }),
    )
  }
  for (let i = 0; i < l.length; i++) {
    if (l[i] !== (i >= switched && i < restored ? -0.125 : 0.125) || r[i] !== -2 * l[i])
      throw new Error('Invalid tap at ' + i)
  }
  return { switched, restored, frames: l.length }
}

export async function ratesProof() {
  const errors: string[] = [],
    results = []
  let rollback
  for (const requested of [...rates, 'device' as const]) {
    const t = new Transport({ sampleRate: requested })
    t.onerror = (message) => errors.push(message)
    try {
      await t.resume()
      const rate = t.context!.sampleRate
      const { song, sources, frequencies } = fixture(rate)
      t.update(song, sources)
      const abort = new AbortController()
      const refused = t.record(0, 0, { busId: 'master', signal: abort.signal }).then(
        () => false,
        (e) => e.name === 'AbortError',
      )
      abort.abort()
      if (!(await refused) || t.recording) throw new Error('A cancelled arm began a take.')
      const signal = analytical(await print(t), rate, frequencies)
      const fx = structuredClone(song)
      const impulse = new Float32Array(2401)
      impulse[0] = 0.88
      impulse[213] = -0.1
      impulse[900] = 0.07
      const library = { ...sources, ir: { rate: 48000, channels: [impulse] } }
      fx.master.effects = [
        { ...testEffect('convolution', { maxSeconds: 0.01 }), id: 'short', assetId: 'ir' },
        { ...testEffect('convolution', { maxSeconds: 0.03 }), id: 'long', assetId: 'ir' },
        testEffect('amp', { drive: 2, output: -1 }, 0.25),
        testEffect('distortion', { drive: 3, output: -1 }, 0.35),
        testEffect('saturation', { oversample: 4 }, 0),
        testEffect('limiter', { threshold: -1, lookahead: 3 }),
      ]
      t.update(fx, library)
      const changes = t.lowLatency(true)
      const fast = structuredClone(fx)
      for (const e of fast.master.effects) {
        if (e.type === 'convolution') e.enabled = false
        if (e.type === 'limiter') e.params.lookahead = 0
        if (e.type === 'amp' || e.type === 'distortion') e.params.oversample = 1
      }
      const tracking = compare(await print(t), rate, fast, library)
      if (changes.length !== 5 || tracking.latency || t.diagnostics.latency)
        throw new Error('Bypass list or tracking delay incorrect.')
      t.lowLatency(false)
      const full = compare(await print(t), rate, fx, library)
      if (
        !full.latency ||
        t.diagnostics.latency !== full.latency ||
        t.diagnostics.irBanks !== 2 ||
        t.diagnostics.faults ||
        t.diagnostics.missingFrames
      ) {
        throw new Error('Full compensation and diagnostic mismatch ' + JSON.stringify(t.diagnostics))
      }
      results.push({ requested, rate, signal, tracking, full, irBanks: t.diagnostics.irBanks })
      if (requested === RATE && rate === RATE) rollback = await cancellationRace(t)
    } finally {
      if (t.recording) await t.finish()
      await t.close()
    }
  }
  return { rates, results, rollback, errors }
}
