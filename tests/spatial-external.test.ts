import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
import { layouts, layoutKeys } from '../src/spatial/model'
import { renderSpatial } from '../src/spatial/render'
import { spatialFixture } from './spatial-fixtures'

function command(executable: string, args: string[], input: Buffer) {
  const result = spawnSync(executable, ['-v', 'error', '-i', 'pipe:0', ...args], { input, windowsHide: true })
  if (result.error) throw result.error
  assert.equal(result.status, 0, result.stderr.toString())
  return result.stdout
}

test(
  'independent FFmpeg layout recognition and exact signed impulse decode across 12 deliveries',
  { skip: process.env.MX_SPATIAL_FFMPEG !== '1' },
  async () => {
    for (const layout of layoutKeys)
      for (const bits of [24, 32] as const) {
        const f = await spatialFixture(layout)
        const report = await renderSpatial(f.song, f.sources, {
          action: 'bed',
          profileId: f.profile.id,
          bits,
        })
        const data = Buffer.from(await report.blob!.arrayBuffer())
        const info = command('ffprobe', ['-show_streams', '-of', 'json'], data)
        const stream = JSON.parse(info.toString()).streams[0]
        assert.equal(stream.channel_layout, layout)
        assert.equal(stream.codec_name, bits === 24 ? 'pcm_s24le' : 'pcm_f32le')
        assert.equal(stream.channels, layouts[layout].length)
        assert.equal(+stream.sample_rate, 48000)
        const out = command('ffmpeg', ['-map', '0:a:0', '-c:a', 'pcm_f32le', '-f', 'f32le', 'pipe:1'], data)
        assert.equal(out.length, f.frames * stream.channels * 4)
        for (let i = 0; i < f.frames; i++)
          for (let c = 0; c < stream.channels; c++)
            assert.equal(out.readFloatLE((i * stream.channels + c) * 4), f.planes[c][i])
      }
  },
)
