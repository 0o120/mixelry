import { isDrumKit } from '../library/drum-map'
import type { MidiClip, Note, Song, Track } from '../model'
import { qualities, type ChordChange } from './state'

export const roots = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B']
const suffix = {
  major: '',
  minor: 'm',
  dim: 'dim',
  aug: 'aug',
  sus2: 'sus2',
  sus4: 'sus4',
  '7': '7',
  maj7: 'maj7',
  min7: 'm7',
  power: '5',
  none: '',
}
const natural = [0, 2, 4, 5, 7, 9, 11]

export function chordLabel(c: ChordChange) {
  if (c.quality === 'none') return 'N.C.'
  const root = roots[c.root]
  const name = root + suffix[c.quality]
  if (!c.inversion) return name
  const shift =
    c.inversion === 1
      ? c.quality === 'sus2'
        ? 1
        : c.quality === 'sus4'
          ? 3
          : c.quality === 'power'
            ? 4
            : 2
      : c.inversion * 2
  const letter = ('CDEFGAB'.indexOf(root[0]) + shift) % 7
  const pitch = (c.root + qualities[c.quality][c.inversion]) % 12
  const delta = ((pitch - natural[letter] + 18) % 12) - 6
  const bass =
    Math.abs(delta) > 2 ? roots[pitch] : 'CDEFGAB'[letter] + (delta < 0 ? '♭' : '♯').repeat(Math.abs(delta))
  return name + '/' + bass
}
export function chordIndex(lane: readonly ChordChange[], tick: number) {
  let lo = 0,
    hi = lane.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (lane[mid].tick <= tick) lo = mid + 1
    else hi = mid
  }
  return lo - 1
}
export const percussion = (track: Track) => track.instrument?.type === 'drums' || isDrumKit(track.instrument)

function nearest(pitch: number, target: number) {
  // A tritone is equally close in two octaves. Prefer the lower register.
  const n = target + Math.ceil((pitch - target) / 12 - 0.5) * 12
  return n > 127 ? n - 12 : n < 0 ? n + 12 : n
}
function mapped(note: Note, proposal: number): Note {
  const target = note.harmonyPitch === 'fixed' ? note.pitch : (note.harmonyPitch ?? proposal)
  return note.pitch === target ? note : { ...note, pitch: target }
}

/** Voice a simultaneous stack from its requested inversion. Equal pitches
 * share a degree. Position the complete voicing in the nearest valid octave
 * by minimizing the sum of squared pitch movements. */
function voice(notes: Note[], out: Note[], indices: number[], chord: ChordChange) {
  const steps = qualities[chord.quality]
  const degree = (index: number) =>
    chord.root + steps[index % steps.length] + 12 * Math.floor(index / steps.length)
  if (indices.length === 1) {
    const i = indices[0],
      note = notes[i]
    let target = nearest(note.pitch, degree(chord.inversion))
    for (const tone of steps) {
      const next = nearest(note.pitch, chord.root + tone)
      if (Math.abs(next - note.pitch) < Math.abs(target - note.pitch)) target = next
    }
    out[i] = mapped(note, target)
    return
  }
  indices.sort((a, b) => notes[a].pitch - notes[b].pitch)
  let rank = chord.inversion - 1,
    last = -1,
    total = 0
  const base: number[] = []
  for (const i of indices) {
    const n = notes[i]
    if (n.pitch !== last) rank++
    last = n.pitch
    const pitch = degree(rank)
    total += n.pitch - pitch
    base.push(pitch)
  }
  const low = Math.ceil(-base[0] / 12)
  const high = Math.floor((127 - base[base.length - 1]) / 12)
  const octave = Math.max(low, Math.min(high, Math.round(total / indices.length / 12)))
  for (let j = 0; j < indices.length; j++) {
    const i = indices[j]
    // Exceptional clusters wider than the entire MIDI register use the
    // nearest in-range octave of each assigned degree.
    const pitch = low > high ? nearest(notes[i].pitch, base[j]) : base[j] + octave * 12
    out[i] = mapped(notes[i], pitch)
  }
}

/** An attack looks up its own chord. A held note remains one event even
 * across key, meter and chord boundaries, including tied score fragments. */
export function followPart(clip: MidiClip, lane: readonly ChordChange[], drums = false): MidiClip {
  const { harmony, ...part } = clip
  if (!harmony) return clip
  if (drums || clip.muted || harmony.bypass || harmony.mode === 'fixed' || !lane.length) return part
  const notes = clip.notes
  const out = notes.slice()
  if (harmony.mode === 'bass') {
    for (let i = 0; i < notes.length; i++) {
      const n = notes[i]
      const chord = lane[chordIndex(lane, clip.startTick + n.tick)]
      if (!chord || chord.quality === 'none') continue
      const tone = chord.root + (harmony.bass === 'inversion' ? qualities[chord.quality][chord.inversion] : 0)
      out[i] = mapped(n, nearest(n.pitch, tone))
    }
  } else {
    const sorted = notes.map((_, i) => i).sort((a, b) => notes[a].tick - notes[b].tick)
    let i = 0
    while (i < sorted.length) {
      const start = clip.startTick + notes[sorted[i]].tick
      const index = chordIndex(lane, start)
      const chord = lane[index]
      if (!chord || chord.quality === 'none') {
        i++
        continue
      }
      const next = lane[index + 1]?.tick ?? Infinity
      let end = i + 1
      while (end < sorted.length) {
        const tick = clip.startTick + notes[sorted[end]].tick
        if (tick >= next || tick > start + (harmony.spread ?? 24)) break
        end++
      }
      voice(notes, out, sorted.slice(i, end), chord)
      i = end
    }
  }
  return { ...part, notes: out }
}

export function realizeHarmony(song: Song): Song {
  if (!song.tracks.some((t) => t.clips.some((c) => c.kind === 'midi' && c.harmony))) return song
  const lane = song.chords ?? []
  return {
    ...song,
    tracks: song.tracks.map((t) => {
      if (!t.clips.some((c) => c.kind === 'midi' && c.harmony)) return t
      const drums = percussion(t)
      return {
        ...t,
        clips: t.clips.map((c) => (c.kind === 'midi' && c.harmony ? followPart(c, lane, drums) : c)),
      }
    }),
  }
}
