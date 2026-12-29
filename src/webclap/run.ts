import { PPQ, RATE, type PCM, type Tempo } from '../model'
import { TempoMap } from '../engine/time'
import { boundedModule, payload } from './bundle'
import {
  blockSize,
  Library,
  type Controls,
  type Descriptor,
  type Device,
  type DeviceInfo,
  type Event,
} from './device'

import { maxFrames, maxEvents } from './state'
export type Input = {
  start: number
  frames: number
  tail: number
  tempo: Tempo[]
  audio: Float32Array[]
  events: Event[]
}
type Configuration = { id: string; params: Controls; state?: Uint8Array }
export type Request =
  | { op: 'scan' }
  | ({ op: 'describe' } & Configuration)
  | ({ op: 'save' } & Configuration)
  | ({ op: 'render'; input: Input } & Configuration)
export type Rendered = {
  pcm: PCM
  peak: number
  gainDb: number
  latency: number
  spent: number
  info: DeviceInfo
}
export type Loaded = { catalog: Descriptor[]; hash: string; legacy: boolean }
export type Results = { scan: Loaded; describe: DeviceInfo; save: Uint8Array; render: Rendered }
export type Output = Results[keyof Results]
export type Message =
  | { type: 'progress'; fraction: number }
  | { type: 'ok'; value: Output }
  | { type: 'failure'; message: string }
export type Task = { file: Blob; request: Request }
export function render(
  device: Device,
  info: DeviceInfo,
  input: Input,
  progress: (n: number) => void,
): Rendered {
  const { frames, tail, start, events, audio } = input
  if (
    !Number.isSafeInteger(start) ||
    start < 0 ||
    !Number.isInteger(frames) ||
    frames <= 0 ||
    frames > maxFrames ||
    !Number.isInteger(tail) ||
    tail < 0 ||
    tail > RATE * 10 ||
    events.length > maxEvents ||
    audio.length > 2 ||
    audio.some((a) => a.length !== frames) ||
    (!info.input && audio.length) ||
    (!info.notes && events.some((e) => !('param' in e))) ||
    (!audio.length && !events.length)
  )
    throw Error('Choose an audio or note passage of up to 120 seconds for this device.')
  const clock = new TempoMap(input.tempo)
  const total = frames + tail + info.latency
  const planes = Array.from({ length: device.output }, () => new Float32Array(total))
  const then = performance.now()
  let event = 0,
    report = 0
  device.start()
  for (let at = 0; at < total; at += blockSize) {
    const time = start + at,
      beats = clock.frameToTick(time),
      tempo = clock.bpmAt(beats)
    const n = Math.min(blockSize, total - at)
    event = device.process(n, audio, planes, at, events, event, {
      beats: beats / PPQ,
      tempo,
      step: (clock.bpmAt(clock.frameToTick(time + n)) - tempo) / n,
      seconds: time / RATE,
    })
    if (!(at % (blockSize * 32)) && performance.now() - report > 40) {
      progress(at / total)
      report = performance.now()
    }
  }
  device.stop()
  let peak = 0
  for (const plane of planes) {
    plane.copyWithin(0, info.latency)
    for (let i = 0; i < frames + tail; i++) peak = Math.max(peak, Math.abs(plane[i]))
  }
  // Keep the float print exact. Attenuate auditions with over-unity peaks
  // and suggest that same trim on a new track before it reaches playback.
  const gainDb = peak > 1 ? Math.max(-48, Math.floor(10 * (-1 - 20 * Math.log10(peak))) / 10) : 0
  const pcm = { rate: RATE, channels: planes.map((a) => a.subarray(0, frames + tail)) }
  return { pcm, peak, gainDb, latency: info.latency, spent: performance.now() - then, info }
}
export async function execute({ file, request }: Task, progress: (n: number) => void): Promise<Output> {
  const buffer = await file.arrayBuffer()
  const wasm = await payload(new Uint8Array(buffer))
  const plan = boundedModule(wasm)
  progress(0.05)
  const lib = new Library(plan)
  if (request.op === 'scan') {
    const digest = await crypto.subtle.digest('SHA-256', buffer)
    const hash = Array.from(new Uint8Array(digest), (x) => x.toString(16).padStart(2, '0')).join('')
    lib.close()
    return { catalog: lib.catalog, hash, legacy: lib.m.legacy }
  }
  const device = lib.open(request.id)
  const info = device.configure(RATE, request.params, request.state)
  progress(0.1)
  const result =
    request.op === 'describe'
      ? info
      : request.op === 'save'
        ? device.save()
        : render(device, info, request.input, (n) => progress(0.1 + n * 0.9))
  device.close()
  lib.close()
  return result
}
