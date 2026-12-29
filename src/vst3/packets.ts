import type { Controls, DeviceInfo, Parameter } from '../webclap/device'
import { RATE, type PCM } from '../model'
import { id, parameters, maxPasses, maxSeconds } from './kit'

export type LabelControl = Parameter & { units: string[] }
export type LabInfo = Omit<DeviceInfo, 'params'> & { params: LabelControl[] }
export const limits: Record<number, { min: number; max: number; unit: string; step: number }> = {
  3165055: { min: -37, max: 36, unit: 'dB', step: 0.1 },
  110749: { min: -100, max: 100, unit: '%', step: 1 },
  113126854: { min: 0, max: 200, unit: '%', step: 0.1 },
  1170633140: { min: 20, max: 500, unit: 'Hz', step: 1 },
}
function normalized(p: Parameter, value: number) {
  const x = Math.max(0, Math.min(1, (value - p.min) / (p.max - p.min)))
  return p.id === 1170633140 ? Math.sqrt(x) : x
}
export type Start = { op: 'open'; kit: Blob; device: Blob }
export type JobRequest = {
  op: 'render'
  serial: number
  audio: Float32Array[]
  values: Controls
  ramp: Controls
}
export type RenderResult = { pcm: PCM; gainDb: number; peak: number; spent: number; serial: number }
export type Reply =
  | { op: 'opening'; step: string }
  | { op: 'ready'; info: LabInfo; elapsed: number }
  | { op: 'error'; message: string }
  | { op: 'done'; result: RenderResult }
const magic = 0x31584d56
const decode = new TextDecoder('utf-8', { fatal: true })
export function readCatalog(data: Uint8Array): LabInfo {
  if (!data.length || data.length > 128 * 1024) throw Error('Invalid VST3 parameter list.')
  const lines = decode.decode(data).trimEnd().split(/\r?\n/)
  if (lines.length !== parameters.length) throw Error('Unexpected number of controls.')
  const params = lines.map((line, i) => {
    const [key, step, initial, name, ...units] = line.split('\t')
    const steps = Number(step),
      n = Number(initial)
    if (
      +key !== parameters[i] ||
      !name ||
      name.length > 128 ||
      !Number.isInteger(steps) ||
      steps < 0 ||
      !Number.isFinite(n) ||
      n < 0 ||
      n > 1 ||
      units.length !== (steps > 0 && steps <= 64 ? steps : 100) + 1
    )
      throw Error('This build has an unexpected control layout.')
    const discrete = steps > 0 && steps <= 64
    if (!discrete && !limits[+key]) throw Error('This control has no reviewed value mapping.')
    const { min, max } = discrete ? { min: 0, max: steps } : limits[+key]
    const raw = min + (max - min) * (+key === 1170633140 ? n * n : n)
    const value = discrete ? Math.round(raw) : Math.round(raw * 100) / 100
    return {
      id: +key,
      name,
      group: '',
      min,
      max,
      value,
      initial: value,
      stepped: discrete,
      choices: discrete
        ? units.map((s, i) => s || (steps === 1 ? (i ? 'On' : 'Off') : String(i)))
        : undefined,
      readonly: false,
      automatable: true,
      units,
    }
  })
  return {
    plugin: {
      id,
      name: 'Open Utility',
      version: '0.5.0',
      vendor: 'Hamelatoire',
      description: 'Windows x64 VST3 stereo utility',
      features: ['audio-effect'],
    },
    input: 2,
    output: 2,
    notes: undefined,
    state: false,
    latency: 0,
    tail: 0,
    params,
  }
}
export function display(p: LabelControl, value: number) {
  if (p.choices) return p.choices[Math.round(value)] ?? String(value)
  if (p.id === 3165055 && value < -36) return '−∞ dB'
  if (p.id === 110749) return value === 0 ? 'Center' : Math.abs(value) + '% ' + (value > 0 ? 'right' : 'left')
  return value + ' ' + limits[p.id].unit
}
export function encodeAudio(task: JobRequest, info: LabInfo) {
  const { audio, serial } = task,
    n = audio[0]?.length
  if (
    !n ||
    n > maxSeconds * RATE ||
    audio.length !== 2 ||
    audio[1].length !== n ||
    !Number.isInteger(serial) ||
    serial < 1 ||
    serial > maxPasses
  )
    throw Error('Choose a stereo passage up to 60 seconds long.')
  const bytes = new Uint8Array(16 + 24 * info.params.length + 8 * n)
  const fields = new DataView(bytes.buffer)
  fields.setUint32(0, magic, true)
  fields.setUint32(4, serial, true)
  fields.setUint32(8, n, true)
  fields.setUint32(12, info.params.length, true)
  let at = 16
  for (const p of info.params) {
    const start = task.values[p.id] ?? p.value,
      end = task.ramp[p.id] ?? start
    if (
      ![start, end].every(
        (x) => Number.isFinite(x) && x >= p.min && x <= p.max && (!p.stepped || Number.isInteger(x)),
      )
    )
      throw Error('Check the ' + p.name + ' setting.')
    fields.setUint32(at, p.id, true)
    fields.setFloat64(at + 8, normalized(p, start), true)
    fields.setFloat64(at + 16, normalized(p, end), true)
    at += 24
  }
  const floats = new Float32Array(bytes.buffer, at)
  floats.set(audio[0])
  floats.set(audio[1], n)
  for (let i = 0; i < floats.length; i++)
    if (!Number.isFinite(floats[i]) || Math.abs(floats[i]) > 16)
      throw Error('Lower the clip gain before rendering.')
  return bytes
}
export function checkOutput(bytes: Uint8Array, n: number, serial: number, spent: number): RenderResult {
  if (!Number.isSafeInteger(n) || n <= 0 || n > maxSeconds * RATE || bytes?.length !== 16 + n * 8)
    throw Error('Incomplete stereo print.')
  const values = new DataView(bytes.buffer, bytes.byteOffset, 16)
  if (
    values.getUint32(0, true) !== magic ||
    values.getUint32(4, true) !== serial ||
    values.getUint32(8, true) !== n ||
    values.getUint32(12, true) !== parameters.length
  )
    throw Error('The VST3 result does not match this pass.')
  const pcm = new Float32Array(bytes.slice(16).buffer)
  let peak = 0
  for (let i = 0; i < pcm.length; i++) {
    const v = Math.abs(pcm[i])
    if (!Number.isFinite(v) || v > 16) throw Error('Excessive output. Lower the effect gain before retrying.')
    peak = Math.max(v, peak)
  }
  const gainDb = peak > 1 ? Math.floor((-1 - 20 * Math.log10(peak)) * 10) / 10 : 0
  return { serial, spent, gainDb, peak, pcm: { rate: RATE, channels: [pcm.subarray(0, n), pcm.subarray(n)] } }
}
