import type { Effect, Instrument, Song, Track } from '../model'
import { grooveLibrary, validateChain } from '../groove/state'
import { runtimeState } from '../processor-state'
import { isModal, modalHost, modalKey, MODAL_BANK_BYTES, MODAL_SCRATCH_BYTES } from './modal'
import { BANDLIMIT_BYTES, PHASE_BANK_BYTES } from './bandlimit'
import { OSCILLATOR_BYTES } from './oscillator'
import { SAMPLE_TABLE_BYTES } from './sampler'
import { bankStep, kernelBytes, kernelKey, radialBytes } from './sample'
import { bound } from './math'
import { DEFAULT_CACHE_BYTES, type SourceMap } from './pages'
import { BLOCK } from './rack'
import { controlled, effectActive, oversampleFactor, oversamplingLatency } from './effect-core'

/** Inspect planned sample buffers and potential load without allocating a
 * processor. Numeric arrays only. Object, codec and driver overhead are
 * deliberately excluded. Counts never include paths, names or metadata. */
export function estimateResources(song: Song, sources: SourceMap, rate = song.rate) {
  let grooves: ReturnType<typeof grooveLibrary> | undefined
  const used = new Set<string>()
  let clips = 0,
    notes = 0,
    processors = 0,
    voices = 0,
    streams = 0
  let residentBytes = 0,
    previewBytes = 0,
    insertBytes = 0,
    libraryBytes = 0
  let oversampled = 0,
    convolution = 0,
    maxOversample = 1
  let oversampleMacs = 0,
    convolutionMacs = 0,
    activeRoutes = 0
  const warnings: string[] = []
  const coefficientBanks = new Set<string>()
  const modeBanks = new Set<string>(),
    phaseBanks = new Set<number>()
  let sourceTables = 0,
    modeScratch = 0,
    pressureBytes = 0,
    radial = false
  function instrument(inst: Instrument, depth = 0) {
    if (depth > 8) throw new Error('Instrument layers exceed the supported depth')
    if (inst.assetId) used.add(inst.assetId)
    for (const zone of inst.zones ?? []) used.add(zone.assetId)
    const current = runtimeState(inst)
    if (current) {
      const polyphony = isModal(current.type) ? modalHost[current.type].voices : 32
      voices += bound(Math.round(current.params.voices ?? polyphony), 1, 64)
      if (isModal(current.type)) {
        modeBanks.add(
          modalKey(current.type, rate, bound(current.params.tune ?? 0, -2400, 2400), current.params),
        )
        modeScratch += MODAL_SCRATCH_BYTES
      }
      if (current.type === 'phase') phaseBanks.add(bound(current.params.skew ?? 0.32, 0.1, 0.9))
    }
    for (const layer of inst.layers ?? []) instrument(layer, depth + 1)
  }
  function processor(track: Track, e: Effect) {
    if (e.assetId) used.add(e.assetId)
    if (!effectActive(track, e) || !runtimeState(e)) return
    processors++
    const p = e.params
    switch (e.type) {
      case 'vocalTune':
        // Reserve one freestanding Wasm instance, PCM buffers and history.
        insertBytes += 132 * 1024 + 5 * Math.ceil(0.016 * rate) * 8
        if (e.params.follow && song.chords) insertBytes += song.chords.length * 10
        break
      case 'delay': {
        const span = controlled(track, 'fx:' + e.id + ':time') ? 2 : bound(p.time ?? 0.25, 0.001, 2)
        insertBytes += (Math.ceil(span * rate) + 1) * 8
        break
      }
      case 'reverb':
        insertBytes += Math.ceil(
          (0.352 * bound(p.size ?? 1, 0.25, 2) * 4 + bound(p.preDelay ?? 14, 0, 250) * 0.008) * rate,
        )
        break
      case 'pitch':
        insertBytes += (Math.round((bound(p.window ?? 50, 15, 120) * rate) / 1000) + 8) * 8
        break
      case 'chorus':
      case 'phaser':
      case 'flanger':
        insertBytes += Math.ceil(0.04 * rate) * 8
        break
      case 'limiter':
        insertBytes += Math.ceil((bound(p.lookahead ?? 0, 0, 20) * rate) / 1000) * 40
        break
      case 'convolution': {
        const source = e.assetId ? sources[e.assetId] : undefined
        const span = source?.channels[0] ? source.channels[0].length / source.rate : 0.035
        const length = Math.ceil((Math.min(span, bound(p.maxSeconds ?? 1, 0.01, 2)) * rate) / 128)
        convolution++
        // Two input history spectra, plus one or two impulse spectra.
        insertBytes += length * 129 * 16 * (source?.channels.length === 1 ? 3 : 4) + 14336
        convolutionMacs += (length * 129 * 2 * rate) / 128
        break
      }
      case 'amp':
      case 'distortion':
      case 'saturation': {
        const ratio = oversampleFactor(e)
        if (ratio > 1) {
          oversampled++
          maxOversample = Math.max(maxOversample, ratio)
          const latency = oversamplingLatency(rate)
          oversampleMacs += 2 * (1.5 * latency * (ratio - 1) + 2) * rate
          insertBytes += (latency + 2 + latency * ratio) * 2 * 8
        }
        break
      }
    }
  }
  for (const track of [...song.tracks, song.master]) {
    activeRoutes += track.sends.length
    if (track.patch?.pressure && track.kind === 'instrument')
      pressureBytes += 128 * Float64Array.BYTES_PER_ELEMENT
    for (const c of track.clips) {
      if (c.kind === 'audio') {
        used.add(c.assetId)
        const source = sources[c.assetId]
        if (
          source &&
          (source.rate * c.speed !== rate ||
            c.warp?.length ||
            !Number.isInteger(c.offset) ||
            song.rate !== rate)
        ) {
          const step = bankStep(c, source.rate, rate),
            key = kernelKey(step)
          if (!coefficientBanks.has(key)) {
            sourceTables += kernelBytes(step)
            coefficientBanks.add(key)
          }
          if (c.warp?.length || (step === 1 && source.rate * c.speed > rate)) radial = true
        }
      } else if (c.noteChain && !c.muted) {
        // Include the maximum generated population without allocating
        // transformed notes or booking JS object sizes as native buffers.
        grooves ??= grooveLibrary(song.grooves)
        const projected = validateChain(c.noteChain, grooves, c)
        notes += Math.max(c.notes.length, projected.notes)
      } else notes += c.notes.length
      clips++
    }
    if (track.instrument) instrument(track.instrument)
    for (const fx of track.effects) processor(track, fx)
  }
  for (const [id, pcm] of Object.entries(sources)) {
    const bytes = pcm.channels.reduce((sum, c) => sum + c.byteLength, 0)
    libraryBytes += bytes
    if (!used.has(id)) continue
    if (pcm.stream) {
      streams++
      previewBytes += bytes
    } else residentBytes += bytes
  }
  const cacheBudget = streams ? DEFAULT_CACHE_BYTES : 0
  const channelBytes = (song.tracks.length + 1) * BLOCK * 16
  // A stereo Float64 send and sum per configured bus. Device buffers
  // and the graph-specific alignment lines are additional costs.
  let cueRoutes = 0,
    cueScratchBytes = 0
  for (const mix of [song.cue, song.cueB])
    if (mix) {
      const n = Object.keys(mix.tracks).length
      cueRoutes += n
      cueScratchBytes += (n + 1) * BLOCK * 16
    }
  if (song.cueB) cueScratchBytes += (BLOCK + Math.max(1, Math.round(rate * 0.006))) * 8
  const voiceBytes =
    modeScratch + modeBanks.size * MODAL_BANK_BYTES + phaseBanks.size * PHASE_BANK_BYTES + pressureBytes
  const tableBytes =
    sourceTables + (radial ? radialBytes() : 0) + BANDLIMIT_BYTES + OSCILLATOR_BYTES + SAMPLE_TABLE_BYTES
  const workletBytes = channelBytes + residentBytes + insertBytes + voiceBytes + tableBytes + cueScratchBytes
  if (workletBytes > 256 * 1024 ** 2)
    warnings.push(
      'Large resident audio graph. Close unused projects or consolidate shorter regions before adding more sources.',
    )
  if (oversampleMacs > 100000000)
    warnings.push(
      'Many oversampled inserts. Freeze processed tracks before recording or enable the tracking override.',
    )
  if (convolutionMacs > 75000000)
    warnings.push('Long impulse responses. Consider a shared return or freeze the contributing track.')
  if (song.tracks.length >= 96)
    warnings.push('Large mix. Watch output underruns and freeze dense tracks if playback loses time.')
  return {
    rate,
    tracks: song.tracks.length,
    clips,
    notes,
    processors,
    voices,
    activeRoutes,
    cueRoutes,
    cueScratchBytes,
    streams,
    residentBytes,
    previewBytes,
    libraryBytes,
    insertBytes,
    voiceBytes,
    tableBytes,
    channelBytes,
    workletBytes,
    cacheBudget,
    oversampled,
    maxOversample,
    convolution,
    oversampleMacs,
    convolutionMacs,
    warnings,
  }
}
