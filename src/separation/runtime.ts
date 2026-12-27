import * as ort from 'onnxruntime-web/webgpu'
import wasm from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url'
import { hashBytes } from '../storage/hash'
import {
  BINS,
  ELEMENTS,
  PAIR,
  selectModels,
  WINDOWS,
  type Mode,
  type ModelInput,
  type Predictor,
  type Role,
} from './model'

const dims = [2, 1, WINDOWS, BINS]

function metadata(session: ort.InferenceSession) {
  if (
    session.inputNames.length !== 1 ||
    session.outputNames.length !== 1 ||
    session.inputNames[0] !== 'x' ||
    session.outputNames[0] !== 'y'
  )
    throw new Error('Unexpected separation model inputs.')
  for (const port of [session.inputMetadata[0], session.outputMetadata[0]]) {
    if (
      !port.isTensor ||
      port.type !== 'float32' ||
      port.shape.length !== 4 ||
      port.shape[0] !== 2 ||
      port.shape[2] !== WINDOWS ||
      port.shape[3] !== BINS
    )
      throw new Error('Unexpected separation tensor dimensions.')
  }
}

async function verified(file: ModelInput, role: Role) {
  const bytes = new Uint8Array(file instanceof ArrayBuffer ? file : await file.arrayBuffer())
  if (bytes.length !== PAIR[role].size || hashBytes(bytes) !== PAIR[role].digest)
    throw new Error(
      'The ' + role + ' model checksum differs from the supported release. No graph was loaded.',
    )
  return bytes
}

async function run(session: ort.InferenceSession, x: ort.Tensor) {
  const outputs = await session.run({ x })
  try {
    const tensor = outputs.y
    if (
      !tensor ||
      tensor.type !== 'float32' ||
      tensor.dims.length !== 4 ||
      !dims.every((n, i) => tensor.dims[i] === n) ||
      tensor.data.length !== ELEMENTS
    ) {
      throw new Error('The estimator returned an invalid tensor.')
    }
    const data = tensor.data as Float32Array
    for (let i = 0; i < data.length; i++) {
      if (!Number.isFinite(data[i])) throw new Error('The estimator returned invalid levels.')
    }
    return data.slice()
  } finally {
    for (const tensor of Object.values(outputs)) tensor.dispose()
  }
}

/** The app never evaluates arbitrary ONNX. Verify the exact model bytes
 * first, including their roles. The dedicated worker is disposable. */
export class Estimator {
  provider: Mode = 'wasm'
  fallback?: string
  private sessions: ort.InferenceSession[] = []
  private device?: GPUDevice
  private lost = false
  private constructor(private files: Record<Role, ModelInput>) {}

  static async create(files: ModelInput[], gpu: boolean) {
    const selected = selectModels(files)
    const runtime = new Estimator(selected)
    ort.env.logLevel = 'error'
    ort.env.wasm.proxy = false
    ort.env.wasm.numThreads = 1
    ort.env.wasm.wasmPaths = { wasm: new URL(wasm, import.meta.url).href }
    const params = await runtime.weights()
    if (gpu) {
      try {
        const adapter = await navigator.gpu?.requestAdapter()
        if (adapter) {
          const device = await adapter.requestDevice()
          runtime.device = device
          device.lost.then(() => {
            if (runtime.device === device) runtime.lost = true
          })
          await runtime.start(params, device)
          return runtime
        }
        runtime.fallback = 'WebGPU unavailable'
      } catch {
        await runtime.dispose()
        runtime.fallback = 'WebGPU setup failed'
      }
    }
    await runtime.start(params)
    return runtime
  }

  private async weights() {
    return [
      await verified(this.files.vocals, 'vocals'),
      await verified(this.files.accompaniment, 'accompaniment'),
    ]
  }

  private async start(weights: Uint8Array[], gpu?: GPUDevice) {
    this.provider = gpu ? 'webgpu' : 'wasm'
    this.lost = false
    try {
      for (const bytes of weights) {
        const session = await ort.InferenceSession.create(bytes, {
          executionProviders: gpu ? [{ name: 'webgpu', device: gpu }, 'wasm'] : ['wasm'],
          executionMode: 'sequential',
          graphOptimizationLevel: 'all',
          logSeverityLevel: 3,
        })
        this.sessions.push(session)
        metadata(session)
      }
    } catch (error) {
      await this.dispose()
      throw error
    }
  }

  private async infer(magnitude: Float32Array) {
    if (this.lost) throw new Error('Graphics device was disconnected.')
    const input = new ort.Tensor('float32', magnitude, dims)
    try {
      const vocals = await run(this.sessions[0], input)
      const accompaniment = await run(this.sessions[1], input)
      if (this.lost) throw new Error('Graphics device was disconnected.')
      return { vocals, accompaniment }
    } finally {
      input.dispose()
    }
  }

  predict: Predictor = async (input) => {
    try {
      return await this.infer(input)
    } catch (error) {
      if (this.provider !== 'webgpu') throw error
      await this.dispose()
      this.fallback = 'Graphics processing interrupted'
      await this.start(await this.weights())
      return this.infer(input)
    }
  }

  async dispose() {
    await Promise.allSettled(this.sessions.map((session) => session.release()))
    this.sessions = []
    this.device?.destroy()
    this.device = undefined
  }
}
