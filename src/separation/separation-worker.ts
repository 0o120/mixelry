import { FOUR_MODEL, MODEL, sourceShape, type JobRequest, type Reply } from './model'
import { separateFour, separatePCM } from './pipeline'
import { Estimator } from './runtime'

const scope = self as unknown as DedicatedWorkerGlobalScope
function send(message: Reply) {
  scope.postMessage(message)
}

scope.onmessage = async ({ data }: MessageEvent<JobRequest>) => {
  let estimator: Estimator | undefined
  try {
    if (data.version !== 1) throw new Error('Unknown separation protocol.')
    sourceShape(data.source)
    const at = performance.now()
    send({ version: 1, progress: 0.01 })
    estimator = await Estimator.create(data.models, data.options.gpu, data.options.set)
    send({ version: 1, progress: 0.14 })
    const job = { progress: (f: number) => send({ version: 1, progress: 0.14 + f * 0.86 }) }
    const result =
      data.options.set === 'four'
        ? await separateFour(data.source, estimator.predictFour, job)
        : await separatePCM(data.source, estimator.predict, job)
    const report = {
      model: data.options.set === 'four' ? FOUR_MODEL : MODEL,
      provider: estimator.provider,
      fallback: estimator.fallback,
      elapsedMs: performance.now() - at,
      rate: result.rate,
      channels: result.channels,
      frames: result.frames,
      windows: result.windows,
      ...result.metrics,
    }
    await estimator.dispose()
    estimator = undefined
    const files =
      'drums' in result
        ? { vocals: result.vocals, drums: result.drums, bass: result.bass, other: result.other }
        : { vocals: result.vocals, accompaniment: result.accompaniment }
    send({ version: 1, result: { report, ...files } })
  } catch (error) {
    await estimator?.dispose().catch(() => undefined)
    send({ version: 1, error: error instanceof Error ? error.message : 'Source estimation failed.' })
  }
}
