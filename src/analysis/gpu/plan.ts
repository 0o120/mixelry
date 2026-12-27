import { weights, type WindowType } from '../fft'
import { stereoClip } from '../../channels'
import type { Region } from '../read'
import { hzAt, spectrum, type Tile, type TileRequest } from '../spectrum'
import { RATE, type Job } from '../../model'
import { planGeometry, shader } from './kernel'
import { readPlanes } from './planes'

// TypeScript 6 includes WebGPU flag types but omits these WebIDL
// namespaces. Use the browser's constants and keep this declaration local.
declare const GPUShaderStage: { readonly COMPUTE: GPUShaderStageFlags }
declare const GPUMapMode: { readonly READ: GPUMapModeFlags }
declare const GPUBufferUsage: Readonly<
  Record<'STORAGE' | 'UNIFORM' | 'COPY_DST' | 'COPY_SRC' | 'MAP_READ' | 'QUERY_RESOLVE', GPUBufferUsageFlags>
>

export const SCRATCH_LIMIT = 16 * 1024 ** 2
const MAX_INPUT = 512 * 1024

export type Metrics = {
  viewsMs: number
  setupMs: number
  uploadMs: number
  submitMs: number
  waitMs: number
  copyMs: number
  computeMs?: number
  uploadBytes: number
  readBytes: number
  deviceBytes: number
  calls: number
  submissions: number
}
export type GpuTile = { tile: Tile; metrics: Metrics }

export function bandsFor(request: TileRequest) {
  const { fft: n, rows } = request
  const result = new Uint32Array(rows * 2)
  for (let row = 0; row < rows; row++) {
    const low = Math.min(n / 2, Math.max(0, Math.round((hzAt(request, (row + 1) / rows) * n) / RATE)))
    const high = Math.min(n / 2 + 1, Math.max(low + 1, Math.round((hzAt(request, row / rows) * n) / RATE)))
    result[row * 2] = low
    result[row * 2 + 1] = high
  }
  return result
}

export function tilePlan(request: TileRequest) {
  const { fft: n, from, to, columns, rows } = request
  planGeometry(n)
  if (
    !Number.isSafeInteger(rows) ||
    !Number.isSafeInteger(columns) ||
    rows < 1 ||
    columns < 1 ||
    rows * columns > 2 ** 21 ||
    !Number.isFinite(from) ||
    !Number.isFinite(to) ||
    to <= from ||
    request.maxHz <= request.minHz
  ) {
    throw new Error('Invalid spectrum request.')
  }
  const stride = (to - from) / columns
  const cap = Math.max(1, Math.min(512, Math.floor(SCRATCH_LIMIT / (n * 8)), Math.floor(MAX_INPUT / stride)))
  const windows = []
  for (let start = 0; start < columns; start += cap) {
    const width = Math.min(cap, columns - start)
    const base = Math.round(from + (start + 0.5) * stride - n / 2)
    const length = Math.ceil((width - 1) * stride) + n + 2
    const offsets = Uint32Array.from(
      { length: width },
      (_, j) => Math.round(from + (start + j + 0.5) * stride - n / 2) - base,
    )
    windows.push({ start, width, base, length, offsets })
  }
  return { windows, stride }
}

export function coefficients(n: number, window: WindowType) {
  const shape = weights(n, window)
  const correction = 1 / shape.reduce((sum, w) => sum + w, 0)
  const taper = new Float32Array(n + 1)
  taper.set(shape)
  taper[n] = correction * correction
  const roots = new Float32Array(n)
  for (let i = 0; i < n / 2; i++) {
    roots[i * 2] = Math.cos((-2 * Math.PI * i) / n)
    roots[i * 2 + 1] = Math.sin((-2 * Math.PI * i) / n)
  }
  return { taper, roots }
}

function stats(): Metrics {
  return {
    viewsMs: 0,
    setupMs: 0,
    uploadMs: 0,
    submitMs: 0,
    waitMs: 0,
    copyMs: 0,
    uploadBytes: 0,
    readBytes: 0,
    deviceBytes: 0,
    calls: 0,
    submissions: 0,
  }
}

const now = () => performance.now()
const align8 = (size: number) => Math.ceil(size / 8) * 8

/** One nonconcurrent plan. Reuses storage and staging buffers, and derives
 * all bind groups from fixed project-independent shader layouts. */
export class SpectralGpu {
  private readonly geometry: ReturnType<typeof planGeometry>
  private readonly layout: GPUBindGroupLayout
  private readonly programs: GPUComputePipeline[] = []
  private readonly allocated: GPUBuffer[] = []
  private group?: GPUBindGroup
  private query?: GPUQuerySet
  private currentWindow?: WindowType
  private stopped = false
  private failure = ''
  private running = false

  private constructor(
    readonly device: GPUDevice,
    readonly n: number,
    memory: number,
  ) {
    this.geometry = planGeometry(n, memory)
    this.layout = device.createBindGroupLayout({
      entries: Array.from({ length: 8 }, (_, binding): GPUBindGroupLayoutEntry => ({
        binding,
        visibility: GPUShaderStage.COMPUTE,
        buffer: {
          type: binding === 7 ? 'uniform' : binding === 5 || binding === 6 ? 'storage' : 'read-only-storage',
        },
      })),
    })
    if (device.features.has('timestamp-query'))
      this.query = device.createQuerySet({ type: 'timestamp', count: 2 })
    const weak = new WeakRef(this)
    device.lost.then(() => {
      const owner = weak.deref()
      if (owner) owner.failure = 'WebGPU device lost.'
    })
  }

  static async prepare(device: GPUDevice, n: number, preferred = 16384) {
    const memory = Math.min(preferred, device.limits.maxComputeWorkgroupStorageSize)
    const out = new SpectralGpu(device, n, memory)
    const { merges } = out.geometry
    try {
      const module = device.createShaderModule({ code: shader(n, memory), label: 'mixelry visual FFT ' + n })
      const diagnostics = await module.getCompilationInfo()
      const errors = diagnostics.messages.filter((item) => item.type === 'error')
      if (errors.length) throw new Error(errors.map((item) => item.lineNum + ' ' + item.message).join('\n'))
      const layout = device.createPipelineLayout({ bindGroupLayouts: [out.layout] })
      const entries = ['transform', ...merges.map((size) => 'stage' + size)]
      if (merges.length) entries.push('aggregate')
      const pipelines = await Promise.all(
        entries.map((entryPoint) =>
          device.createComputePipelineAsync({
            layout,
            compute: { module, entryPoint },
          }),
        ),
      )
      out.programs.push(...pipelines)
      return out
    } catch (error) {
      out.release()
      throw error
    }
  }

  release() {
    this.stopped = true
    this.group = undefined
    for (const buffer of this.allocated) buffer.destroy()
    this.allocated.length = 0
    this.query?.destroy()
    this.query = undefined
    this.programs.length = 0
  }

  private reserve(index: number, size: number, usage: GPUBufferUsageFlags) {
    if (size > Math.min(this.device.limits.maxBufferSize, this.device.limits.maxStorageBufferBindingSize))
      throw new Error('Buffer exceeds the current WebGPU device limit.')
    const before = this.allocated[index]
    if (before?.size >= size) return
    before?.destroy()
    this.allocated[index] = this.device.createBuffer({ size: Math.max(16, align8(size)), usage })
    if (index < 8) this.group = undefined
  }

  private bind(inputSize: number, columns: number, rows: number) {
    const storage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
    const bytes = columns * rows * 4
    this.reserve(0, inputSize, storage)
    this.reserve(1, (this.n + 1) * 4, storage)
    this.reserve(2, this.n * 4, storage)
    this.reserve(3, columns * 4, storage)
    this.reserve(4, rows * 8, storage)
    this.reserve(5, this.geometry.merges.length ? this.n * columns * 8 : 8, GPUBufferUsage.STORAGE)
    this.reserve(6, bytes, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC)
    this.reserve(7, 16, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST)
    this.reserve(8, align8(bytes) + (this.query ? 16 : 0), GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ)
    if (this.query) this.reserve(9, 16, GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC)
    this.group ??= this.device.createBindGroup({
      layout: this.layout,
      entries: this.allocated.slice(0, 8).map((buffer, binding) => ({ binding, resource: { buffer } })),
    })
  }

  async calculate(region: Region, request: TileRequest, job: Job = {}): Promise<GpuTile> {
    if (this.running) throw new Error('Finish the previous GPU dispatch first.')
    if (this.stopped || this.failure) throw new Error(this.failure || 'WebGPU plan released.')
    if (request.fft !== this.n) throw new Error('Wrong GPU plan size.')
    this.running = true
    this.device.pushErrorScope('validation')
    this.device.pushErrorScope('out-of-memory')
    let data: GpuTile
    try {
      data = await this.compute(region, request, job)
    } finally {
      this.running = false
      const errors = await Promise.all([this.device.popErrorScope(), this.device.popErrorScope()])
      for (const error of errors) if (error) this.failure = error.message
    }
    if (this.failure) throw new Error(this.failure)
    return data
  }

  private async compute(region: Region, request: TileRequest, job: Job) {
    const metrics = stats()
    let t = now()
    const { windows, stride } = tilePlan(request)
    const { columns, rows, channel } = request
    const values = new Float32Array(rows * columns)
    const bands = bandsFor(request)
    const count = region.pcm.stream?.channels ?? region.pcm.channels.length
    const both = channel !== 'left' && channel !== 'right' && stereoClip(region.clip, count)
    const mode = channel === 'mid' ? 2 : channel === 'side' ? 3 : both && channel === 'power' ? 1 : 0
    const { device, allocated: buffers } = this
    const write = (slot: number, data: Float32Array | Uint32Array, offset = 0) => {
      device.queue.writeBuffer(
        buffers[slot],
        offset,
        data.buffer as ArrayBuffer,
        data.byteOffset,
        data.byteLength,
      )
      metrics.uploadBytes += data.byteLength
    }
    metrics.setupMs += now() - t
    for (const batch of windows) {
      job.signal?.throwIfAborted()
      if (this.failure) throw new Error(this.failure)
      const { start, width, length, base, offsets } = batch
      t = now()
      const { left, right } = await readPlanes(region, base, length, channel === 'right' ? 1 : 0, both)
      metrics.viewsMs += now() - t
      job.signal?.throwIfAborted()
      if (this.failure) throw new Error(this.failure)
      t = now()
      this.bind(left.byteLength + (right?.byteLength ?? 0), width, rows)
      metrics.setupMs += now() - t
      t = now()
      write(0, left)
      if (right) write(0, right, left.byteLength)
      if (this.currentWindow !== request.window) {
        const { roots, taper } = coefficients(this.n, request.window)
        write(1, taper)
        write(2, roots)
        this.currentWindow = request.window
      }
      write(3, offsets)
      if (!start) write(4, bands)
      write(7, new Uint32Array([width, rows, right ? length : 0, mode]))
      metrics.uploadMs += now() - t
      t = now()
      const encoder = device.createCommandEncoder()
      const stamp = this.query
        ? {
            querySet: this.query,
            beginningOfPassWriteIndex: 0,
            endOfPassWriteIndex: 1,
          }
        : undefined
      const pass = encoder.beginComputePass({ timestampWrites: stamp })
      pass.setBindGroup(0, this.group!)
      for (let i = 0; i < this.programs.length; i++) {
        pass.setPipeline(this.programs[i])
        const groups =
          i === 0
            ? this.geometry.groups
            : i === this.programs.length - 1
              ? 1
              : this.n / (this.geometry.threads * 2)
        pass.dispatchWorkgroups(groups, width)
        metrics.calls++
      }
      pass.end()
      const size = rows * width * 4
      const mapped = buffers[8]
      encoder.copyBufferToBuffer(buffers[6], 0, mapped, 0, size)
      if (this.query) {
        encoder.resolveQuerySet(this.query, 0, 2, buffers[9], 0)
        encoder.copyBufferToBuffer(buffers[9], 0, mapped, align8(size), 16)
      }
      device.queue.submit([encoder.finish()])
      metrics.submissions++
      metrics.submitMs += now() - t
      t = now()
      await mapped.mapAsync(GPUMapMode.READ, 0, align8(size) + (this.query ? 16 : 0))
      metrics.waitMs += now() - t
      t = now()
      try {
        const result = mapped.getMappedRange(0, align8(size) + (this.query ? 16 : 0))
        const out = new Float32Array(result, 0, rows * width)
        for (let i = 0; i < out.length; i++)
          if (!Number.isFinite(out[i])) throw new Error('Invalid GPU output.')
        if (columns === width) values.set(out)
        else
          for (let row = 0; row < rows; row++)
            values.set(out.subarray(row * width, (row + 1) * width), row * columns + start)
        if (this.query) {
          const stamp = new BigUint64Array(result, align8(size), 2)
          metrics.computeMs = (metrics.computeMs ?? 0) + Number(stamp[1] - stamp[0]) / 1e6
        }
      } finally {
        mapped.unmap()
      }
      metrics.copyMs += now() - t
      metrics.readBytes += size
      job.progress?.((start + width) / columns)
    }
    metrics.deviceBytes = buffers.reduce((sum, buffer) => sum + buffer.size, 0)
    const tile: Tile = { ...request, values, stride }
    return { tile, metrics }
  }
}

/** A CPU retry begins from the original immutable request. No partial
 * GPU output is ever reused. Cancellation deliberately avoids retry. */
export async function reliableTile(region: Region, request: TileRequest, gpu?: SpectralGpu, job: Job = {}) {
  let reason = 'WebGPU unavailable'
  job.signal?.throwIfAborted()
  if (gpu)
    try {
      const { tile, metrics } = await gpu.calculate(region, request, job)
      job.signal?.throwIfAborted()
      return { tile, metrics, provider: 'gpu' as const }
    } catch (error) {
      job.signal?.throwIfAborted()
      reason = error instanceof Error ? error.message : 'WebGPU failed'
    }
  return { tile: await spectrum(region, request, job), provider: 'cpu' as const, reason }
}
