import { kernelFor } from '../engine/sample'
import { waveHeader } from '../media/pcm'
import { readWindow } from '../media/stream'
import type { Job, PCM } from '../model'
import { HOP, MODEL_RATE, OVERLAP, sourceShape, WINDOWS, type Predictor, type FourPredictor } from './model'
import { SpectralBlock } from './spectrum'

const STEP = WINDOWS - OVERLAP
const HALO = 3
const MARGIN = 256
const OUTPUT_BLOCK = 65536

/** Evaluate the project's bandlimited phase bank at absolute indices. All
 * chunks refer back to sample zero, so the resampler never accumulates drift. */
export function convert(input: Float32Array, inputStart: number, start: number, count: number, step: number) {
  const out = new Float32Array(count)
  if (step === 1) {
    const from = Math.max(inputStart, start),
      to = Math.min(start + count, inputStart + input.length)
    if (to > from) out.set(input.subarray(from - inputStart, to - inputStart), from - start)
    return out
  }
  const { taps, values } = kernelFor(step)
  const phases = values.length / taps - 1
  for (let i = 0; i < count; i++) {
    const position = (start + i) * step - inputStart,
      integral = Math.floor(position)
    const phase = (position - integral) * phases,
      slot = Math.floor(phase)
    const index = slot * taps,
      mix = phase - slot
    const base = integral + 1 - taps / 2
    const end = Math.min(taps, input.length - base)
    let sample = 0
    for (let j = Math.max(0, -base); j < end; j++) {
      const a = values[index + j]
      sample += input[base + j] * (a + (values[index + j + taps] - a) * mix)
    }
    out[i] = sample
  }
  return out
}

export function* tiles(frames: number, rate: number) {
  const ratio = rate / MODEL_RATE
  const framesNeeded = Math.ceil(frames / ratio / HOP) + HALO
  const startAt = (step: number) => Math.min(frames, Math.ceil(step * HOP * ratio))
  for (let tile = 0; ; tile += STEP) {
    const count = Math.min(WINDOWS, framesNeeded - tile)
    const final = tile + count >= framesNeeded
    const modelStart = (tile - HALO) * HOP
    const modelLength = (count + HALO) * HOP
    const first = Math.max(0, Math.floor(modelStart * ratio) - MARGIN)
    const last = Math.min(frames, Math.ceil((modelStart + modelLength) * ratio) + MARGIN)
    const start = startAt(tile)
    const end = final ? frames : startAt(tile + count - HALO)
    const writeEnd = final ? frames : startAt(tile + STEP)
    yield { first, last, count, start, end, writeEnd, modelStart, modelLength }
    if (final) break
  }
}

class Outputs {
  private readonly pages: Blob[][]
  private voiceEnergy = 0
  private backgroundEnergy = 0
  private peak = 0
  private monitorPeak = 0
  private cursor = 0
  constructor(
    private frames: number,
    private rate: number,
    private channels: number,
    four: boolean,
  ) {
    this.pages = Array.from({ length: four ? 4 : 2 }, () => [])
  }

  write(start: number, count: number, original: Float32Array[], offset: number, estimates: Float32Array[][]) {
    if (this.cursor !== start || start + count > this.frames || estimates.length + 1 !== this.pages.length)
      throw Error('Noncontiguous separation output.')
    for (let i = 0; i < count; i += OUTPUT_BLOCK) {
      const n = Math.min(OUTPUT_BLOCK, count - i)
      const views = this.pages.map(() => new DataView(new ArrayBuffer(n * this.channels * 4)))
      let byte = 0
      for (let frame = i; frame < i + n; frame++) {
        for (let channel = 0; channel < this.channels; channel++) {
          const mixed = original[channel][offset + frame]
          let subtotal = 0
          for (let role = 0; role < estimates.length; role++) {
            const estimate = estimates[role]
            const value =
              this.channels === 1
                ? Math.fround((estimate[0][frame] + estimate[1][frame]) * 0.5)
                : estimate[channel][frame]
            if (!Number.isFinite(value)) throw Error('Invalid separated audio.')
            if (role === 0) {
              this.voiceEnergy += value * value
              const background = Math.fround(mixed - value)
              this.backgroundEnergy += background * background
            }
            this.monitorPeak = Math.max(this.monitorPeak, Math.abs(value))
            views[role].setFloat32(byte, value, true)
            subtotal += value
          }
          const tail = Math.fround(mixed - subtotal)
          if (!Number.isFinite(tail)) throw Error('Invalid separated audio.')
          views[estimates.length].setFloat32(byte, tail, true)
          byte += 4
          this.peak = Math.max(this.peak, Math.abs(mixed - (subtotal + tail)))
          this.monitorPeak = Math.max(this.monitorPeak, Math.abs(mixed), Math.abs(tail))
        }
      }
      for (let role = 0; role < views.length; role++) this.pages[role].push(new Blob([views[role].buffer]))
    }
    this.cursor += count
  }

  finish() {
    if (this.cursor !== this.frames) throw Error('Incomplete separated audio.')
    const n = this.channels * this.frames
    const header = waveHeader({ rate: this.rate, channels: this.channels, bits: 32, frames: this.frames })
    const blobs = this.pages.map((parts) => new Blob([header, ...parts], { type: 'audio/wav' }))
    if (blobs.some((blob) => blob.size !== n * 4 + header.length))
      throw Error('An output file was truncated.')
    return {
      blobs,
      metrics: {
        reconstructionPeak: this.peak,
        monitorPeak: this.monitorPeak,
        voiceRms: Math.sqrt(this.voiceEnergy / n),
        accompanimentRms: Math.sqrt(this.backgroundEnergy / n),
      },
    }
  }
}

function stitch(previous: Float32Array[], current: Float32Array[]) {
  const n = previous[0].length
  if (n > current[0].length) throw new Error('Unexpected model window overlap.')
  for (let i = 0; i < n; i++) {
    const weight = 0.5 - 0.5 * Math.cos((Math.PI * (i + 0.5)) / n)
    for (let c = 0; c < 2; c++) {
      const before = previous[c][i]
      current[c][i] = before + weight * (current[c][i] - before)
    }
  }
}

/** Independent native-rate files, with one shared overlap geometry for every stem. */
async function processWindows(source: PCM, predict: Predictor | FourPredictor, job: Job, four: boolean) {
  const { channels, frames, rate } = sourceShape(source)
  if (four && frames * channels * 16 > 2 * 1024 ** 4)
    throw Error('Choose a shorter input for four-part separation.')
  const output = new Outputs(frames, rate, channels, four)
  const block = new SpectralBlock(four)
  let previous: Float32Array[][] | undefined
  let windows = 0
  for (const tile of tiles(frames, rate)) {
    const { first, last, start, end, writeEnd, count, modelStart, modelLength } = tile
    job.signal?.throwIfAborted()
    const original = source.stream
      ? await readWindow(source.stream, first, last)
      : source.channels.map((channel) => channel.subarray(first, last))
    const model = original.map((channel) =>
      convert(channel, first, modelStart, modelLength, rate / MODEL_RATE),
    )
    const magnitude = block.analyze(model, count)
    job.progress?.((start + (writeEnd - start) * 0.15) / frames)
    job.signal?.throwIfAborted()
    const prediction = await predict(magnitude)
    job.signal?.throwIfAborted()
    job.progress?.((start + (writeEnd - start) * 0.8) / frames)
    const estimates =
      'accompaniment' in prediction
        ? [block.synthesize(prediction, count)]
        : block.synthesizeFour(prediction, count)
    const native = estimates.map((estimate) =>
      estimate.map((channel) => convert(channel, modelStart, start, end - start, MODEL_RATE / rate)),
    )
    if (previous) for (let role = 0; role < native.length; role++) stitch(previous[role], native[role])
    const length = writeEnd - start
    output.write(start, length, original, start - first, native)
    previous =
      writeEnd === end
        ? undefined
        : native.map((estimate) => estimate.map((channel) => channel.slice(length)))
    windows++
    job.progress?.(writeEnd / frames)
  }
  job.signal?.throwIfAborted()
  return { ...output.finish(), windows, rate, channels, frames }
}

export async function separatePCM(source: PCM, predict: Predictor, job: Job = {}) {
  const {
    blobs: [vocals, accompaniment],
    ...result
  } = await processWindows(source, predict, job, false)
  return { vocals, accompaniment, ...result }
}

export async function separateFour(source: PCM, predict: FourPredictor, job: Job = {}) {
  const {
    blobs: [vocals, drums, bass, other],
    ...result
  } = await processWindows(source, predict, job, true)
  return { vocals, drums, bass, other, ...result }
}
