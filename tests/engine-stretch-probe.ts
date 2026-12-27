import { stretch, stretchFile, stretchTogether, warmStretch, type StretchTake } from '../src/engine/stretch'
import { Transport } from '../src/engine/live'
import { testSession } from '../scripts/engine-fixtures'
import { inspectPcm, recordingWave, waveHeader } from '../src/media/pcm'
import { BLOCK_FRAMES, readWindow, streamSource } from '../src/media/stream'
import type { PCM } from '../src/model'

function coded(rate: number, n: number): PCM {
  const channels = Array.from({ length: 2 }, (_, c) =>
    Float32Array.from({ length: n }, (_, i) => 0.24 * Math.sin((i * Math.PI * 2 * (997 + c * 137)) / rate)),
  )
  return { rate, channels }
}

async function descriptor(file: Blob): Promise<PCM> {
  const layout = await inspectPcm(file)
  return {
    rate: layout.rate,
    channels: Array.from({ length: layout.channels }, () => Float32Array.of(NaN)),
    stream: {
      id: 'test',
      frames: layout.frames,
      channels: layout.channels,
      blockSize: BLOCK_FRAMES,
      previewStride: 256,
      blob: file,
      layout,
    },
  }
}

async function linkedProbe() {
  const rate = 48000,
    n = 117000
  let seed = 123
  const a = Float32Array.from({ length: n }, (_, i) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return 0.25 * Math.sin(i * 0.187222) + 0.16 * Math.cos(i * 0.03018) + 0.17 * (seed / 2147483648 - 1)
  })
  const b = Float32Array.from({ length: n }, (_, i) => 0.67 * (a[i - 13] ?? 0) + 0.023 * Math.sin(0.0571 * i))
  const other = Float32Array.from({ length: n }, (_, i) => 0.12 * Math.sin(0.079 * i))
  async function take(input: Float32Array[], startNative: number, stream: boolean): Promise<StretchTake> {
    const channels = input.map((plane) => {
      const channel = new Float32Array(n + startNative + 100).fill(1.5)
      channel.set(plane, startNative)
      return channel
    })
    const pcm = { rate, channels }
    return {
      startNative,
      endNative: startNative + n,
      pcm: stream ? await descriptor(recordingWave(pcm)) : pcm,
    }
  }
  const takes = [
    await take([a], 73, true),
    await take([b], 3, false),
    await take([a.map((v) => -v), b.map((v) => -v)], 811, true),
    await take([other, other.map((v) => -v), b, a], 17, false),
  ]
  const plan = { length: Math.round(1.25 * n), semitones: 0 }
  const stop = new AbortController()
  const aborted = await stretchTogether(takes, plan, {
    signal: stop.signal,
    progress: (p) => {
      if (p > 0.47 && p < 1) stop.abort()
    },
  }).then(
    () => false,
    (e) => e.name === 'AbortError',
  )
  if (!aborted) throw new Error('Group cancellation was not honored.')
  const files = await stretchTogether(takes, plan)
  const data = await Promise.all(
    files.map(async (file) => {
      const pcm = await descriptor(file)
      if (pcm.rate !== rate || pcm.stream!.frames !== plan.length) throw new Error('Misaligned group member')
      return readWindow(pcm.stream!, 0, plan.length)
    }),
  )
  const [[x], [y], [nx, ny], [z, nz, yy, xx]] = data
  let residual = 0
  for (let i = 0; i < x.length; i++) {
    residual = Math.max(
      residual,
      Math.abs(x[i] + nx[i]),
      Math.abs(y[i] + ny[i]),
      Math.abs(z[i] + nz[i]),
      Math.abs(x[i] - xx[i]),
      Math.abs(y[i] - yy[i]),
    )
  }
  let correlation = -1,
    lag = 0
  for (let k = 0; k < 35; k++) {
    let l = 0,
      r = 0,
      cross = 0
    for (let i = 14000; i < x.length - 14000; i++) {
      l += x[i] ** 2
      r += y[i + k] ** 2
      cross += x[i] * y[i + k]
    }
    const score = cross / Math.sqrt(l * r)
    if (score > correlation) {
      correlation = score
      lag = k
    }
  }
  if (x[0] !== a[0] || y[plan.length - 1] !== b[n - 1] || residual || lag !== 13 || !(correlation > 0.98)) {
    throw new Error('Linked channel error ' + JSON.stringify({ residual, lag, correlation }))
  }
  return { aborted, layouts: data.map((c) => c.length), frames: plan.length, residual, lag, correlation }
}

function estimate(data: Float32Array, rate: number) {
  let first = 0,
    last = 0,
    n = 0
  for (let i = 1; i < data.length; i++)
    if (data[i] > 0 && data[i - 1] <= 0) {
      last = i - data[i] / (data[i] - data[i - 1])
      if (!n++) first = last
    }
  return ((n - 1) * rate) / (last - first)
}

/** Repeated source parts keep the generated fixture small. The file
 * processor still reads and transforms the entire selected duration. */
async function longProbe() {
  const rate = 48000,
    seconds = 360,
    frames = rate * seconds
  const period = new Float32Array(rate * 2)
  for (let i = 0; i < rate; i++) {
    period[i * 2] = 0.13 * Math.sin((i * 2 * Math.PI * 997) / rate)
    period[i * 2 + 1] = -period[i * 2]
  }
  const block = new Blob([period])
  const first = period.slice(),
    last = period.slice()
  first[127 * 2] = 1
  first[127 * 2 + 1] = -1
  last[(rate - 101) * 2] = 1
  last[(rate - 101) * 2 + 1] = -1
  const source = new Blob(
    [
      waveHeader({ rate, channels: 2, frames, bits: 32 }),
      first,
      ...Array.from({ length: seconds - 2 }, () => block),
      last,
    ],
    { type: 'audio/wav' },
  )
  const pcm = await descriptor(source)
  const start = 17,
    end = frames - 13,
    length = Math.round((end - start) * 1.25)
  let updates = 0,
    prior = 0
  const began = performance.now()
  const output = await stretchFile(
    pcm,
    start,
    end,
    { length, semitones: 0 },
    {
      progress(f) {
        if (f < prior || f > 1) throw new Error('Invalid progress')
        prior = f
        updates++
      },
    },
  )
  const printMs = performance.now() - began
  const layout = await inspectPcm(output)
  if (
    layout.frames !== length ||
    layout.rate !== rate ||
    !layout.float ||
    layout.channels !== 2 ||
    source.size + output.size <= 256 * 1024 ** 2 ||
    prior !== 1
  )
    throw new Error('Unexpected long output layout.')
  const reopened = await streamSource('verified', output, layout)
  let stereo = 0,
    hzError = 0
  const impulses = []
  for (const origin of [0, 2 * rate, Math.floor(length / 2) - 197, length - 2 * rate, length - rate]) {
    const [l, r] = await readWindow(reopened.stream!, origin, origin + rate)
    let peak = 0
    for (let i = 0; i < l.length; i++) {
      stereo = Math.max(stereo, Math.abs(l[i] + r[i]))
      if (Math.abs(l[i]) > Math.abs(l[peak])) peak = i
    }
    if (origin === 0 || origin === length - rate) {
      const reference = origin === 0 ? (127 - start) * 1.25 : (frames - 101 - start) * 1.25
      impulses.push({ at: peak + origin, height: Math.abs(l[peak]), error: peak + origin - reference })
    } else hzError = Math.max(hzError, Math.abs(estimate(l, rate) - 997))
  }
  if (stereo || !(hzError < 1) || impulses.some((p) => p.height < 0.16 || Math.abs(p.error) > 100)) {
    throw new Error('Long signal error ' + JSON.stringify({ stereo, hzError, impulses }))
  }
  return {
    inputBytes: source.size,
    outputBytes: output.size,
    length,
    printMs,
    updates,
    stereo,
    hzError,
    impulses,
  }
}

async function warmProof() {
  const pcm = coded(48000, 12000)
  const options = { length: 15000, semitones: 0 }
  const began = performance.now()
  const expected = await stretch(pcm, options)
  const coldMs = performance.now() - began
  const elapsed: number[] = []
  for (let j = 0; j < 7; j++) {
    warmStretch()
    const start = performance.now()
    const actual = await stretch(pcm, options)
    elapsed.push(performance.now() - start)
    for (let c = 0; c < 2; c++)
      if (!expected.channels[c].every((x, i) => x === actual.channels[c][i]))
        throw new Error('A reused worker retained state.')
  }
  return { coldMs, reusedMedianMs: elapsed.sort((a, b) => a - b)[3] }
}

async function handlesProof() {
  let maximum = 0
  for (const [n, length] of [
    [2, 16],
    [64, 1024],
    [1024, 64],
    [2048, 32768],
  ]) {
    const pcm = coded(48000, n + 40)
    const options = { length, semitones: 0 }
    const native = { rate: pcm.rate, channels: pcm.channels.map((x) => x.slice(17, 17 + n)) }
    const expected = await stretch(native, options)
    const takes = await Promise.all(
      pcm.channels.map(async (plane, c) => {
        const mono = { rate: pcm.rate, channels: [plane] }
        return {
          pcm: c === 0 ? mono : await descriptor(recordingWave(mono)),
          startNative: 17,
          endNative: 17 + n,
        }
      }),
    )
    const files = await stretchTogether(takes, options)
    for (let c = 0; c < files.length; c++) {
      const result = await descriptor(files[c])
      const [x] = await readWindow(result.stream!, 0, length)
      if (x[0] !== native.channels[c][0] || x[length - 1] !== native.channels[c][n - 1])
        throw new Error('A handle endpoint changed.')
      for (let i = 0; i < length; i++) maximum = Math.max(maximum, Math.abs(x[i] - expected.channels[c][i]))
    }
  }
  if (maximum !== 0) throw new Error('Linked handle transfer changed the result.')
  return maximum
}

async function previewProof(streamed: boolean) {
  const t = new Transport()
  const { song, sources, left, right } = testSession(6 * 48000)
  for (let i = 0; i < left.length; i++) {
    left[i] = 0.25 * Math.sin((2 * Math.PI * 997 * i) / 48000)
    right[i] = i < 48000 * 2.25 ? 0.125 : -0.125
  }
  if (streamed) sources.fixture = await descriptor(recordingWave(sources.fixture))
  if (sources.fixture.stream) sources.fixture.stream.id = 'fixture'
  const resized = structuredClone(song)
  const clip = resized.tracks[0].clips[0]
  if (clip.kind !== 'audio') throw new Error('Missing fixture clip')
  clip.speed = 0.5
  clip.length *= 2
  t.update(song, sources)
  let tap: AudioWorkletNode | undefined
  let timeout = 0
  try {
    await t.resume()
    const ctx = t.context!
    const output = t.output!
    output.disconnect()
    await ctx.audioWorklet.addModule('./stretch-sink.js')
    tap = new AudioWorkletNode(ctx, 'stretch-sink', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [2],
    })
    output.connect(tap)
    tap.connect(ctx.destination)
    const sink = tap
    const report = await new Promise<{
      changeMs: number
      restoreMs: number
      hz: number
      gap: number
      callbackMs: number
      updateMs: number
    }>((resolve, reject) => {
      let start = 0,
        callbackMs = -1,
        updateMs = -1,
        changeMs = -1,
        restoreMs = -1,
        hz = 0
      timeout = window.setTimeout(
        () =>
          reject(
            new Error(
              'Unfinished pitch-preview transition ' +
                JSON.stringify({ streamed, changeMs, restoreMs, hz, diagnostics: t.diagnostics }),
            ),
          ),
        6000,
      )
      t.onerror = (message) => reject(new Error(message))
      sink.port.onmessage = ({ data }) => {
        if (data === 'playing') {
          start = performance.now()
          t.update(resized, sources, { stretchPreview: [clip.id] })
          updateMs = performance.now() - start
        } else if (data.changed) {
          changeMs = performance.now() - start
          callbackMs = (data.pending * 1000) / ctx.sampleRate
        } else if (data.signal) {
          hz = estimate(data.signal, ctx.sampleRate)
          start = performance.now()
          t.update(song, sources)
        } else if (data === 'restore') restoreMs = performance.now() - start
        else if (data.done) resolve({ changeMs, restoreMs, hz, gap: data.gap, callbackMs, updateMs })
      }
      void t.play(3 * 48000).catch(reject)
    })
    if (
      !(report.changeMs >= 0 && report.restoreMs >= 0 && Math.abs(report.hz - 997) < 1) ||
      report.gap ||
      t.diagnostics.missingFrames ||
      t.diagnostics.faults
    )
      throw new Error('Incorrect live stretch ' + JSON.stringify({ report, diagnostics: t.diagnostics }))
    return { streamed, ...report }
  } finally {
    clearTimeout(timeout)
    tap?.disconnect()
    t.stop()
    await t.close()
  }
}

export async function probe(long: boolean) {
  const live = [await previewProof(false), await previewProof(true)]
  const startup = await warmProof()
  const rate = 44100,
    n = 191237,
    pcm = coded(rate, n)
  const file = recordingWave(pcm)
  const streamed = await descriptor(file)
  const options = {
    length: 239090,
    quality: 'studio' as const,
    semitones: 0,
    anchors: [{ source: 110129, frame: 151603 }],
  }
  const start = 101,
    end = n - 103
  const cancelled = new AbortController()
  let cancelledAt = 0
  const stopped = await stretchFile(streamed, start, end, options, {
    signal: cancelled.signal,
    progress(p) {
      if (p > 0.72 && p < 1) {
        cancelledAt = p
        cancelled.abort()
      }
    },
  }).then(
    () => false,
    (e) => e.name === 'AbortError',
  )
  if (!stopped || !cancelledAt) throw new Error('The active worker did not cancel.')
  warmStretch()
  const expected = await stretch({ rate, channels: pcm.channels.map((c) => c.slice(start, end)) }, options)
  let maximum = 0
  for (const source of [pcm, streamed]) {
    const result = await stretchFile(source, start, end, options)
    const check = await descriptor(result)
    const planes = await readWindow(check.stream!, 0, options.length)
    for (let c = 0; c < planes.length; c++)
      for (let i = 0; i < options.length; i++) {
        maximum = Math.max(maximum, Math.abs(planes[c][i] - expected.channels[c][i]))
      }
  }
  if (maximum || pcm.channels[0].length !== n) throw new Error('Worker slice mismatch ' + maximum)
  return {
    live,
    startup,
    maximum,
    cancelledAt,
    linked: await linkedProbe(),
    handleError: await handlesProof(),
    long: long ? await longProbe() : undefined,
  }
}
