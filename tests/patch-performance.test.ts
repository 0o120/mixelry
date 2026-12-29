import { test } from 'node:test'
import assert from 'node:assert/strict'
import { newTrack } from '../src/domain'
import { TempoMap } from '../src/engine/time'
import { VoiceBank } from '../src/engine/voices'

/** Opt-in because CPU measurements should run separately from the broad
 * suite. This probes the renderVoice hot path, without a browser or I/O. */
if (process.env.MX_PATCH_BENCH === '1')
  test('Per-key pressure voice workload', () => {
    const map = new TempoMap([{ tick: 0, bpm: 120 }])
    const block = 128
    const output = new Float64Array(block),
      right = new Float64Array(block)
    for (const count of [8, 32]) {
      const programs = ['default', 'legacy-pressure', 'patch-pressure'].map((name, i) => {
        const t = newTrack('instrument', 'Probe')
        t.instrument!.params.voices = count
        if (i === 2)
          t.patch = { name: 'Voice pressure', columns: 3, pressure: { gainDb: -12, brightness: 0.35 } }
        const bank = new VoiceBank(t, {}, map, 48000, 48000)
        for (let k = 0; k < count; k++) bank.note(27 + k, 60 + (k % 9), 0)
        return { name, bank, values: [] as number[], checksum: 0 }
      })
      let frame = 0
      for (let trial = 0; trial < 31; trial++)
        for (let j = 0; j < programs.length; j++) {
          const index = (j + trial) % programs.length
          const job = programs[index]
          const start = performance.now()
          for (let n = 0; n < 128; n++) {
            if (index && !(n % 8))
              job.bank.control(128 + 27 + ((trial + n) % count), 3 + ((n + trial) % 125), 0)
            output.fill(0)
            right.fill(0)
            job.bank.mix(output, right, frame, 1, block, true, Infinity)
            frame += block
            job.checksum += output[block - 1]
          }
          if (trial >= 6) job.values.push(((performance.now() - start) * 1000) / 128)
        }
      for (const job of programs) {
        assert.ok(Number.isFinite(job.checksum) && job.checksum !== 0)
        job.values.sort((a, b) => a - b)
        console.log(
          'Voices',
          count,
          job.name,
          'microseconds/128-frame block p50',
          job.values[12].toFixed(2),
          'p95',
          job.values[23].toFixed(2),
          'checksum',
          job.checksum.toPrecision(13),
        )
      }
    }
  })
