import * as ort from 'onnxruntime-web/webgpu'
import wasm from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url'
import { hashBytes } from '../storage/hash'
import {
  BINS,
  ELEMENTS,
  FOUR,
  PAIR,
  checkSelection,
  fourRoles,
  type SetName,
  type FourPredictor,
  type FourRole,
  selectModels,
  WINDOWS,
  type Mode,
  type ModelInput,
  type Predictor,
  type PairRole,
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

async function verified(file: ModelInput, role: PairRole) {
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
  private constructor(
    private files: ModelInput[],
    private set: SetName,
  ) {}

  static async create(files: ModelInput[], gpu: boolean, set: SetName = 'pair') {
    checkSelection(files, set)
    const runtime = new Estimator(files, set)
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
    if (this.set === 'pair') {
      const selected = selectModels(this.files)
      return [
        await verified(selected.vocals, 'vocals'),
        await verified(selected.accompaniment, 'accompaniment'),
      ]
    }
    const matched = new Map<FourRole, Uint8Array>()
    for (const file of this.files) {
      const bytes = new Uint8Array(file instanceof ArrayBuffer ? file : await file.arrayBuffer())
      const digest = hashBytes(bytes)
      const role = fourRoles.find((r) => FOUR[r].digest === digest && FOUR[r].size === bytes.length)
      if (!role || matched.has(role))
        throw Error('A four-part model is duplicated or failed its checksum. No graph was loaded.')
      matched.set(role, bytes)
    }
    return fourRoles.map((role) => matched.get(role)!)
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
      const tensors = []
      for (const session of this.sessions) tensors.push(await run(session, input))
      if (this.lost) throw new Error('Graphics device was disconnected.')
      return tensors
    } finally {
      input.dispose()
    }
  }

  private async predictAll(input: Float32Array) {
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

  predict: Predictor = async (input) => {
    if (this.set !== 'pair') throw Error('Wrong separation model set.')
    const [vocals, accompaniment] = await this.predictAll(input)
    return { vocals, accompaniment }
  }

  predictFour: FourPredictor = async (input) => {
    if (this.set !== 'four') throw Error('Wrong separation model set.')
    const [vocals, drums, bass, other] = await this.predictAll(input)
    return { vocals, drums, bass, other }
  }

  async dispose() {
    await Promise.allSettled(this.sessions.map((session) => session.release()))
    this.sessions = []
    this.device?.destroy()
    this.device = undefined
  }
}
