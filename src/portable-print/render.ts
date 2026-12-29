import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from '@noble/hashes/utils.js'
import { BLOCK, Renderer, type TapSink } from '../engine/render'
import { RATE, type Instrument, type Job, type Sources } from '../model'
import { RENDER_SIZE } from '../media/common'
import { ProgramMeter } from '../media/meter'
import { waveHeader } from '../media/pcm'
import { readBlock } from '../media/stream'
import { printSong, windowFor } from '../media/window'
import { LIMIT_ALIGNMENT, sizeFor, type AudioPrint, type PrintRequest, type Rendered } from './types'

/** Each track owns one reusable interleaving block. The stored parts are
 * immutable Blob snapshots and are not read back into a full-file buffer. */
class Output {
  private readonly block = new DataView(new ArrayBuffer(RENDER_SIZE * 8))
  private readonly hash = sha256.create()
  private readonly parts: BlobPart[] = []
  private count = 0
  private written = 0
  private peak = 0
  private over = 0
  private first = -1
  private end = 0
  constructor(
    private source: string,
    private delay: number,
    private frames: number,
    header: Uint8Array<ArrayBuffer>,
  ) {
    this.hash.update(header)
    this.parts.push(header)
  }
  readonly add: TapSink = (left, right, n, frame) => {
    const base = this.written + this.count
    if (frame !== base || this.count + n > RENDER_SIZE) throw Error('A channel lost its print position.')
    const data = this.block
    for (let i = 0; i < n; i++) {
      const x = Math.fround(left[i]),
        y = Math.fround(right[i])
      const peak = Math.max(Math.abs(x), Math.abs(y))
      if (!Number.isFinite(peak))
        throw Error('Non-finite audio on a channel print. Check the processor settings.')
      this.peak = Math.max(this.peak, peak)
      if (peak > 1) this.over++
      if (peak > 1e-6) {
        if (this.first === -1) this.first = base + i
        this.end = base + i + 1
      }
      const at = 8 * (this.count + i)
      data.setFloat32(at, x, true)
      data.setFloat32(at + 4, y, true)
    }
    this.count += n
  }
  flush(n: number) {
    if (this.count !== n) throw Error('One or more print blocks did not align.')
    const bytes = new Uint8Array(this.block.buffer, 0, n * 8)
    this.hash.update(bytes)
    this.parts.push(new Blob([bytes]))
    this.written += n
    this.count = 0
  }
  finish(): AudioPrint {
    const blob = new Blob(this.parts, { type: 'audio/wav' })
    if (this.count || this.written !== this.frames || blob.size !== 56 + 8 * this.frames)
      throw Error('Incomplete channel print.')
    return {
      source: this.source,
      assetId: bytesToHex(this.hash.digest()),
      blob,
      delay: this.delay,
      peak: this.peak,
      over: this.over,
      first: this.first,
      end: this.end,
    }
  }
}

async function stage(r: Renderer, sources: Sources, n: number, job: Job) {
  let need = r.reserve(r.frame, n)
  while (need.bytes > r.stats.limit) {
    if (n <= 1) throw Error('The active source pages exceed the render cache. Freeze some tracks first.')
    n = n > BLOCK ? Math.max(BLOCK, Math.floor(n / (BLOCK * 2)) * BLOCK) : Math.max(1, Math.floor(n / 2))
    need = r.reserve(r.frame, n)
  }
  for (let i = 0; i < need.pages.length; i += 4) {
    job.signal?.throwIfAborted()
    await Promise.all(
      need.pages.slice(i, i + 4).map(async ({ id, index }) => {
        const stream = sources[id]?.stream
        if (!stream) throw Error('A streamed source is missing. Relink the original media.')
        r.feed(id, index, await readBlock(stream, index))
      }),
    )
  }
  return n
}

/** Capture the master and post-fader taps in one compensated graph.
 * All taps see the same sidechain signals, shared effects and source cut. */
export async function renderPrints(request: PrintRequest, job: Job = {}): Promise<Rendered> {
  job.signal?.throwIfAborted()
  const { song, sources, picks } = request
  if (song.rate !== RATE) throw Error('Portable prints require a 48 kHz project.')
  const options = { format: 'wav', rate: RATE, tail: true } as const
  const plan = printSong(song, options)
  const ids = [song.master.id, ...picks]
  if (new Set(ids).size !== ids.length || !ids.length) throw Error('Each channel can be printed once.')
  for (const track of [...plan.tracks, plan.master]) {
    const requireSource = (id: string) => {
      if (!Object.hasOwn(sources, id) || !(sources[id]?.stream || sources[id]?.channels?.length))
        throw Error('Missing source on ' + track.name + '. Relink the original before printing.')
    }
    function instrument(v: Instrument) {
      if (v.assetId) requireSource(v.assetId)
      v.zones?.forEach((z) => requireSource(z.assetId))
      v.layers?.forEach(instrument)
    }
    if (track.instrument) instrument(track.instrument)
    for (const c of track.clips) if (c.kind === 'audio') requireSource(c.assetId)
    for (const e of track.effects) if (e.enabled && e.assetId) requireSource(e.assetId)
  }
  const { frames, body } = windowFor(plan, options, sources)
  sizeFor(frames, ids.length)
  const r = new Renderer(plan, sources, RATE)
  const delays = ids.map((id) => r.tapDelay(id))
  if (delays.reduce((a, b) => a + b * 16, 0) > LIMIT_ALIGNMENT)
    throw Error('Delay compensation needs too much memory for this many taps. Select fewer channels.')
  const header = waveHeader({ frames, rate: RATE, channels: 2, bits: 32 })
  const taps = ids.map((key, i) => new Output(key, delays[i], frames, header))
  r.captureMany(new Map(taps.map((tap, i) => [ids[i], tap.add])))
  r.releaseSources(body)
  const meter = new ProgramMeter(RATE, 2)
  const left = new Float32Array(RENDER_SIZE),
    right = new Float32Array(RENDER_SIZE)
  const paging = Object.values(sources).some((s) => s.stream)
  let peakCache = 0
  for (let at = 0; at < frames;) {
    job.signal?.throwIfAborted()
    let n = Math.min(RENDER_SIZE, (at < body ? body : frames) - at)
    if (paging) {
      n = await stage(r, sources, n, job)
      peakCache = Math.max(peakCache, r.stats.bytes)
      job.signal?.throwIfAborted()
    }
    r.render(left, right, 0, n)
    if (r.faults || r.stats.missingFrames)
      throw Error('A print encountered invalid or missing audio. Check media and processor settings.')
    meter.add(left, right, n)
    for (const tap of taps) tap.flush(n)
    at += n
    job.progress?.((0.99 * at) / frames)
  }
  job.signal?.throwIfAborted()
  const { truePeakDb, lufs } = meter.finish()
  const outputs = taps.map((t) => t.finish())
  job.progress?.(1)
  job.signal?.throwIfAborted()
  return {
    latency: r.latency,
    frames,
    body,
    outputs,
    peakCache,
    ...(Number.isFinite(truePeakDb) ? { truePeakDb } : {}),
    ...(Number.isFinite(lufs) ? { lufs } : {}),
  }
}
