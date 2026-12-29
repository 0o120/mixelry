import { type Contour } from '../../analysis/music'
import { contour, pitchOf } from '../../analysis/musical/pitchDetection'
import { detectOnsets } from '../../analysis/musical/rhythm'
import { median } from '../../analysis/sync/types'
import { dryWindow } from '../../analysis/sync/verify'
import type { Region } from '../../analysis/read'
import { nativeChannel, stereoClip } from '../../channels'
import { sourceAt } from '../../engine/pages'
import { clamp } from '../../domain'
import { RATE, type AudioClip, type Job, type PCM } from '../../model'
import { maxPhrase, type Source } from './state'

export type Syllable = {
  at: number
  end: number
  body: number
  attack: number
  level: number
  air: number
  pitch: number
  voiced: number
}
export type Observation = {
  pitch: Contour
  syllables: Syllable[]
  peaks: Float32Array
  rmsDb: number
}
export type Analyzed = { pcm: PCM; data: Observation }

export function rawClip(source: Source): AudioClip {
  return { ...source, kind: 'audio', id: 'backing-dry', start: 0, gainDb: 0, fadeIn: 0, fadeOut: 0 }
}
export function portion(job: Job, from: number, to: number): Job {
  return { signal: job.signal, progress: (f) => job.progress?.(from + clamp(f, 0, 1) * (to - from)) }
}

/** Keep worker input bounded by the mapped phrase. No project PCM buffer is
 * transferred or detached, even for a one-channel crop of a long source. */
export function localInput(source: Source, pcm: PCM): Region {
  const clip = rawClip(source)
  if (clip.length < 3840 || clip.length > maxPhrase)
    throw Error('Choose a phrase from 80 ms to 90 seconds. Use a timeline selection for a longer clip.')
  const count = pcm.stream?.channels ?? pcm.channels.length
  const indices = Array.from({ length: stereoClip(clip, count) ? 2 : 1 }, (_, i) =>
    nativeChannel(clip, i, count),
  )
  if (indices.some((i) => !Number.isSafeInteger(i) || i < 0 || i >= count))
    throw Error('Choose an available source channel.')
  if (pcm.stream) return { clip, pcm: { rate: pcm.rate, stream: pcm.stream, channels: [] } }
  const first = sourceAt(clip, 0, pcm.rate / RATE),
    last = sourceAt(clip, clip.length - 1, pcm.rate / RATE)
  const a = Math.max(0, Math.floor(Math.min(first, last)) - 512)
  const b = Math.min(pcm.channels[0].length, Math.ceil(Math.max(first, last)) + 513)
  if (!(b > a) || (b - a) * indices.length * 4 > 64 * 1024 ** 2)
    throw Error('This phrase exceeds 64 MiB of source audio. Choose a shorter range.')
  const channels = indices.map((i) => new Float32Array(pcm.channels[i].subarray(a, b)))
  clip.offset -= a
  if (clip.warp) clip.warp = clip.warp.map((p) => ({ ...p, source: p.source - a }))
  delete clip.channel
  delete clip.channelRight
  return { clip, pcm: { rate: pcm.rate, channels } }
}

export async function readPhrase(input: Region, job: Job = {}): Promise<PCM> {
  const { clip, pcm } = input
  const n = clip.length
  if (!Number.isSafeInteger(n) || n < 3840 || n > maxPhrase) throw Error('Use a phrase up to 90 seconds.')
  const count = pcm.stream?.channels ?? pcm.channels.length
  const k = stereoClip(clip, count) ? 2 : 1
  if (
    !pcm.stream &&
    pcm.rate === RATE &&
    clip.speed === 1 &&
    !clip.reverse &&
    !clip.warp?.length &&
    Number.isInteger(clip.offset) &&
    clip.offset >= 0 &&
    clip.offset + n <= pcm.channels[0].length
  ) {
    job.signal?.throwIfAborted()
    return {
      rate: RATE,
      channels: Array.from({ length: k }, (_, i) =>
        pcm.channels[nativeChannel(clip, i, count)].subarray(clip.offset, clip.offset + n),
      ),
    }
  }
  const channels = Array.from({ length: k }, () => new Float32Array(n))
  for (let i = 0; i < n;) {
    job.signal?.throwIfAborted()
    let frames = Math.min(n - i, 48000)
    if (pcm.stream) {
      const pos = sourceAt(clip, i, pcm.rate / RATE)
      while (
        frames > 1 &&
        (Math.abs(sourceAt(clip, i + frames - 1, pcm.rate / RATE) - pos) + 520) * count * 4 > 12 * 1024 ** 2
      )
        frames = Math.max(1, frames >> 1)
    }
    const pair = await dryWindow(input, clip.start + i, frames)
    channels.forEach((plane, c) => plane.set(pair[c], i))
    i += frames
    job.progress?.(i / n)
  }
  return { rate: RATE, channels }
}

const hop = 240 // 5 ms
const db = (v: number) => 10 * Math.log10(Math.max(1e-12, v))
function envelope(signal: Float32Array) {
  const power = new Float32Array(Math.ceil(signal.length / hop))
  const brightness = new Float32Array(power.length)
  const peaks = new Float32Array(1200)
  let total = 0,
    previous = 0,
    top = 0
  for (let i = 0; i < power.length; i++) {
    const end = Math.min(signal.length, (i + 1) * hop)
    let rms = 0,
      diff = 0
    for (let j = i * hop; j < end; j++) {
      const v = signal[j]
      if (!Number.isFinite(v)) throw Error('This source contains invalid samples.')
      rms += v * v
      diff += (v - previous) ** 2
      previous = v
      const column = Math.floor((j * peaks.length) / signal.length)
      peaks[column] = Math.max(Math.abs(v), peaks[column])
    }
    power[i] = rms / hop
    brightness[i] = db(diff / (rms + 1e-11))
    top = Math.max(top, power[i])
    total += rms
  }
  return { power, brightness, peaks, rmsDb: db(total / signal.length), top }
}

function syllables(signal: Float32Array, pitch: Contour, env: ReturnType<typeof envelope>) {
  const { power, brightness, top } = env
  const points = pitch.points
  if (!points.length || top < 1e-10) return []
  const hits = detectOnsets(signal, RATE, 0.58)
  const floor = Math.max(1e-9, top * 0.00045)
  const candidates: number[] = []
  let quiet = 1000
  for (let i = 0; i < power.length; i++) {
    if (power[i] < floor) {
      quiet++
      continue
    }
    if (quiet >= 5 && power[i + 1] >= floor * 0.65) candidates.push(i * hop)
    quiet = 0
  }
  // Continuous singing can join vowels without a silent gap. Look for a
  // spectral attack or a sustained new vowel following a dip in energy.
  for (const hit of hits) {
    const i = Math.floor(hit.frame / hop)
    let before = 0,
      after = 0
    for (let j = -9; j <= 8; j++) {
      const v = power[i + j] ?? 0
      if (j < -1) before += v
      else if (j >= 0) after += v
    }
    if (after > floor * 7 && (after > 2.65 * before || (brightness[i] > -9 && after > before * 0.45)))
      candidates.push(hit.frame)
  }
  for (let i = 0; i < points.length; i++) {
    const frame = points[i].frame
    if (!i || frame - points[i - 1].frame >= 0.065 * RATE) {
      let j = Math.floor(frame / hop)
      const limit = Math.max(0, j - 12)
      while (j > limit && power[j - 1] >= floor) j--
      candidates.push(Math.min(frame, j * hop))
    }
  }
  candidates.sort((a, b) => a - b)
  const starts: number[] = []
  for (const n of candidates) {
    const last = starts.at(-1)
    if (last !== undefined && n - last < 0.086 * RATE) continue
    const near = hits.find((p) => Math.abs(p.frame - n) < hop * 1.7)
    starts.push(near?.frame ?? n)
  }
  const found: Syllable[] = []
  let cursor = 0
  for (const [i, at] of starts.entries()) {
    const limit = starts[i + 1] ?? signal.length
    while (cursor < points.length && points[cursor].frame < at - 2 * hop) cursor++
    const from = cursor
    while (cursor < points.length && points[cursor].frame < limit - 2 * hop) cursor++
    if (cursor - from < 4) continue
    const voiced = points.slice(from, cursor)
    const body = Math.max(at, voiced[0].frame)
    const a = Math.floor(at / hop)
    // A partial block straddling the next onset belongs to neither vowel.
    // Counting it here would inflate the preceding duration by the silence.
    let end = i + 1 < starts.length ? Math.floor(limit / hop) : power.length
    while (end > a && power[end - 1] < floor) end--
    if (end - a < 10) continue
    let level = 0,
      air = 0,
      weight = 0,
      attack = 0
    for (let j = a; j < end; j++) {
      level += power[j]
      if (j < a + 6) attack += power[j]
      const w = Math.sqrt(power[j])
      air += brightness[j] * w
      weight += w
    }
    found.push({
      at,
      end: Math.min(limit, end * hop),
      body,
      attack: db(attack / (level + 1e-11)),
      level: db(level / (end - a)),
      air: air / Math.max(1e-9, weight),
      pitch: median(voiced.map(pitchOf)),
      voiced: clamp((2 * voiced.length) / (end - a), 0, 1),
    })
  }
  return found
}

export async function observe(pcm: PCM, job: Job = {}): Promise<Observation> {
  job.signal?.throwIfAborted()
  if (pcm.rate !== RATE || pcm.channels.length < 1 || pcm.channels.length > 2)
    throw Error('Analysis requires a project-rate vocal phrase.')
  const clip: AudioClip = {
    id: 'monitor',
    kind: 'audio',
    assetId: 'monitor',
    name: 'Vocal',
    offset: 0,
    start: 0,
    length: pcm.channels[0].length,
    speed: 1,
    gainDb: 0,
    fadeIn: 0,
    fadeOut: 0,
  }
  const pitch = await contour({ clip, pcm }, portion(job, 0, 0.82), { minHz: 58, maxHz: 1050 })
  const signal = pcm.channels[pitch.channel]
  const data = envelope(signal)
  job.signal?.throwIfAborted()
  const found = syllables(signal, pitch, data)
  job.progress?.(1)
  return { pitch, syllables: found, peaks: data.peaks, rmsDb: data.rmsDb }
}

export async function analyzePhrase(input: Region, job: Job = {}): Promise<Analyzed> {
  const pcm = await readPhrase(input, portion(job, 0, 0.25))
  const data = await observe(pcm, portion(job, 0.25, 1))
  return { pcm, data }
}
