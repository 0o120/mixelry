import type { Job, PCM } from '../model'

import { checkStretch, checkStretchShape, type StretchOptions } from './stretch-plan'
import { SHORT_HANDLE, stretchHandle } from './stretch-handle'
export { checkStretch, checkStretchShape, type StretchOptions } from './stretch-plan'

type StretchWasm = {
  e: WebAssembly.Memory
  f: () => void
  h: (channels: number, frames: number) => number
  i: () => number
  j: () => number
  k: () => number
  l: () => number
  m: () => void
  n: (channels: number, rate: number) => void
  p: (channels: number, block: number, interval: number, split: number) => void
  r: (semitones: number, normalizedLimit: number) => void
  t: (semitones: number, compensate: number) => void
  u: (normalizedBase: number) => void
  v: (frames: number, hint: number) => void
  w: (input: number, output: number) => void
  x: (frames: number) => void
  y: (argc: number, argv: number) => number
}

let compiled: { source: string; module: WebAssembly.Module } | undefined

/** Adapter for signalsmith-stretch 1.3.2's embedded WASM. The JS wrapper
 * exports an AudioWorkletNode, but the underlying DSP also exposes the
 * library's exact seek/process/flush API. Load only the pinned build-time
 * package. This function is never called with a project or external URL. */
export function compileStretch(packageText: string) {
  if (compiled?.source === packageText) return compiled.module
  const raw = /data:application\/octet-stream;base64,([A-Za-z0-9+/=]{100,})/.exec(packageText)
  if (!raw) throw new Error('Stretch kernel missing from the local bundle.')
  const bytes = Uint8Array.from(atob(raw[1]), (c) => c.charCodeAt(0))
  if (bytes.length !== 64494)
    throw new Error('Unrecognized Signalsmith Stretch kernel. Check the pinned version.')
  const module = new WebAssembly.Module(bytes)
  compiled = { source: packageText, module }
  return module
}

function instantiate(packageText: string) {
  let seed = 4038828
  const instance = new WebAssembly.Instance(compileStretch(packageText), {
    a: {
      // The library uses random phases for very high stretch ratios. A fixed
      // seed makes a printed edit repeatable when a session is reopened.
      a: (offset: number, length: number) => {
        const data = new Uint8Array(heap.buffer, offset, length)
        for (let i = 0; i < length; i++) {
          seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
          data[i] = seed >>> 24
        }
        return 0
      },
      b: (bytes: number) => {
        if (bytes > 64 * 1024 * 1024) return 0
        const extra = Math.max(0, bytes - heap.buffer.byteLength)
        heap.grow(Math.ceil(extra / 65536))
        return 1
      },
      c: (dest: number, source: number, count: number) => {
        new Uint8Array(heap.buffer).copyWithin(dest, source, source + count)
      },
      d: () => {
        throw new Error('Stretch processor aborted. Select a shorter region or a gentler ratio.')
      },
    },
  })
  const api = instance.exports as unknown as StretchWasm
  const heap: WebAssembly.Memory = api.e
  api.f()
  api.y(0, 0)
  return api
}

type Mapping = ReturnType<typeof checkStretchShape>
export function unchangedStretch(options: StretchOptions, points: Mapping) {
  return (
    options.semitones === 0 &&
    !options.formant &&
    !options.pitch?.length &&
    points.every((p) => p.frame === p.source)
  )
}

/** Keep exact duplicates and polarity inverses linked even when the
 * processor introduces a low-level random spectral floor. A relation is
 * accepted only if it holds for every frame of the selected slices. */
export class ChannelRelations {
  private readonly pairs: Uint8Array
  pending: number
  constructor(private count: number) {
    this.pairs = new Uint8Array(count * count).fill(3)
    this.pending = (count * (count - 1)) / 2
  }
  inspect(planes: Float32Array[]) {
    for (let c = 1; c < this.count && this.pending; c++)
      for (let k = 0; k < c; k++) {
        const index = c * this.count + k
        let mask = this.pairs[index]
        if (!mask) continue
        const a = planes[c],
          b = planes[k]
        for (let i = 0; i < a.length && mask; i++) {
          if (a[i] !== b[i]) mask &= 2
          if (a[i] !== -b[i]) mask &= 1
        }
        this.pairs[index] = mask
        if (!mask) this.pending--
      }
  }
  mapping(identity = false) {
    const keep: number[] = [],
      indices: number[] = [],
      signs: number[] = []
    for (let c = 0; c < this.count; c++) {
      const row = this.count * c
      const shared = identity ? -1 : keep.findIndex((k) => !!this.pairs[row + k])
      if (shared < 0) {
        indices.push(keep.length)
        signs.push(1)
        keep.push(c)
      } else {
        indices.push(shared)
        signs.push(this.pairs[row + keep[shared]] & 1 ? 1 : -1)
      }
    }
    return { keep, indices, signs }
  }
}

export function processStretch(packageText: string, pcm: PCM, options: StretchOptions, job: Job = {}): PCM {
  const points = checkStretch(pcm, options)
  const { rate } = pcm
  const channels = pcm.channels
  const { length } = options
  job.signal?.throwIfAborted()
  if (unchangedStretch(options, points)) {
    job.progress?.(1)
    return { rate, channels: channels.map((c) => c.slice()) }
  }
  const linked = new ChannelRelations(channels.length)
  linked.inspect(channels)
  const { keep, indices, signs } = linked.mapping()
  const out = keep.map(() => new Float32Array(length))
  for (const block of stretchBlocks(packageText, rate, keep.length, options, points, job)) {
    for (let c = 0; c < keep.length; c++) {
      if (block.input)
        block.planes[c].set(channels[keep[c]].subarray(block.position, block.position + block.frames))
      else out[c].set(block.planes[c], block.position)
    }
  }
  for (const channel of out) {
    for (let i = 0; i < channel.length; i++) {
      if (!Number.isFinite(channel[i]))
        throw new Error('Stretch produced invalid samples. Choose a less extreme ratio.')
    }
  }
  job.signal?.throwIfAborted()
  job.progress?.(1)
  const result = indices.map((index, c) => {
    if (keep[index] === c) return out[index]
    const copy = out[index].slice()
    if (signs[c] < 0) for (let i = 0; i < copy.length; i++) copy[i] *= -1
    return copy
  })
  return { rate, channels: result }
}

type StretchBlock = {
  /** Input planes are writable. Output planes must be consumed before advancing. */
  input: boolean
  position: number
  frames: number
  planes: Float32Array[]
}

/** Pull the previous stage only as far as this stage needs. The pending
 * sample data stays inside the two Wasm heaps, independent of duration. */
function* connect(earlier: Generator<StretchBlock>, later: Generator<StretchBlock>): Generator<StretchBlock> {
  let pending = earlier.next()
  let consumed = 0
  for (const block of later) {
    if (!block.input) {
      yield block
      continue
    }
    let filled = 0
    while (filled < block.frames) {
      while (!pending.done && pending.value.input) {
        yield pending.value
        pending = earlier.next()
      }
      if (pending.done || pending.value.position + consumed !== block.position + filled)
        throw new Error('Discontinuous intermediate stretch data.')
      const data = pending.value
      const size = Math.min(block.frames - filled, data.frames - consumed)
      for (let c = 0; c < data.planes.length; c++) {
        block.planes[c].set(data.planes[c].subarray(consumed, consumed + size), filled)
      }
      filled += size
      consumed += size
      if (consumed === data.frames) {
        consumed = 0
        pending = earlier.next()
      }
    }
  }
  if (!pending.done) throw new Error('Unused intermediate stretch data.')
}

/** The pinned build can skip entire transients above 2× compression.
 * Decompose only those intervals into moderate stages. Pitch, formant
 * and authored output-frame movement belong to the final stage. */
export function* stretchBlocks(
  packageText: string,
  rate: number,
  channels: number,
  options: StretchOptions,
  points: Mapping,
  job: Job = {},
): Generator<StretchBlock> {
  const n = points[points.length - 1].source
  if (
    points.length === 2 &&
    Math.min(n, options.length) <= SHORT_HANDLE &&
    !options.semitones &&
    !options.formant &&
    !options.pitch?.some((p) => p.semitones !== 0)
  ) {
    const planes = Array.from({ length: channels }, () => new Float32Array(n))
    yield { input: true, position: 0, frames: n, planes }
    job.signal?.throwIfAborted()
    const samples = stretchHandle(planes, options.length, rate)
    job.signal?.throwIfAborted()
    yield { input: false, position: 0, frames: options.length, planes: samples }
    return
  }
  let previous: Generator<StretchBlock> | undefined
  while (
    points.some((b, i) => i > 0 && b.source - points[i - 1].source > 2 * (b.frame - points[i - 1].frame))
  ) {
    const early = [{ frame: 0, source: 0 }]
    const late = [{ frame: 0, source: 0 }]
    let total = 0
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1],
        b = points[i]
      const distance = b.source - a.source
      total +=
        distance > 2 * (b.frame - a.frame) ? Math.ceil(distance / 2) : Math.max(1, Math.round(distance))
      early.push({ frame: total, source: b.source })
      late.push({ frame: b.frame, source: total })
    }
    const stage = transform(
      packageText,
      rate,
      channels,
      { length: total, semitones: 0, quality: options.quality },
      early,
      { signal: job.signal },
    )
    previous = previous ? connect(previous, stage) : stage
    points = late
  }
  const final = transform(packageText, rate, channels, options, points, job)
  yield* previous ? connect(previous, final) : final
}

/** Keep an unchanged-pitch edit's exact first and last source samples.
 * The short matched crossfade prevents a spectral boundary from removing
 * a hard attack. Its support shrinks on very short slices. */
class Edges {
  private readonly width: number
  private readonly head: Float32Array[]
  private readonly tail: Float32Array[]
  private readonly weights: Float64Array
  constructor(
    private input: number,
    private output: number,
    rate: number,
    channels: number,
  ) {
    this.width = Math.max(1, Math.min(Math.round(rate * 0.0015), Math.floor(Math.min(input, output) / 2)))
    this.head = Array.from({ length: channels }, () => new Float32Array(this.width))
    this.tail = Array.from({ length: channels }, () => new Float32Array(this.width))
    this.weights = Float64Array.from(
      { length: this.width },
      (_, i) => 0.5 - 0.5 * Math.cos((Math.PI * i) / this.width),
    )
  }
  remember(planes: Float32Array[], start: number) {
    const end = start + planes[0].length
    if (start >= this.width && end <= this.input - this.width) return
    for (let c = 0; c < planes.length; c++) {
      for (let i = start; i < Math.min(end, this.width); i++) this.head[c][i] = planes[c][i - start]
      for (let i = Math.max(start, this.input - this.width); i < end; i++)
        this.tail[c][this.input - 1 - i] = planes[c][i - start]
    }
  }
  restore(planes: Float32Array[], start: number) {
    const end = start + planes[0].length
    if (start >= this.width && end <= this.output - this.width) return
    for (let c = 0; c < planes.length; c++) {
      const plane = planes[c]
      if (this.input === 1) {
        plane.fill(this.head[c][0])
        continue
      }
      for (let i = start; i < Math.min(end, this.width); i++) {
        const dry = this.head[c][i]
        plane[i - start] = dry + this.weights[i] * (plane[i - start] - dry)
      }
      for (let i = Math.max(start, this.output - this.width, 1); i < end; i++) {
        const distance = this.output - 1 - i
        const dry = this.tail[c][distance]
        plane[i - start] = dry + this.weights[distance] * (plane[i - start] - dry)
      }
    }
  }
}

/** I/O pages never reset the analysis history. Each stage gets precisely
 * one seek and one terminal flush. */
function* transform(
  packageText: string,
  rate: number,
  channels: number,
  options: StretchOptions,
  points: Mapping,
  job: Job,
): Generator<StretchBlock> {
  const { length, formant, fundamentalHz, pitch } = options
  const n = points[points.length - 1].source
  const edges =
    !options.semitones && !formant && !pitch?.some((p) => p.semitones !== 0)
      ? new Edges(n, length, rate, channels)
      : undefined
  const wasm = instantiate(packageText)
  // An explicitly configured, non-split preview keeps the final analysis
  // frame. The real-time cheaper preset splits computation over one future
  // interval, which loses transients during a fixed-range offline flush.
  if (options.quality === 'draft') {
    wasm.p(channels, Math.round(rate * 0.08), Math.round(rate * 0.025), 0)
    wasm.m()
  } else if (options.quality === 'studio' && options.semitones && !pitch?.length && formant == null) {
    // A denser analysis improves steady pitch accuracy on exposed notes.
    // Leave neutral timing, formant and moving-pitch renders on the preset.
    wasm.p(channels, Math.round(rate * 0.14), Math.round(rate * 0.014), 0)
    wasm.m()
  } else wasm.n(channels, rate)
  const lead = wasm.k(),
    lag = wasm.l()
  const capacity = Math.max(65536, lead + lag, wasm.i() + wasm.j())
  const pointer = wasm.h(channels, capacity) / 4
  if (
    !Number.isSafeInteger(pointer) ||
    pointer <= 0 ||
    pointer + channels * capacity * 2 > wasm.e.buffer.byteLength / 4
  ) {
    throw new Error('Not enough local memory for the stretch processor.')
  }
  wasm.t(formant ?? 0, formant == null ? 0 : 1)
  wasm.u((fundamentalHz ?? 0) / rate)
  let pitchIndex = 0
  const setPitch = (frame: number) => {
    let semitones = options.semitones
    if (pitch?.length) {
      while (pitchIndex + 1 < pitch.length && pitch[pitchIndex + 1].frame <= frame) pitchIndex++
      const a = pitch[pitchIndex],
        b = pitch[pitchIndex + 1]
      semitones =
        !b || frame <= a.frame
          ? a.semitones
          : a.semitones + ((b.semitones - a.semitones) * (frame - a.frame)) / (b.frame - a.frame)
    }
    wasm.r(semitones, Math.min(0.45, 8000 / rate))
  }
  function* write(position: number, count: number): Generator<StretchBlock> {
    const memory = new Float32Array(wasm.e.buffer)
    const actual = Math.max(0, Math.min(count, n - position))
    const planes: Float32Array[] = []
    for (let c = 0; c < channels; c++) {
      const target = pointer + c * capacity
      if (actual) planes.push(memory.subarray(target, target + actual))
      if (actual < count) memory.fill(0, target + actual, target + count)
    }
    if (actual) {
      yield { input: true, position, frames: actual, planes }
      edges?.remember(planes, position)
    }
  }
  function* read(position: number, count: number): Generator<StretchBlock> {
    const skip = Math.max(0, lag - position)
    if (skip >= count) return
    const memory = new Float32Array(wasm.e.buffer)
    const planes: Float32Array[] = []
    for (let c = 0; c < channels; c++) {
      const source = pointer + (c + channels) * capacity
      planes.push(memory.subarray(source + skip, source + count))
    }
    const first = position + skip - lag
    edges?.restore(planes, first)
    yield { input: false, position: first, frames: count - skip, planes }
  }
  setPitch(0)
  yield* write(0, lead)
  wasm.v(lead, points[1].source / points[1].frame)
  let consumed = 0,
    produced = 0,
    lastReport = 0
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1],
      b = points[i]
    while (produced < b.frame) {
      job.signal?.throwIfAborted()
      const count = Math.min(pitch?.length ? 128 : 1024, b.frame - produced)
      const to = Math.round(
        a.source + (b.source - a.source) * ((produced + count - a.frame) / (b.frame - a.frame)),
      )
      setPitch(produced + count / 2)
      yield* write(consumed + lead, to - consumed)
      wasm.w(to - consumed, count)
      yield* read(produced, count)
      consumed = to
      produced += count
      if (produced - lastReport >= rate * 0.5) {
        job.progress?.(produced / (length + lag))
        lastReport = produced
      }
    }
  }
  job.signal?.throwIfAborted()
  wasm.x(lag)
  yield* read(produced, lag)
}
