import { newTrack, songTemplate } from '../domain'
import { mixdownWithReport, decodeTemporary } from '../media'
import { RATE, type Job, type PCM, type Sources } from '../model'
import { part } from '../session'
import type { DeviceInfo } from './device'
import { request } from './jobs'
import { sequence, type Choice, type Stage } from './project'
import { validateWebClap, type WebClapPrint } from './state'
import type { Song, AudioClip } from '../model'

export async function clipAudio(song: Song, sources: Sources, c: AudioClip, job: Job) {
  const start = c.start
  const plan = songTemplate('Plug-in source'),
    t = newTrack('audio', 'Audio input')
  plan.tracks = [t]
  plan.tempo = song.tempo
  plan.meters = song.meters
  t.clips = [{ ...c, muted: false }]
  const { blob } = await mixdownWithReport(
    plan,
    sources,
    { format: 'wav', bits: 32, rate: RATE, tail: false, range: { start, end: start + c.length } },
    part(job, 0, 2),
  )
  const { pcm } = await decodeTemporary(blob, 'Plug-in source.wav', part(job, 1, 2))
  job.signal?.throwIfAborted()
  if (pcm.stream || pcm.rate !== RATE || pcm.channels[0]?.length !== c.length)
    throw Error('The input is unavailable. Try a shorter audio clip.')
  return pcm
}

/** Use mixelry's ordinary clip engine for fades, envelopes, trims, mapped
 * channels, warp and sample-rate conversion. Track FX stay out of the print.
 * Only this detached PCM (or timed MIDI) is offered to the plug-in. */
export async function prepare(
  file: Blob,
  song: Song,
  sources: Sources,
  item: Choice,
  info: DeviceInfo,
  recipe: WebClapPrint,
  job: Job,
  state?: Uint8Array,
): Promise<Stage> {
  validateWebClap(recipe)
  const c = item.clip,
    start = c.start
  const events = sequence(song, c, info, recipe.params, recipe.ramp)
  let original: PCM | undefined
  if (c.kind === 'audio') {
    original = await clipAudio(song, sources, c, {
      signal: job.signal,
      progress: (v) => job.progress?.((v * 2) / 3),
    })
  }
  const rendered = await request(
    file,
    {
      op: 'render',
      id: recipe.plugin,
      params: recipe.params,
      state,
      input: {
        frames: c.length,
        start,
        tempo: song.tempo,
        events,
        audio: original?.channels ?? [],
        tail: Math.round(recipe.tail * RATE),
      },
    },
    original ? part(job, 2, 3) : job,
  )
  job.signal?.throwIfAborted()
  return { item, recipe, rendered, original }
}
