import { decodePcm, recordingWave } from './media/pcm'
import { compareSamples, type CheckSummary } from './version-signal'
import type { PCM } from './model'

export type Input = { a: Blob; b: Blob; gainDb: number }
export type Result = { a: PCM; b: PCM; summary: CheckSummary; difference: Blob }
export type Answer = Result | { error: string }
self.onmessage = async ({ data }: MessageEvent<Input>) => {
  try {
    const [a, b] = await Promise.all([decodePcm(data.a), decodePcm(data.b)])
    if (a.bits !== 32 || b.bits !== 32) throw Error('Comparison requires two 32-bit float prints.')
    const { delta, summary } = compareSamples(a.pcm, b.pcm, data.gainDb)
    const value: Result = { a: a.pcm, b: b.pcm, summary, difference: recordingWave(delta) }
    const transfer = [...a.pcm.channels, ...b.pcm.channels, ...summary.traces].map((ch) => ch.buffer)
    self.postMessage(value, { transfer })
  } catch (error) {
    self.postMessage({ error: (error as Error).message } satisfies Answer)
  }
}
