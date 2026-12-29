import type { Clip, Note, Song } from '../model'

export const qualities = {
  major: [0, 4, 7],
  minor: [0, 3, 7],
  dim: [0, 3, 6],
  aug: [0, 4, 8],
  sus2: [0, 2, 7],
  sus4: [0, 5, 7],
  '7': [0, 4, 7, 10],
  maj7: [0, 4, 7, 11],
  min7: [0, 3, 7, 10],
  power: [0, 7],
  none: [],
} as const
export type Quality = keyof typeof qualities
export type ChordChange = { id: string; tick: number; root: number; quality: Quality; inversion: number }
export type Follow = {
  mode: 'bass' | 'voicing' | 'fixed'
  bass?: 'root' | 'inversion'
  bypass?: boolean
  spread?: number
}
export const MAX_CHORDS = 65_536

function bounded(n: number, lo: number, hi: number) {
  return Number.isInteger(n) && n >= lo && n <= hi
}
function valid(ok: unknown, field: string): asserts ok {
  if (!ok) throw Error('Invalid harmony data (' + field + ').')
}
export function checkChord(c: ChordChange) {
  valid(
    c &&
      typeof c === 'object' &&
      typeof c.id === 'string' &&
      c.id.trim() &&
      c.id.length <= 256 &&
      !/[\\/]/.test(c.id) &&
      !['__proto__', 'prototype', 'constructor'].includes(c.id) &&
      Array.from(c.id).every((char) => char.charCodeAt(0) >= 32),
    'chord identity',
  )
  valid(
    Number.isFinite(c.tick) &&
      c.tick >= 0 &&
      c.tick <= 1e12 &&
      bounded(c.root, 0, 11) &&
      typeof c.quality === 'string' &&
      Object.hasOwn(qualities, c.quality),
    'chord position or shape',
  )
  valid(bounded(c.inversion, 0, Math.max(0, qualities[c.quality].length - 1)), 'inversion')
}

export function validateHarmony(song: Song) {
  const lane = song.chords
  if (lane !== undefined) {
    valid(Array.isArray(lane) && lane.length <= MAX_CHORDS, 'chord count')
    const ids = new Set<string>()
    let last = -1
    for (const event of lane) {
      checkChord(event)
      valid(event.tick > last && !ids.has(event.id), 'chord order or duplicate')
      ids.add(event.id)
      last = event.tick
    }
  }
  function note(n: Note) {
    const value = n.harmonyPitch
    valid(value === undefined || value === 'fixed' || bounded(value, 0, 127), 'note pitch override')
  }
  function scan(clips: Clip[]) {
    for (const clip of clips) {
      if (clip.kind !== 'midi') continue
      const config = clip.harmony
      if (config !== undefined) {
        valid(
          config && typeof config === 'object' && ['fixed', 'bass', 'voicing'].includes(config.mode),
          'follow mode',
        )
        valid(
          config.bass === undefined || config.bass === 'root' || config.bass === 'inversion',
          'bass target',
        )
        valid(
          (config.bypass === undefined || typeof config.bypass === 'boolean') &&
            (config.spread === undefined || bounded(config.spread, 0, 120)),
          'grouping',
        )
      }
      for (const n of clip.notes) note(n)
      for (const hidden of clip.midiWindow?.active?.notes ?? []) note(hidden.note)
      for (const p of clip.variations ?? []) {
        for (const n of p.notes) note(n)
        for (const hidden of p.midiHidden?.notes ?? []) note(hidden.note)
      }
    }
  }
  for (const t of song.tracks) {
    scan(t.clips)
    if (t.frozen) scan(t.frozen.clips)
    for (const p of t.playlists ?? []) scan(p.clips)
  }
  for (const set of song.liveSets ?? [])
    for (const scene of set.scenes) for (const cell of scene.cells) scan(cell.clips)
}
