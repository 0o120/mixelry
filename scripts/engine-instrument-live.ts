import { Transport } from '../src/engine/live'
import { Renderer } from '../src/engine/render'
import { makeInstrument } from '../src/engine/instruments'
import { testSong, testTrack } from './engine-fixtures'

/** Isolated MIDI excitation with controller edges in the production
 * processor. No input device or user media. The bus recorder excludes
 * the monitor, so this also checks live vs offline graph timing. */
export async function voicesProof() {
  const errors: string[] = [],
    results = []
  for (const rate of [44100, 48000]) {
    const t = new Transport({ sampleRate: rate })
    t.onerror = (message) => errors.push(message)
    try {
      let maximum = 0,
        minimumPeak = Infinity,
        samples = 0
      const presets = [
        'concert-grand',
        'felt-grand',
        'studio-grand',
        'cedar',
        'steel',
        'paired',
        'rosewood',
        'bronze',
        'tubes',
        'vector',
        'crystal',
        'arc',
        'hollow',
      ]
      for (const name of presets) {
        const song = testSong(),
          track = testTrack('instrument', 'instrument')
        track.instrument = makeInstrument(name)
        track.clips = [
          {
            kind: 'midi',
            id: 'test',
            name: 'Synthetic probe',
            start: 0,
            length: 24000,
            startTick: 0,
            lengthTicks: 960,
            gainDb: 0,
            fadeIn: 0,
            fadeOut: 0,
            controllers: [
              { tick: 73, cc: 64, value: 127, channel: 2 },
              { tick: 97, cc: 1, value: 74, channel: 2 },
              { tick: 145, cc: 74, value: 90, channel: 2 },
              { tick: 189, cc: -1, value: 2511, channel: 2 },
              { tick: 239, cc: 64, value: 0, channel: 2 },
            ],
            notes: [{ id: 'probe', channel: 2, tick: 7, duration: 174, velocity: 104, pitch: 69 }],
          },
        ]
        song.tracks.push(track)
        t.update(song, {})
        await t.record(0, 0, { busId: 'master', preRoll: 0 })
        const take = await t.finish(8800)
        t.stop()
        const n = Math.ceil((8800 * rate) / 48000)
        if (take.frames !== n || take.gaps || take.interrupted || t.diagnostics.faults) {
          throw new Error('Interrupted signal ' + name + '/' + rate + ': ' + JSON.stringify(t.diagnostics))
        }
        const e = new Renderer(song, {}, rate)
        const l = new Float32Array(n),
          r = new Float32Array(n)
        for (let i = 0; i < n; i += 193) e.render(l, r, i, Math.min(n - i, 193))
        let peak = 0
        for (let i = 0; i < n; i++) {
          peak = Math.max(peak, Math.abs(l[i]), Math.abs(r[i]))
          maximum = Math.max(
            maximum,
            Math.abs(l[i] - take.pcm.channels[0][i]),
            Math.abs(r[i] - take.pcm.channels[1][i]),
          )
        }
        if (!(peak > 0.005) || !(maximum < 1e-6))
          throw new Error('Voice mismatch ' + JSON.stringify({ name, peak, maximum, rate }))
        minimumPeak = Math.min(minimumPeak, peak)
        samples += n
      }
      results.push({
        rate,
        presets: presets.length,
        maximum,
        minimumPeak,
        samples,
        quantum: t.diagnostics.quantum,
      })
    } finally {
      if (t.recording) await t.finish()
      await t.close()
    }
  }
  return { results, errors }
}
