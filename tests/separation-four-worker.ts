/** Optional developer assessment. This worker is absent from the studio build. */
import './separation-four-monitor'
import * as ort from 'onnxruntime-web/webgpu'
import wasm from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url'
import { BINS, ELEMENTS, MODEL_RATE, WINDOWS } from '../src/separation/model'
import { profiles, verify, identify } from './separation-four-model'
import { calibration, features, frames, recover, statistics } from './separation-four-signal'

const scope = self as unknown as DedicatedWorkerGlobalScope & {
  auditMemory?: () => { wasm: number; submits: number }
}
const shape = [2, 1, WINDOWS, BINS]
async function infer(session: ort.InferenceSession, input: ort.Tensor) {
  const outputs = await session.run({ x: input })
  try {
    const y = outputs.y
    if (
      !y ||
      y.type !== 'float32' ||
      y.dims.length !== shape.length ||
      y.dims.some((v, i) => v !== shape[i]) ||
      y.data.length !== ELEMENTS
    )
      throw Error('Unexpected model output.')
    return (y.data as Float32Array).slice()
  } finally {
    for (const t of Object.values(outputs)) t.dispose()
  }
}
scope.onmessage = async ({ data }: { data: { models: ArrayBuffer[]; gpu: boolean; repeat: number } }) => {
  const start = performance.now()
  let device: GPUDevice | undefined
  const sessions: ort.InferenceSession[] = []
  const checkpoints: { label: string; wasm: number; submits: number }[] = []
  const memory = (label: string) =>
    checkpoints.push({ label, ...(scope.auditMemory?.() ?? { wasm: 0, submits: 0 }) })
  async function release() {
    await Promise.allSettled(sessions.splice(0).map((s) => s.release()))
    device?.destroy()
    device = undefined
  }
  try {
    if (data.models.length !== profiles.length || data.repeat < 1 || data.repeat > 12)
      throw Error('Invalid experiment.')
    for (const [i, model] of data.models.entries()) await verify(model, i)
    const verifiedMs = performance.now() - start
    ort.env.logLevel = 'error'
    ort.env.wasm.proxy = false
    ort.env.wasm.numThreads = 1
    ort.env.wasm.wasmPaths = { wasm: new URL(wasm, import.meta.url).href }
    let fallback = ''
    const open = async (gpu: boolean) => {
      if (gpu) {
        const adapter = await navigator.gpu?.requestAdapter()
        if (!adapter) throw Error('No WebGPU adapter.')
        device = await adapter.requestDevice()
      }
      for (const [i, model] of data.models.entries()) {
        const session = await ort.InferenceSession.create(new Uint8Array(model), {
          executionProviders: device ? [{ name: 'webgpu', device }, 'wasm'] : ['wasm'],
          executionMode: 'sequential',
          graphOptimizationLevel: 'all',
          logSeverityLevel: 3,
        })
        sessions.push(session)
        if (
          session.inputNames.length !== 1 ||
          session.outputNames.length !== 1 ||
          session.inputNames[0] !== 'x' ||
          session.outputNames[0] !== 'y'
        )
          throw Error('Unexpected graph binding for ' + profiles[i].name)
        for (const port of [session.inputMetadata[0], session.outputMetadata[0]]) {
          if (
            !port.isTensor ||
            port.type !== 'float32' ||
            port.shape.length !== 4 ||
            port.shape[0] !== 2 ||
            port.shape[2] !== WINDOWS ||
            port.shape[3] !== BINS
          )
            throw Error('Unexpected graph geometry for ' + profiles[i].name)
        }
        memory('open ' + profiles[i].name)
      }
    }
    async function cpu(reason: unknown) {
      fallback = String(reason).slice(0, 130)
      await release()
      await open(false)
    }
    try {
      await open(data.gpu)
    } catch (e) {
      if (!data.gpu) throw e
      await cpu(e)
    }
    const loadedMs = performance.now() - start
    const runs = []
    for (let n = 0; n < data.repeat; n++) {
      const observed = calibration(321 + n * 71)
      const tick = performance.now()
      const signal = features(observed)
      async function predict() {
        const input = new ort.Tensor('float32', signal, shape)
        try {
          const values = []
          for (const [i, session] of sessions.entries()) {
            const running = infer(session, input)
            if (!i) scope.postMessage({ progress: 'predicting' })
            values.push(await running)
            memory('run ' + profiles[i].name)
          }
          return values
        } finally {
          input.dispose()
        }
      }
      let values: Float32Array[]
      try {
        values = await predict()
      } catch (e) {
        if (!device) throw e
        await cpu(e)
        values = await predict()
      }
      const outputs = recover(observed, values)
      const processingMs = performance.now() - tick
      const metrics = statistics(observed, outputs)
      const digests = []
      for (const planes of outputs) {
        const bytes = new Float32Array(frames * 2)
        bytes.set(planes[0])
        bytes.set(planes[1], frames)
        digests.push(await identify(bytes.buffer))
      }
      runs.push({
        seed: 321 + n * 71,
        processingMs,
        elapsedOverDuration: (processingMs * MODEL_RATE) / frames / 1000,
        ...metrics,
        digests,
      })
    }
    const report = {
      frames,
      rate: MODEL_RATE,
      verifiedMs,
      loadedMs,
      provider: device ? 'WebGPU + CPU' : 'CPU',
      fallback,
      checkpoints,
      runs,
    }
    await release()
    scope.postMessage({ report })
  } catch (error) {
    await release()
    scope.postMessage({ error: String(error).slice(0, 240) })
  }
}
