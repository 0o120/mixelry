import { spectrum, type Tile } from '../src/analysis/spectrum'
import { SpectralGpu, reliableTile, type Metrics } from '../src/analysis/gpu/plan'
import { matchedCpu } from '../src/analysis/gpu/packed'
import { compare, fixture, percentile, type Fixture, type TimingRow, type Options } from './accel-fixtures'

const scope = self as unknown as DedicatedWorkerGlobalScope
const now = () => performance.now()
const send = (data: unknown) => scope.postMessage(data)

function identical(a: Tile, b: Tile) {
  if (
    a.stride !== b.stride ||
    a.values.length !== b.values.length ||
    a.values.some((x, i) => x !== b.values[i])
  ) {
    throw new Error('CPU fallback changed a spectral tile.')
  }
}

async function noGpuCheck() {
  const { region, request } = fixture({ fft: 2048, columns: 7, rows: 97, stride: 107.3 })
  const before = await spectrum(region, request)
  const safe = await reliableTile(region, request)
  if (safe.provider !== 'cpu') throw new Error('Unexpected GPU when no plan was supplied.')
  identical(before, safe.tile)
  const cancel = new AbortController()
  cancel.abort()
  try {
    await reliableTile(region, request, undefined, { signal: cancel.signal })
    throw new Error('Cancellation ignored.')
  } catch (error) {
    if ((error as Error).name !== 'AbortError') throw error
  }
}

async function measure(gpu: SpectralGpu, spec: Fixture, rounds: number): Promise<TimingRow> {
  const { region, request } = fixture(spec)
  const batch = Math.min(16, Math.max(1, Math.ceil(8192 / (request.fft * request.columns))))
  const cpu = () => spectrum(region, request)
  const compute = () => gpu.calculate(region, request)
  let t = now()
  const reference = await cpu()
  const cpuCold = now() - t
  t = now()
  const trial = await compute()
  const gpuCold = now() - t
  const comparison = compare(reference.values, trial.tile.values)
  const matched = await matchedCpu(region, request)
  const matchedPeakDb = compare(reference.values, matched.values).rawDb
  if (matchedPeakDb > 0.002) throw new Error('The packed CPU baseline diverged from the reference.')
  const cpuTime: number[] = [],
    gpuTime: number[] = [],
    matchedTime: number[] = []
  const times: Metrics[] = []
  let sample = 0
  async function referenceRun(packed = false) {
    const begin = now()
    for (let i = 0; i < batch; i++) {
      const result = packed ? await matchedCpu(region, request) : await cpu()
      sample += result.values[i % result.values.length]
    }
    const elapsed = (now() - begin) / batch
    if (packed) matchedTime.push(elapsed)
    else cpuTime.push(elapsed)
  }
  async function gpuRun() {
    const begin = now()
    for (let i = 0; i < batch; i++) {
      const result = await compute()
      sample += result.tile.values[i % result.tile.values.length]
      times.push(result.metrics)
    }
    gpuTime.push((now() - begin) / batch)
  }
  for (let i = 0; i < rounds; i++) {
    if (i % 3 === 0) {
      await referenceRun()
      await gpuRun()
      await referenceRun(true)
    }
    if (i % 3 === 1) {
      await gpuRun()
      await referenceRun(true)
      await referenceRun()
    }
    if (i % 3 === 2) {
      await referenceRun(true)
      await referenceRun()
      await gpuRun()
    }
  }
  if (!Number.isFinite(sample)) throw new Error('Numerical failure during repeated dispatch.')
  const { fft, columns, rows, channel } = request
  const cpuMs = percentile(cpuTime, 0.5),
    gpuMs = percentile(gpuTime, 0.5)
  const matchedMs = percentile(matchedTime, 0.5)
  const cpuP90 = percentile(cpuTime, 0.9),
    gpuP90 = percentile(gpuTime, 0.9)
  const field = (key: keyof Metrics) =>
    percentile(
      times.map((t) => t[key] ?? 0),
      0.5,
    )
  return {
    fft,
    columns,
    rows,
    channel,
    stride: reference.stride,
    cpuMs,
    gpuMs,
    cpuP90,
    gpuP90,
    ratio: gpuMs ? cpuMs / gpuMs : 0,
    warmedRatio: gpuP90 ? Math.min(percentile(cpuTime, 0.1), percentile(matchedTime, 0.1)) / gpuP90 : 0,
    cpuCold,
    gpuCold,
    matchedMs,
    matchedP90: percentile(matchedTime, 0.9),
    matchedRatio: gpuMs ? matchedMs / gpuMs : 0,
    matchedPeakDb,
    viewsMs: field('viewsMs'),
    setupMs: field('setupMs'),
    uploadMs: field('uploadMs'),
    submitMs: field('submitMs'),
    waitMs: field('waitMs'),
    copyMs: field('copyMs'),
    kernelMs: times[0].computeMs === undefined ? null : field('computeMs'),
    uploadBytes: field('uploadBytes'),
    readBytes: field('readBytes'),
    deviceBytes: field('deviceBytes'),
    submissions: field('submissions'),
    dispatches: field('calls'),
    comparison,
  }
}

async function verify(plan: SpectralGpu, quick: boolean) {
  const base: Fixture = { fft: plan.n, columns: 17, rows: 193, stride: 219.375, from: 2.25 }
  const cases: Fixture[] = [
    { ...base, signal: 'silence', maxHz: 24000, minHz: 0, log: false },
    { ...base, signal: 'sine', maxHz: 24000, minHz: 0, log: false },
    { ...base, signal: 'edges', maxHz: 24000, minHz: 0, log: false, window: 'Rectangular' },
    { ...base, signal: 'edges', maxHz: 0.01, minHz: 0, rows: 1, log: false, window: 'Rectangular' },
    { ...base, signal: 'edges', maxHz: 24000, minHz: 23999.99, rows: 1, log: false, window: 'Rectangular' },
    { ...base, signal: 'antiphase', channel: 'mid' },
    { ...base, signal: 'antiphase', channel: 'side' },
    { ...base, signal: 'impulses', rate: 44100, speed: 1.375, reverse: true, window: 'Blackman' },
    { ...base, signal: 'quiet', rate: 96000, channel: 'right', window: 'Hamming' },
    { ...base, signal: 'noise', channel: 'left', window: 'Rectangular', log: false },
    { ...base, signal: 'noise', mapping: 1, channel: 'power', window: 'Blackman' },
    { ...base, signal: 'noise', mapping: 3, mappingRight: 2, aligned: true, channel: 'power' },
    { ...base, signal: 'sine', mapping: 3, mappingRight: 2, channel: 'right' },
    { ...base, signal: 'sine', mapping: 3, mappingRight: 2, channel: 'side' },
    { ...base, signal: 'noise', mono: true, channel: 'side' },
    { ...base, signal: 'noise', mono: true, channel: 'mid' },
    { ...base, signal: 'sine', channel: 'left', window: 'Blackman', stride: plan.n / 2 },
    { ...base, signal: 'sine', channel: 'power', window: 'Hamming', stride: plan.n / 2 },
  ]
  const report = []
  for (const spec of quick ? cases.slice(0, 3) : cases) {
    const { region, request } = fixture(spec)
    if (spec.mappingRight !== undefined) {
      const [left, right] = region.pcm.channels
      region.pcm.channels = [new Float32Array(left.length), new Float32Array(left.length), right, left]
    }
    if (spec.reverse) {
      const full = region.clip.length
      region.clip.warp = [
        { frame: 0, source: 21.5 },
        { frame: full / 2, source: full * 0.5 },
        { frame: full, source: full * 1.1 },
      ]
    }
    const cpu = await spectrum(region, request)
    const result = await plan.calculate(region, request)
    const diff = compare(cpu.values, result.tile.values)
    report.push({ spec, diff })
  }
  return report
}

async function resilience(device: GPUDevice, gpu: SpectralGpu) {
  // Force multi-submission operation with a second, shorter batch. The first
  // completed batch is not allowed to escape when the device disappears.
  const { region, request } = fixture({
    fft: gpu.n,
    columns: 113,
    rows: 89,
    stride: 6000,
    signal: 'impulses',
  })
  const reference = await spectrum(region, request)
  const canceled = new AbortController()
  try {
    await reliableTile(region, request, gpu, { signal: canceled.signal, progress: () => canceled.abort() })
    throw new Error('Canceled GPU operation returned a tile.')
  } catch (error) {
    if ((error as Error).name !== 'AbortError') throw error
  }
  const retried = await reliableTile(region, request, gpu)
  if (retried.provider !== 'gpu') throw new Error('Clean retry missed GPU.')
  const retryError = compare(reference.values, retried.tile.values)
  let after = 0
  const loss = device.lost
  const recovered = await reliableTile(region, request, gpu, {
    progress: (f) => {
      if (!after && f < 1) {
        after = f
        device.destroy()
      }
    },
  })
  await loss
  if (recovered.provider !== 'cpu' || !after) throw new Error('Destroyed device returned a stale tile.')
  identical(reference, recovered.tile)
  return {
    cancel: 'AbortError',
    retryError,
    lossAt: after,
    restored: 'bit-identical CPU',
    reason: recovered.reason,
  }
}

async function run(options: Options) {
  await noGpuCheck()
  if (!navigator.gpu) {
    send({ fallback: 'WebGPU unavailable', cpuExact: true })
    return
  }
  let t = now()
  const adapter = await navigator.gpu.requestAdapter()
  if (!adapter || adapter.info?.isFallbackAdapter) {
    send({ fallback: 'No hardware adapter', cpuExact: true })
    return
  }
  const adapterMs = now() - t
  const timestamps = options.timestamp && adapter.features.has('timestamp-query')
  const memory = Math.min(adapter.limits.maxComputeWorkgroupStorageSize, options.memory)
  t = now()
  const device = await adapter.requestDevice({
    requiredFeatures: timestamps ? ['timestamp-query'] : [],
    requiredLimits: { maxComputeWorkgroupStorageSize: memory },
  })
  const deviceMs = now() - t
  const errors: string[] = []
  device.onuncapturederror = (event) => {
    errors.push(event.error.message)
    event.preventDefault()
  }
  send({
    hardware: {
      vendor: adapter.info?.vendor,
      architecture: adapter.info?.architecture,
      software: adapter.info?.isFallbackAdapter,
      sharedBytes: device.limits.maxComputeWorkgroupStorageSize,
      threads: device.limits.maxComputeInvocationsPerWorkgroup,
      timestamps,
      isolated: crossOriginIsolated,
      adapterMs,
      deviceMs,
    },
  })
  try {
    for (const size of options.sizes) {
      t = now()
      const plan = await SpectralGpu.prepare(device, size, memory)
      const compilationMs = now() - t
      send({ fft: size, compilationMs })
      try {
        for (const columns of options.widths) {
          const row = await measure(
            plan,
            {
              fft: size,
              columns,
              rows: options.rows,
              channel: options.channel,
              aligned: options.aligned,
              stride: options.stride > 0 ? options.stride : Math.min(256, size / 4),
            },
            options.rounds,
          )
          send({ row })
        }
        if (options.check) send({ fft: size, checks: await verify(plan, options.quick) })
        if (options.includeSlow && size === 2048) {
          for (const stride of [0.75, 32, 512, 1024, 4096, 8192]) {
            send({
              spacing: await measure(
                plan,
                { fft: size, columns: 256, rows: options.rows, stride, aligned: options.aligned },
                options.rounds,
              ),
            })
          }
        }
      } finally {
        plan.release()
      }
    }
    if (options.check) {
      const critical = await SpectralGpu.prepare(device, 2048, memory)
      try {
        send({ recovery: await resilience(device, critical) })
      } finally {
        critical.release()
      }
    }
    if (errors.length) throw new Error('WebGPU validation: ' + errors.join(' | '))
  } finally {
    device.destroy()
  }
}
scope.onmessage = (event: MessageEvent<Options>) => {
  run(event.data)
    .then(() => send({ done: true }))
    .catch((error) =>
      send({ error: error instanceof Error ? (error.stack ?? error.message) : String(error) }),
    )
}
