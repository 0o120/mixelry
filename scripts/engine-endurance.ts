import { Transport } from '../src/engine/live'
import { mixSession, testEffect } from './engine-fixtures'
import { voiceSettings, VOCAL } from '../src/vocal/settings'
import { appendTake, beginTake, discardTake, finalizeTake, releaseWriter } from '../src/storage'
import { inspectPcm } from '../src/media/pcm'

function summary(values: number[]) {
  const sorted = values.slice().sort((a, b) => a - b)
  const p = (v: number) => (sorted.length ? +sorted[Math.ceil(sorted.length * v) - 1].toFixed(3) : null)
  return { count: sorted.length, p50: p(0.5), p95: p(0.95), p99: p(0.99), max: p(1) }
}

/** Real browser time, muted virtual output. The harness draws, pans and
 * zooms generated waveforms, edits the active graph and exercises the real
 * recording journal. It does not substitute for UI interaction profiling. */
export async function endurance(scenario: string, seconds: number) {
  const vocals = scenario === 'vocal16'
  const recording = scenario === 'tracking' || vocals
  const tracks = recording ? 16 : Number(scenario.slice(3))
  if (![16, 32, 64, 128].includes(tracks)) throw new Error('Invalid stress scenario')
  const { song, sources } = mixSession(tracks, 48000, !recording)
  let tuned = 0,
    activeInserts = 0
  if (vocals) {
    song.chords = [{ id: 'target', root: 9, tick: 0, quality: 'major', inversion: 0 }]
    for (let i = 0; i < 4; i++) {
      const tone = sources['source' + i],
        track = song.tracks[i]
      const fx = testEffect(VOCAL, {
        amount: i ? 85 : 100,
        speed: i ? 45 : 0,
        root: 9,
        scale: 1,
        formant: i === 3 ? 45 : 100,
        follow: i === 2 ? 1 : 0,
      })
      fx.id = 'performance-voice-' + i
      track.effects = [fx]
      if (i === 1)
        track.automation = [
          {
            param: 'fx:' + fx.id + ':amount',
            points: [
              { frame: 0, value: 80, curve: 0 },
              { frame: 48000, value: 100, curve: 0 },
            ],
          },
        ]
      for (let j = 0; j < 48000; j++) {
        const phase = (2 * Math.PI * (230 - i * 7) * j) / 48000
        tone.channels[0][j] = 0.22 * Math.sin(phase) + 0.044 * Math.sin(phase * 2)
        tone.channels[1][j] = -0.8 * tone.channels[0][j]
      }
    }
  }
  if (scenario === 'src32') {
    for (const source of Object.values(sources)) {
      source.rate = 44100
      source.channels = source.channels.map((c) => c.slice(0, 44100))
    }
  }
  const transport = new Transport()
  const errors: string[] = []
  const stats = transport.diagnostics
  let audioPeak = 0,
    reports = 0,
    freeMinimum = 12,
    writeDepth = 0,
    maxDepth = 0
  let pending = Promise.resolve(),
    blocks = 0,
    samples = 0,
    different = 0
  let phaseBreaks = 0,
    previousL = 0,
    previousR = 0
  const omega = (2 * Math.PI * (vocals ? 230 : 997)) / 48000
  const bias = vocals ? 0 : 0.125
  const cos = Math.cos(omega),
    sin = Math.sin(omega)
  let snapshot = song
  let ended = false
  let active = true
  const intervals: number[] = [],
    editTimes: number[] = [],
    writeTimes: number[] = []
  const underrunTimes: number[] = []
  let previousUnderruns = 0
  const projectId = crypto.randomUUID()
  let takeId = ''
  let source: AudioBufferSourceNode | undefined, input: MediaStreamAudioDestinationNode | undefined
  transport.onerror = (problem) => errors.push(problem)
  transport.oncapturestop = (problem) => {
    errors.push(problem)
    active = false
  }
  transport.onended = () => {
    ended = true
    active = false
  }
  transport.onmeter = (meter) => {
    reports++
    if (vocals) {
      const v = meter.vocalInput
      if (v && Math.abs(v[0] - 230) < 1 && v[1] < -40) tuned++
      let active = 0
      for (let i = 0; i < 4; i++) if ((meter['vocal:performance-voice-' + i]?.[0] ?? 0) > 120) active++
      activeInserts = Math.max(activeInserts, active)
    }
    const count = transport.playbackStats?.underrunEvents ?? 0
    if (count > previousUnderruns) {
      if (underrunTimes.length < 64) underrunTimes.push(transport.context?.currentTime ?? -1)
      previousUnderruns = count
    }
    if (recording && stats.freeBuffers) freeMinimum = Math.min(freeMinimum, stats.freeBuffers)
    if (meter.master) audioPeak = Math.max(audioPeak, meter.master[0], meter.master[1])
  }
  const initializing = performance.now()
  transport.update(song, sources)
  await transport.resume()
  const prepareMs = performance.now() - initializing
  const ctx = transport.context!
  if (ctx.sampleRate !== 48000) throw new Error('This benchmark requires a 48 kHz context.')
  if (recording) {
    input = ctx.createMediaStreamDestination()
    const signal = ctx.createBuffer(2, 48000, ctx.sampleRate)
    // Opposite DC offsets identify channels. Consecutive quadrature phases
    // detect missing, duplicated or reordered input even across packets.
    const left = signal.getChannelData(0),
      right = signal.getChannelData(1)
    for (let i = 0; i < signal.length; i++) {
      left[i] = bias + 0.0625 * Math.sin(i * omega)
      right[i] = -bias + 0.0625 * Math.cos(i * omega)
    }
    source = ctx.createBufferSource()
    source.buffer = signal
    source.loop = true
    source.connect(input)
    source.start()
    await transport.input(input.stream, !vocals)
    if (vocals) transport.monitor(true, { ...voiceSettings(song.tracks[0].effects[0]), channel: 0 })
    takeId = await beginTake({
      projectId,
      trackId: 'generated',
      name: 'Generated test',
      start: 0,
      rate: ctx.sampleRate,
      channels: 2,
    })
    transport.onchunk = (pcm, offset, index) => {
      const started = performance.now()
      if (index !== blocks || offset !== samples) errors.push('Nonconsecutive recording offset')
      const [l, r] = pcm.channels
      if (!l || !r) throw new Error('Missing stereo input')
      for (let i = 0; i < l.length; i++) {
        const a = l[i] - bias,
          b = r[i] + bias
        if (Math.abs(a * a + b * b - 0.00390625) > 0.0001) different++
        if (
          samples + i > 0 &&
          (Math.abs(a - (previousL * cos + previousR * sin)) > 0.00025 ||
            Math.abs(b - (previousR * cos - previousL * sin)) > 0.00025)
        )
          phaseBreaks++
        previousL = a
        previousR = b
      }
      blocks++
      samples += l.length
      maxDepth = Math.max(maxDepth, ++writeDepth)
      pending = pending
        .then(async () => {
          await appendTake(takeId, offset, pcm.channels)
          transport.confirmWrite(offset + l.length)
          writeDepth--
          writeTimes.push(performance.now() - started)
        })
        .catch((e) => {
          errors.push(String(e))
          active = false
        })
    }
    await new Promise((resolve) => setTimeout(resolve, 400))
  }
  const canvas = document.createElement('canvas')
  canvas.width = 1280
  canvas.height = 720
  document.body.appendChild(canvas)
  const g = canvas.getContext('2d')!
  const startStats = transport.playbackStats
  const started = performance.now()
  const startContext = ctx.currentTime
  let previous = started,
    nextEdit = started + 1000,
    edits = 0,
    firstReport = started
  if (recording) await transport.record(0, 0, { journalThreshold: 48000 * 2 })
  else await transport.play(0)
  await new Promise<void>((resolve) => {
    function draw() {
      const now = performance.now()
      const elapsed = (now - started) / 1000
      if (
        (ctx.currentTime - startContext >= seconds + 0.05 && elapsed >= seconds) ||
        !active ||
        elapsed > seconds * 1.5 + 10
      ) {
        resolve()
        return
      }
      if (now - firstReport > 30000) {
        console.log(
          'engine',
          scenario,
          'elapsed',
          Math.round(elapsed),
          'seconds',
          samples,
          'captured frames',
          stats.gaps,
          'gaps',
        )
        firstReport = now
      }
      if (elapsed > 0.2) intervals.push(now - previous)
      previous = now
      if (now >= nextEdit) {
        const at = performance.now()
        const rows = snapshot.tracks.slice()
        const i = edits % tracks
        const row = rows[i]
        rows[i] = {
          ...row,
          pan: Math.sin(edits * 0.47) * 0.8,
          clips: row.clips.map((c) => ({ ...c, gainDb: -2 + Math.cos(edits * 0.78) * 2 })),
        }
        snapshot = { ...snapshot, tracks: rows }
        transport.update(snapshot, sources)
        requestAnimationFrame(() => editTimes.push(performance.now() - at))
        nextEdit += 1000
        edits++
      }
      const width = 720 / Math.min(tracks, 32)
      g.fillStyle = '#15191e'
      g.fillRect(0, 0, canvas.width, canvas.height)
      const ratio = 13 + Math.sin(elapsed) * 8
      const first = Math.floor((0.5 + Math.sin(elapsed * 0.26) * 0.5) * (48000 - 1280 * 21))
      g.beginPath()
      for (let row = 0; row < Math.min(32, tracks); row++) {
        const source = sources['source' + ((row + Math.floor(elapsed)) % tracks)].channels[0]
        for (let x = 0; x < 1280; x += 2) {
          const y = width * (row + 0.5 + 2.6 * source[first + Math.floor(ratio * x)])
          g.moveTo(x, width * (row + 0.5))
          g.lineTo(x, y)
        }
      }
      g.strokeStyle = '#79d6ce'
      g.stroke()
      g.fillStyle = '#edf4dc'
      g.fillRect((transport.frame() * 1280) / 48000, 0, 1, 720)
      requestAnimationFrame(draw)
    }
    requestAnimationFrame(draw)
  })
  const elapsed = performance.now() - started
  const contextDuration = ctx.currentTime - startContext
  const playbackStats = transport.playbackStats
  let take: Record<string, unknown> | undefined
  try {
    if (recording) {
      const recorded = await transport.finish()
      await pending
      const final = await finalizeTake(takeId)
      const layout = await inspectPcm(final.blob)
      take = {
        blocks,
        captured: recorded.frames,
        committed: final.info.frames,
        waveFrames: layout.frames,
        channels: layout.channels,
        streamed: recorded.streamed,
        gaps: recorded.gaps,
        journalGaps: final.info.gaps,
        different,
        phaseBreaks,
        freeMinimum,
        maxDepth,
        writeMs: summary(writeTimes),
      }
      if (
        recorded.frames !== samples ||
        layout.frames !== samples ||
        recorded.gaps ||
        final.info.gaps ||
        different ||
        phaseBreaks ||
        samples < ctx.sampleRate * seconds
      ) {
        errors.push('Capture integrity failed')
      }
    } else transport.stop()
    if (
      ended ||
      stats.underruns ||
      stats.faults ||
      stats.interruptions ||
      !audioPeak ||
      contextDuration < seconds
    )
      errors.push('Playback integrity failed')
    if ((playbackStats?.underrunEvents ?? 0) > (startStats?.underrunEvents ?? 0))
      errors.push('Browser reported output underruns')
    if (elapsed / 1000 > contextDuration + Math.max(0.15, seconds * 0.01))
      errors.push('Render clock fell behind wall time')
    if (vocals && (activeInserts !== 4 || tuned < reports * 0.8))
      errors.push('Vocal monitor or rack did not stay active')
    return {
      scenario,
      ...(vocals ? { activeInserts, tuned } : {}),
      tracks,
      isolated: crossOriginIsolated,
      requestedSeconds: seconds,
      elapsedMs: +elapsed.toFixed(1),
      prepareMs,
      contextDuration,
      reports,
      audioPeak,
      edits,
      renderIntervalsMs: summary(intervals),
      editToNextFrameMs: summary(editTimes),
      startStats,
      playbackStats,
      underrunTimes,
      diagnostics: { ...stats },
      take,
      errors,
    }
  } finally {
    if (takeId) {
      await discardTake(takeId)
      await releaseWriter(projectId)
    }
    source?.stop()
    input?.stream.getTracks().forEach((t) => t.stop())
    await transport.close()
  }
}
