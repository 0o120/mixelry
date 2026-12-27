import type { AudioClip, Effect, Track, Sources, Song } from '../src/model'

export function testTrack(id: string, kind: Track['kind'] = 'audio'): Track {
  return {
    id,
    kind,
    name: id,
    output: 'master',
    gainDb: 0,
    pan: 0,
    color: '#79d6ce',
    clips: [],
    effects: [],
    sends: [],
    automation: [],
    muted: false,
    solo: false,
  }
}

export function testSong(): Song {
  return {
    name: 'Signal fixture',
    rate: 48000,
    notes: '',
    master: testTrack('master', 'master'),
    tempo: [{ tick: 0, bpm: 120 }],
    meters: [{ tick: 0, beats: 4, unit: 4 }],
    markers: [],
    loop: { start: 0, end: 48000 },
    loopEnabled: false,
    tracks: [],
  }
}

export function testClip(id: string, length: number, start = 0, offset = 0): AudioClip {
  return {
    id,
    name: id,
    kind: 'audio',
    start,
    length,
    offset,
    speed: 1,
    assetId: id,
    gainDb: 0,
    fadeIn: 0,
    fadeOut: 0,
  }
}

export function testEffect(type: string, params: Record<string, number> = {}, wet = 1): Effect {
  return { type, params, id: 'test-' + type, wet, enabled: true }
}

export function signal(length: number, seed = 849308): Float32Array {
  const values = new Float32Array(length)
  for (let i = 0; i < length; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    values[i] = (seed / 2147483648 - 1) * 0.15
  }
  return values
}

export function testSession(length = 8192, rate = 48000) {
  const left = signal(length),
    right = signal(length, 129127)
  const song = testSong(),
    track = testTrack('audio')
  const sources: Sources = { fixture: { rate, channels: [left, right] } }
  const clip = testClip('fixture', Math.round((length * song.rate) / rate))
  track.clips.push(clip)
  song.tracks.push(track)
  return { song, sources, track, clip, left, right }
}

export function mixSession(count: number, sourceFrames = 48000, fx = true) {
  const song = testSong()
  const sources: Sources = {}
  song.loopEnabled = true
  song.loop.end = sourceFrames
  song.master.gainDb = -12
  for (let i = 0; i < count; i++) {
    const id = 'source' + i
    sources[id] = {
      rate: 48000,
      channels: [signal(sourceFrames, 117 + i * 2), signal(sourceFrames, 118 + i * 2)],
    }
    const t = testTrack(id)
    t.clips.push(testClip(id, sourceFrames))
    t.pan = ((i % 5) - 2) * 0.36
    t.gainDb = -9
    if (fx) {
      t.automation.push({
        param: 'gainDb',
        points: [
          { frame: 0, value: -14, curve: 0.2 },
          { frame: sourceFrames * 0.5, value: -8, curve: -0.6 },
          { frame: sourceFrames, value: -14, curve: 0 },
        ],
      })
      for (const freq of [85, 500, 2800, 12000]) {
        const effect = testEffect('eq', { freq, q: 1, gain: freq > 1000 ? 2 : -3 })
        effect.id += freq
        t.effects.push(effect)
      }
      if (i % 4 === 0) t.effects.push(testEffect('compressor', { threshold: -28, ratio: 3 }))
      t.sends = [
        { to: 's1', db: -17, pre: false },
        { to: 's2', db: -20, pre: false },
      ]
    }
    song.tracks.push(t)
  }
  if (fx) {
    for (const id of ['s1', 's2']) {
      const t = testTrack(id, 'return')
      t.effects = [testEffect('delay', { time: id === 's1' ? 0.25 : 0.11, feedback: 0.36 })]
      song.tracks.push(t)
    }
  }
  return { song, sources }
}
