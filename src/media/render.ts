import type { Instrument, Job, Song, Sources } from '../model'
import { BLOCK, Renderer } from '../engine/render'
import { printSong, windowFor } from './window'
import { RENDER_SIZE } from './common'
import { BlobOutput, encoding, Quantizer, startEncoder, type Encoder, type OutputWriter } from './encode'
import { ProgramMeter } from './meter'
import { PrintLimiter } from './limiter'
import { printedCues } from './cues'
import { broadcastSample } from './broadcast'
import { readBlock } from './stream'
import { portion, type ExportOptions, type ExportReport, type Mixdown } from './types'

function measuredGain(report: ExportReport, options: ExportOptions) {
  const { normalizeDb, loudnessLufs, ceilingDb } = options
  let gain = 0
  if (normalizeDb !== undefined) {
    if (!Number.isFinite(normalizeDb) || normalizeDb > 0 || normalizeDb < -120)
      throw new Error('Choose a peak target from −120 to 0 dBFS.')
    if (Number.isFinite(report.peakDb)) gain = normalizeDb - report.peakDb
  }
  if (loudnessLufs !== undefined) {
    if (normalizeDb !== undefined) throw new Error('Choose peak or loudness normalization.')
    if (!Number.isFinite(loudnessLufs) || loudnessLufs < -70 || loudnessLufs > 0)
      throw new Error('Choose a target from −70 to 0 LUFS.')
    if (!Number.isFinite(report.lufs))
      throw new Error('Loudness targeting needs at least 400 ms of audible material above the gate.')
    gain = loudnessLufs - report.lufs
  }
  if (ceilingDb !== undefined) {
    if (!Number.isFinite(ceilingDb) || ceilingDb > 0 || ceilingDb < -120)
      throw new Error('Choose a true-peak ceiling from −120 to 0 dBTP.')
    gain = Math.min(gain, ceilingDb - report.truePeakDb)
  }
  return gain
}

/** Pure PCM and absolute control envelopes are functions of time. They need
 * no earlier samples to establish filter state. Keep the original render
 * block origin for fractional source phase and sample-exact control ramps.
 * Any stateful, modulated or unknown processing takes the full path. */
export function selectionPrerollStart(plan: Song, sample: number) {
  if (sample < RENDER_SIZE || plan.vcas?.length) return 0
  for (const t of [...plan.tracks, plan.master]) {
    if (t.instrument || t.midiInput || t.macros?.length || t.effects.some((f) => f.enabled)) return 0
    if (t.automation.some((l) => l.mod)) return 0
    if (t.clips.some((c) => c.kind !== 'audio' || c.automation?.some((l) => l.mod))) return 0
  }
  return sample - (sample % RENDER_SIZE)
}

/** Render to an asynchronous random-access destination. Notes, sidechains,
 * filter histories and feedback paths receive continuous pre-roll. */
export async function renderTo(
  song: Song,
  sources: Sources,
  options: ExportOptions,
  write: OutputWriter | undefined,
  job: Job = {},
  external?: Encoder,
): Promise<ExportReport> {
  job.signal?.throwIfAborted()
  const plan = printSong(song, options)
  for (const track of [...plan.tracks, plan.master]) {
    function checkInstrument(instrument: Instrument) {
      if (
        (instrument.assetId && !sources[instrument.assetId]) ||
        instrument.zones?.some((zone) => !sources[zone.assetId])
      )
        throw new Error('Missing instrument source on ' + track.name + '. Relink it before exporting.')
      instrument.layers?.forEach(checkInstrument)
    }
    if (track.instrument) checkInstrument(track.instrument)
    if (track.effects.some((fx) => fx.enabled && fx.assetId && !sources[fx.assetId]))
      throw new Error('Missing effect media on ' + track.name + '. Relink it before exporting.')
    for (const clip of track.clips) {
      if (clip.kind === 'audio' && !sources[clip.assetId])
        throw new Error('Missing audio for ' + clip.name + '. Relink it before exporting.')
    }
  }
  const { start, body, rate, frames, range } = windowFor(plan, options, sources)
  const timeline = options.continuousRange ?? range
  if (
    !Number.isSafeInteger(timeline.start) ||
    !Number.isSafeInteger(timeline.end) ||
    timeline.start < 0 ||
    timeline.start > range.start ||
    timeline.end < range.end ||
    timeline.end > 1e12 ||
    (options.tail && timeline.end !== range.end)
  )
    throw new Error('Marker sections must stay within their continuous render range.')
  const release = Math.round((timeline.end * rate) / song.rate)
  const sequenceStart = Math.round((timeline.start * rate) / song.rate)
  const origin = options.bwfOrigin ?? 0
  const spec = encoding(options, rate, frames, broadcastSample(range.start, origin, rate, song.rate))
  if (spec.format === 'wav' && options.embedMarkers !== false)
    spec.cues = printedCues(song, range.start, range.end, rate)
  const streaming = Object.values(sources).some((source) => source.stream)
  const left = new Float32Array(RENDER_SIZE),
    right = new Float32Array(RENDER_SIZE)
  const quantizer = new Quantizer(spec)
  const pass = async (step: Job, gainDb: number, encoder?: Encoder, dynamic = false, safetyTrimDb = 0) => {
    const renderer = new Renderer(plan, sources, rate)
    const seekTo = options.continuousRange && spec.dither ? sequenceStart : start
    const first = selectionPrerollStart(plan, seekTo)
    if (first > 0) renderer.seekOutputSample(first)
    // Announce a selection cut before any lookahead processor is primed.
    renderer.releaseSources(release * renderer.step)
    if (options.cacheBytes !== undefined) renderer.cacheLimit(options.cacheBytes)
    if (options.tap) renderer.tap(options.tap)
    if (options.masterInput) renderer.isolateMasterInput(options.masterInput)
    const meter = new ProgramMeter(rate, spec.channels)
    const limiter = dynamic
      ? new PrintLimiter(rate, spec.channels, options.ceilingDb!, options.releaseMs)
      : undefined
    const trim = 10 ** (safetyTrimDb / 20)
    const gain = 10 ** (gainDb / 20)
    const denominator = start + frames
    let position = first,
      maxCacheBytes = 0
    let delivered = 0
    const output = async (count: number) => {
      const valid = limiter ? limiter.process(left, right, count) : count
      if (valid === 0) return
      if (trim !== 1) {
        for (let i = 0; i < valid; i++) {
          left[i] *= trim
          right[i] *= trim
        }
      }
      meter.add(left, right, valid)
      if (encoder) await encoder.add(quantizer.pack(left, right, valid), delivered, { left, right })
      delivered += valid
    }
    while (position < denominator) {
      step.signal?.throwIfAborted()
      const relative = position - start
      const end = relative < 0 ? start : relative < body ? start + body : denominator
      let count = Math.min(RENDER_SIZE, end - position)
      if (streaming) {
        // Reserve the entire working set before any new read can evict a
        // page needed in this block. Fast playback and multichannel PCM can
        // span much more native data than one stereo output block suggests.
        let pending = renderer.reserve(renderer.frame, Math.ceil(count * renderer.step))
        while (pending.bytes > renderer.stats.limit) {
          if (count <= 1)
            throw new Error(
              'The active source pages exceed the audio cache. Freeze tracks or use narrower source files.',
            )
          // Preserve the renderer's regular block boundaries where the cache
          // can hold at least one quantum. Irregular calls can change the low
          // bits of fractional source phase and the filters fed by that phase.
          count =
            count > BLOCK
              ? Math.max(BLOCK, Math.floor(count / (2 * BLOCK)) * BLOCK)
              : Math.max(1, Math.floor(count / 2))
          pending = renderer.reserve(renderer.frame, Math.ceil(count * renderer.step))
        }
        const required = pending.pages
        // Keep the number of simultaneous disk reads independent of track count.
        for (let i = 0; i < required.length; i += 4) {
          step.signal?.throwIfAborted()
          await Promise.all(
            required.slice(i, i + 4).map(async ({ id, index }) => {
              const stream = sources[id]?.stream
              if (!stream) throw new Error('A streamed source is unavailable. Reopen or relink the file.')
              renderer.feed(id, index, await readBlock(stream, index))
            }),
          )
        }
        maxCacheBytes = Math.max(maxCacheBytes, renderer.stats.bytes)
      }
      step.signal?.throwIfAborted()
      renderer.render(left, right, 0, count)
      if (renderer.stats.missingFrames)
        throw new Error('The source cache could not hold the active audio. Freeze some tracks and try again.')
      if (renderer.faults)
        throw new Error('Non-finite samples in the mix. Check effect settings and source audio.')
      if (relative >= 0) {
        for (let i = 0; i < count; i++) {
          const x = left[i],
            y = right[i]
          if (spec.channels === 1) left[i] = (x + y) * 0.5 * gain
          else {
            left[i] = x * gain
            right[i] = y * gain
          }
          if (!Number.isFinite(left[i]) || !Number.isFinite(right[i]))
            throw new Error('Audio exceeds the floating-point range.')
        }
        await output(count)
      } else if (encoder && options.continuousRange && position + count > sequenceStart) {
        quantizer.skip(position + count - Math.max(position, sequenceStart))
      }
      position += count
      step.progress?.((position - first) / (denominator - first))
    }
    step.signal?.throwIfAborted()
    if (limiter) {
      left.fill(0, 0, limiter.delayFrames)
      right.fill(0, 0, limiter.delayFrames)
      await output(limiter.delayFrames)
    }
    if (delivered !== frames) throw new Error('Offline print did not preserve the requested interval.')
    const report = meter.finish(gainDb + safetyTrimDb)
    if (limiter)
      report.limiter = { reductionDb: limiter.reductionDb, safetyTrimDb, delayFrames: limiter.delayFrames }
    if (streaming) {
      const { evictions, missingFrames } = renderer.stats
      report.stream = { maxCacheBytes, evictions, missingFrames }
    }
    return report
  }
  const dynamic = options.peakMode === 'limit' && options.ceilingDb !== undefined
  const needsAnalysis =
    options.normalizeDb !== undefined ||
    options.loudnessLufs !== undefined ||
    (options.ceilingDb !== undefined && !dynamic)
  const passes = 1 + Number(needsAnalysis) + Number(dynamic)
  let stage = 0
  const step = () => {
    const current = stage++
    return portion(job, current / passes, stage / passes)
  }
  const gainDb = needsAnalysis
    ? measuredGain(await pass(step(), 0), dynamic ? { ...options, ceilingDb: undefined } : options)
    : 0
  let safetyTrimDb = 0
  if (dynamic) {
    // Gain ramps change the interpolation result. Measure the complete
    // processed signal, then remove any residual overrun on the final pass.
    const analysis = await pass(step(), gainDb, undefined, true)
    safetyTrimDb = Math.min(0, options.ceilingDb! - analysis.truePeakDb - 1e-5)
    if (!write && !external && !safetyTrimDb) {
      job.progress?.(1)
      return analysis
    }
  }
  if (!write && !external) return pass(step(), gainDb, undefined, dynamic, safetyTrimDb)
  const encoder = external ?? (await startEncoder(spec, write!))
  try {
    const report = await pass(portion(job, stage / passes, 0.99), gainDb, encoder, dynamic, safetyTrimDb)
    await encoder.finish()
    job.signal?.throwIfAborted()
    job.progress?.(1)
    return report
  } catch (error) {
    await encoder.cancel()
    throw error
  }
}

export async function renderFile(
  song: Song,
  sources: Sources,
  options: ExportOptions,
  job: Job = {},
): Promise<Mixdown> {
  const output = new BlobOutput()
  const report = await renderTo(song, sources, options, output.write, job)
  return { blob: output.file(options.format), report }
}
