import { writeFileSync, readFileSync, mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { execFileSync } from 'node:child_process'

// Synthetic nonmusical signals only. No dependency on a user's music or device input.
export const signalFile = (name: string) => resolve('.test-data', name)
export function wave(rate: number, seconds: number, seed = 148, channels = 2) {
  const n = Math.round(rate * seconds),
    bytes = n * channels * 2
  const buf = Buffer.alloc(44 + bytes)
  buf.write('RIFF')
  buf.writeUInt32LE(36 + bytes, 4)
  buf.write('WAVEfmt ', 8)
  buf.writeUInt32LE(16, 16)
  buf.writeUInt16LE(1, 20)
  buf.writeUInt16LE(channels, 22)
  buf.writeUInt32LE(rate, 24)
  buf.writeUInt32LE(rate * 2 * channels, 28)
  buf.writeUInt16LE(channels * 2, 32)
  buf.writeUInt16LE(16, 34)
  buf.write('data', 36)
  buf.writeUInt32LE(bytes, 40)
  for (let i = 0; i < n; i++) {
    const t = i / rate
    for (let ch = 0; ch < channels; ch++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      const x =
        (seed / 2147483648 - 1) * 0.31 * (0.25 + Math.exp(-(t % 0.64) * 7)) * Math.sin(t * 3 + 0.5) ** 2
      const y = 0.06 * Math.sin(Math.PI * 2 * t * (ch ? 1321 : 997))
      const impulse = i === Math.round(rate * 0.25) + ch * 40
      buf.writeInt16LE(
        Math.round(32767 * (impulse ? (ch ? -0.84 : 0.75) : x + y)),
        44 + (i * channels + ch) * 2,
      )
    }
  }
  return buf
}
export function fixtures() {
  mkdirSync('.test-data', { recursive: true })
  mkdirSync('artifacts', { recursive: true })
  writeFileSync(signalFile('Drift check.wav'), wave(44100, 4))
  writeFileSync(signalFile('Pulse stereo.wav'), wave(48000, 3, 424))
  writeFileSync(signalFile('mic.wav'), wave(48000, 10, 1595, 1))
  execFileSync('ffmpeg', [
    '-v',
    'error',
    '-y',
    '-i',
    signalFile('Pulse stereo.wav'),
    '-c:a',
    'flac',
    signalFile('Pulse stereo.flac'),
  ])
}
export const decodeDownload = (path: string, channels = 2) => {
  const data = execFileSync('ffmpeg', ['-v', 'error', '-i', path, '-c:a', 'pcm_f32le', '-f', 'f32le', '-'], {
    maxBuffer: 100 * 1024 * 1024,
  })
  const samples = new Float32Array(data.buffer, data.byteOffset, data.byteLength / 4)
  const metadata = JSON.parse(
    execFileSync(
      'ffprobe',
      [
        '-v',
        'error',
        '-select_streams',
        'a:0',
        '-show_entries',
        'stream=codec_name,sample_rate,channels,bits_per_raw_sample,bits_per_sample',
        '-of',
        'json',
        path,
      ],
      { encoding: 'utf8' },
    ),
  ).streams[0]
  return { samples, frames: samples.length / channels, metadata }
}
export const fileInput = (name: string, mimeType: string) => ({
  name,
  mimeType,
  buffer: readFileSync(signalFile(name)),
})
