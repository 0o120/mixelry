import type { PCM } from '../model'

export const MODEL_RATE = 44100
export const FFT_SIZE = 4096
export const HOP = 1024
export const BINS = 1024
export const WINDOWS = 512
export const OVERLAP = 128
export const ELEMENTS = 2 * WINDOWS * BINS
export const MODEL = 'Spleeter 2stems · sherpa-onnx 7001ba3 · FP32'
export const PAIR = {
  vocals: { size: 39318336, digest: 'bdc16ab6bf6117ddd4842c19e80e40e2be188fc555295064d424616b0224ac97' },
  accompaniment: {
    size: 39318343,
    digest: '671ace17acd3720674a2bc14de32ac6292453dec20d9eb0ba4255d4ad8e3d8c0',
  },
} as const
export type Role = keyof typeof PAIR
export type Mode = 'webgpu' | 'wasm'
export type Options = { gpu: boolean }
export type Report = {
  model: string
  provider: Mode
  fallback?: string
  windows: number
  rate: number
  frames: number
  channels: number
  elapsedMs: number
  reconstructionPeak: number
  voiceRms: number
  accompanimentRms: number
}
export type Result = { vocals: Blob; accompaniment: Blob; report: Report }
export type JobRequest = { version: 1; source: PCM; models: Blob[]; options: Options }
export type Reply = { version: 1 } & ({ progress: number } | { result: Result } | { error: string })
export type Predictions = { vocals: Float32Array; accompaniment: Float32Array }
export type Predictor = (input: Float32Array) => Promise<Predictions>

export function sourceShape(source: PCM) {
  const rate = source.rate
  const channels = source.stream?.channels ?? source.channels.length
  const frames = source.stream?.frames ?? source.channels[0]?.length
  if (channels !== 1 && channels !== 2)
    throw new Error('Choose a mono or stereo source. Print a stereo track from multichannel audio first.')
  if (!Number.isSafeInteger(rate) || rate < 8000 || rate > 192000)
    throw new Error('Source separation supports 8 to 192 kHz. Render a 44.1 or 48 kHz WAV first.')
  if (
    !Number.isSafeInteger(frames) ||
    frames < 1 ||
    frames * channels * 8 > 2 * 1024 ** 4 ||
    (!source.stream && source.channels.some((channel) => channel.length !== frames))
  )
    throw new Error('The source length is invalid or too large for this browser.')
  return { frames, channels, rate }
}

export function selectModels(files: Blob[]) {
  const vocals = files.find((file) => file.size === PAIR.vocals.size)
  const accompaniment = files.find((file) => file.size === PAIR.accompaniment.size)
  if (files.length !== 2 || !vocals || !accompaniment)
    throw new Error('Choose both original FP32 files from the supported Spleeter 2stems release.')
  return { vocals, accompaniment }
}
