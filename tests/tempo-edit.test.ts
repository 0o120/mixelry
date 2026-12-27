import { test } from 'node:test'
import { strict as a } from 'node:assert'
import { TempoMap } from '../src/engine/time'
import { tempoNodeBounds, tickForHandle, moveTempo, visibleTempo } from '../src/tempo-edit'
import { audioClip, midiClip, newTrack, songTemplate } from '../src/domain'

test('a horizontal tempo drag lands on its requested frame after inverting the incoming ramp', () => {
  for (const endBpm of [undefined, 86, 119.99999, 120, 128.5]) {
    const s = songTemplate()
    s.tempo = [
      { tick: 0, bpm: 120, ramp: true, endBpm },
      { tick: 5500, bpm: 80, ramp: false },
      { tick: 10000, bpm: 201 },
    ]
    const original = new TempoMap(s.tempo)
    for (const bpm of [43, 88, 120, 170, 201]) {
      const desired = 116456
      const target = tickForHandle(s.tempo, 1, desired, bpm, original)
      const map = new TempoMap([{ ...s.tempo[0] }, { tick: target, bpm }, s.tempo[2]])
      a.ok(Math.abs(map.exactFrame(target) - desired) < 1e-6)
      a.equal(visibleTempo(s.tempo, original, original.tickToFrame(5500) + 1), 1)
    }
  }
})
test('tempo handles cannot cross, tick zero stays anchored, source time and musical time stay distinct', () => {
  const s = songTemplate(),
    audio = newTrack('audio', 'Source'),
    part = newTrack('instrument', 'Part')
  const file = {
    id: 'a'.repeat(64),
    channels: 1,
    size: 441088,
    rate: 44100,
    frames: 220500,
    name: 'Silence.wav',
    codec: 'wav',
  }
  audio.clips.push(audioClip(file, 24000))
  part.clips.push(midiClip(s, 24000, 'Empty'))
  s.tracks = [audio, part]
  s.tempo.push({ tick: 3000, bpm: 124 }, { tick: 4200, bpm: 110 })
  moveTempo(s, 0, 1750, 60)
  a.equal(s.tempo[0].tick, 0)
  a.equal(part.clips[0].start, 48000)
  a.equal(audio.clips[0].start, 24000)
  a.equal(tempoNodeBounds(s.tempo, 1).max, 4199)
  moveTempo(s, 1, 17007, 120)
  a.equal(s.tempo[1].tick, 4199)
  moveTempo(s, 1, -48, 96)
  a.equal(s.tempo[1].tick, 1)
})
