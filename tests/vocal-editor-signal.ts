import { audioClip, newProject, newTrack, songTemplate } from '../src/domain'
import { decodeFile } from '../src/media/decode'
import { recordingWave } from '../src/media/pcm'
import { RATE } from '../src/model'

/** Independent steady calibration bursts with a common test frequency.
 * No recorded voice, performance, song, or device is used. */
export async function bursts(rate = 48000, seconds = 3, hz = 444, count = 3, vibrato = 0) {
  let phase = 0
  const samples = Float32Array.from({ length: Math.round(rate * seconds) }, (_, i) => {
    const t = i / rate
    phase += (2 * Math.PI * hz * 2 ** ((vibrato * Math.sin(2 * Math.PI * 5 * t)) / 1200)) / rate
    const unit = seconds / count,
      time = t % unit
    const fade = Math.max(0, Math.min(1, (time - 0.18 * unit) * 400, (0.8 * unit - time) * 400))
    return fade * (0.28 * Math.sin(phase) + 0.052 * Math.sin(2 * phase + 0.4))
  })
  const wav = recordingWave({ rate, channels: [samples, samples.map((v) => -v)] })
  const file = await decodeFile(wav, 'Calibration.wav')
  const clip = audioClip(file.asset, 0)
  const song = songTemplate('Vocal editor test')
  const track = newTrack('audio', 'Calibration')
  track.clips = [clip]
  song.tracks = [track]
  const project = newProject(song)
  project.assets[file.asset.id] = file.asset
  return { file, clip, pcm: file.pcm, project, song, wav }
}

export function frequency(samples: Float32Array, rate = RATE, from = 0.3, to = 0.6) {
  const t: number[] = []
  for (let i = Math.max(1, Math.round(from * rate)); i < Math.min(samples.length, to * rate); i++) {
    const a = samples[i - 1],
      b = samples[i]
    if (a < 0 && b >= 0) t.push(i - b / (b - a))
  }
  if (t.length < 2) throw Error('Insufficient crossings for an independent pitch check.')
  return ((t.length - 1) * rate) / (t[t.length - 1] - t[0])
}
