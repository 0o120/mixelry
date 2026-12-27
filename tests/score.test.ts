import assert from 'node:assert/strict'
import test from 'node:test'
import { midiClip, songTemplate } from '../src/domain'
import type { Meter, MidiClip, Note } from '../src/model'
import { MeasureScale, measureWidth, printLine, ScoreStrip, rhythm } from '../src/score/geometry'
import { GRIDS, Score } from '../src/score/notation'
import { cancellations, keyName, pitchForStep, signatureSteps, spell, stepY } from '../src/score/signature'

const regular: Meter[] = [{ tick: 0, beats: 4, unit: 4 }]
function clip(notes: number[][], bars = 2): MidiClip {
  return {
    ...midiClip(songTemplate(), 0, 'Notation test', bars),
    notes: notes.map(([pitch, tick, duration], index) => ({
      id: 'note-' + index,
      pitch,
      tick,
      duration,
      velocity: 83,
    })),
  }
}

test('all pitches and key signatures round-trip through diatonic spelling', () => {
  for (let fifths = -7; fifths <= 7; fifths++) {
    for (let pitch = 0; pitch <= 127; pitch++) {
      const letter = spell(pitch, fifths)
      assert.equal(pitchForStep(letter.step, fifths, letter.alter), pitch)
    }
  }
  assert.equal(spell(70, -1).name, 'B♭4')
  assert.equal(spell(66, 1).name, 'F♯4')
  assert.equal(spell(60, 7).name, 'B♯3')
  assert.equal(spell(59, -7).name, 'C♭4')
  assert.equal(keyName({ tick: 0, fifths: -3, minor: true }), 'C minor')
  assert.equal(stepY('treble', 28), 50)
  assert.equal(stepY('bass', 28), -10)
  assert.deepEqual(signatureSteps('treble', 3), [0, 3, -1])
  assert.deepEqual(signatureSteps('bass', -2), [6, 3])
  assert.equal(cancellations(5, 2), 3)
})

test('accidentals reset at bar and key boundaries and are tracked per octave', () => {
  const part = clip([
    [66, 0, 480],
    [65, 480, 480],
    [65, 960, 480],
    [77, 1440, 480],
    [66, 1920, 480],
    [65, 3840, 480],
    [66, 4800, 480],
  ])
  const score = new Score(part, regular, [
    { tick: 0, fifths: 1, minor: false },
    { tick: 4800, fifths: 0, minor: false },
  ])
  const marks = (bar: number) =>
    score.get(bar).voices[0][0].events.flatMap((symbol) => symbol.heads.map((head) => head.accidental))
  assert.deepEqual(marks(1), [undefined, 0, undefined, 0, 1])
  assert.deepEqual(marks(2), [0, 1])
  assert.equal(score.get(2).keyChanges[0].previous, 1)
})

test('chords, independent voices, beams and cross-measure ties keep stable source note identities', () => {
  const part = clip([
    [60, 0, 480],
    [64, 0, 480],
    [67, 480, 480],
    [72, 0, 1920],
    [67, 3360, 1440],
  ])
  const score = new Score(part, regular, [])
  const first = score.get(1),
    second = score.get(2)
  assert.equal(first.voices[0].length, 2)
  const voice = first.voices[0][0]
  assert.equal(voice.events[0].heads.length, 2)
  const engraved = rhythm(voice.events, 'treble', new MeasureScale(first, 420, true), 0, 2)
  assert.ok(engraved.beams.length > 0)
  assert.equal(engraved.items[0].stem?.up, true)
  const outgoing = voice.events.find((symbol) => symbol.to)!
  const incoming = second.voices[0][0].events[0]
  assert.equal(outgoing.end, 3840)
  assert.equal(incoming.start, 3840)
  assert.equal(incoming.from, true)
  assert.equal(incoming.heads[0].id, outgoing.heads[0].id)
  assert.equal(outgoing.length + incoming.length, 1440)
})

test('a partial measure, a compound pulse and an empty bar retain their correct extents', () => {
  const meters = [regular[0], { tick: 5520, beats: 6, unit: 8 }]
  const score = new Score(clip([[60, 4800, 960]], 4), meters, [])
  const first = score.get(1)
  assert.equal(first.voices[0][0].events[0].centered, true)
  assert.equal(first.voices[0][0].events[0].length, 3840)
  assert.equal(score.get(2).end, 5520)
  assert.equal(score.get(3).start, 5520)
  assert.equal(score.get(3).meterChange, true)
  assert.equal(score.get(3).group, 1440)
  assert.equal(score.get(3).end, 8400)
  assert.equal(score.get(3).voices[0][0].events[0].from, true)
})

test('display quantization leaves expressive offsets and velocities unchanged at every grid', () => {
  const part = clip([
    [61, 10.125, 422.875],
    [61, 488.32, 177.005],
    [71, 3853.01, 700.75],
    [66, 7625.75, 47.5],
  ])
  const original = structuredClone(part)
  for (const [step] of GRIDS) {
    const score = new Score(part, regular, [], step)
    for (let number = score.first; number <= score.last; number++) {
      const bar = score.get(number)
      for (const voice of bar.voices.flat()) {
        let at = bar.start
        for (const symbol of voice.events) {
          assert.equal(symbol.start, at)
          assert.ok(symbol.end > at)
          at = symbol.end
        }
        assert.equal(at, bar.end)
      }
    }
  }
  assert.deepEqual(part, original)
  const triplets = new Score(
    clip([
      [65, 0, 320],
      [70, 320, 320],
      [63, 640, 320],
    ]),
    regular,
    [],
    320,
  )
  assert.ok(
    triplets
      .get(1)
      .voices[0][0].events.slice(0, 3)
      .every((item) => item.triplet && item.denominator === 8),
  )
})

test('spacing transform is invertible through mid-measure signatures and reserves accidental clearance', () => {
  const part = clip([
    [60, 0, 240],
    [61, 240, 240],
    [69, 1440, 240],
    [70, 1680, 240],
  ])
  const score = new Score(part, regular, [{ tick: 1200, fifths: -2, minor: false }])
  const bar = score.get(1),
    spacing = new MeasureScale(bar, 368, true)
  assert.equal(spacing.gaps.length, 1)
  assert.ok(spacing.x(240) - spacing.x(0) >= 30)
  for (let tick = 0; tick <= 3840; tick += 5) {
    assert.ok(Math.abs(spacing.tickAt(spacing.x(tick)) - tick) < 1e-6)
  }
})

test('a 10,000-measure, 40,000-note score indexes voices once and lays out requested measures only', () => {
  const part = clip([], 10000)
  const notes: Note[] = []
  for (let i = 0; i < 40000; i++) {
    notes.push({
      id: String(i),
      pitch: i % 2 ? 72 : 48,
      tick: 960 * i + 11.125,
      duration: 471.34,
      velocity: 83,
    })
  }
  part.notes = notes
  const start = performance.now()
  const score = new Score(part, regular, [])
  const indexMs = performance.now() - start
  const width = measureWidth(score)
  const samples: number[] = []
  assert.equal(score.last, 10000)
  for (let i = 0; i < 1000; i++) {
    const number = 1 + ((i * 859) % 10000)
    const begin = performance.now()
    const bar = score.get(number)
    const scale = new MeasureScale(bar, width)
    for (let staff = 0; staff < bar.voices.length; staff++) {
      const voices = bar.voices[staff]
      for (let v = 0; v < voices.length; v++)
        rhythm(voices[v].events, score.staves[staff].clef, scale, v, voices.length)
    }
    samples.push(performance.now() - begin)
    const ids = bar.voices
      .flat()
      .flatMap((v) => v.events.flatMap((event) => event.heads.map((head) => head.id)))
    assert.deepEqual(
      ids.map(Number).sort((a, b) => a - b),
      [0, 1, 2, 3].map((k) => 4 * (number - 1) + k),
    )
  }
  samples.sort((a, b) => a - b)
  console.log(
    'Score indexing ms',
    indexMs.toFixed(2),
    'one-measure geometry ms p50',
    samples[500].toFixed(4),
    'p95',
    samples[950].toFixed(4),
  )
})

function dense() {
  const notes: number[][] = []
  for (let i = 0; i < 16; i++) {
    const pitches = i % 2 ? [60, 62, 64, 65, 67, 69, 71] : [60, 61, 62, 63, 64, 65, 66, 67, 68]
    for (const pitch of pitches) notes.push([pitch, 240 * i, 240])
  }
  notes.push([60, 0, 240], [72, 0, 960], [67, 0, 480], [70, 0, 1440], [63, 1920, 720])
  const original = clip(notes, 4)
  original.notes.at(-5)!.channel = 4
  return original
}

test('dense chromatic onsets share staff-wide accidental columns, separate voices, preserve exact unison IDs and avoid collisions', () => {
  const part = dense()
  const original = structuredClone(part)
  const score = new Score(part, regular, [
    { tick: 1440, fifths: 4, minor: false },
    { tick: 2640, fifths: -5, minor: true },
  ])
  const bar = score.get(1)
  const scale = new MeasureScale(bar, measureWidth(score), true)
  aScale(scale)
  aDistinct(
    bar.voices[0].flatMap((v) =>
      v.events.filter((item) => !item.rest && item.start === 0).flatMap((sym) => sym.heads),
    ),
  )
  const duplicate = part.notes.at(-5)!.id
  assert.deepEqual(score.unisons.get(duplicate), [part.notes[0].id, duplicate])
  assert.equal(score.unisons.get(duplicate), score.unisons.get(part.notes[0].id))
  const glyphs: { x: number; y: number; kind: string }[] = []
  const rests = new Set<string>()
  for (const [i, voice] of bar.voices[0].entries()) {
    const { items } = rhythm(voice.events, 'treble', scale, i, bar.voices[0].length)
    for (const item of items) {
      if (item.placement.hidden) continue
      if (item.symbol.rest) {
        const rest = item.symbol.start + '/' + item.symbol.end
        assert.ok(!rests.has(rest), 'duplicate rest')
        rests.add(rest)
      }
      for (const [j, note] of item.symbol.heads.entries()) {
        const point = item.placement.heads[j]
        const y = stepY('treble', note.step)
        glyphs.push({ x: item.x + point.dx, y, kind: 'head' })
        if (point.accidentalX !== undefined)
          glyphs.push({ x: item.x + point.accidentalX, y, kind: 'accidental' })
        if (point.dotX !== undefined) glyphs.push({ x: item.x + point.dotX, y: point.dotY!, kind: 'dot' })
      }
    }
  }
  let pairs = 0
  for (let i = 0; i < glyphs.length; i++) {
    const a = glyphs[i]
    assert.ok(a.x > 0 && a.x < scale.width)
    for (let j = i + 1; j < glyphs.length; j++) {
      const b = glyphs[j]
      if (a.kind !== b.kind) continue
      const tolerance = a.kind === 'accidental' ? [11.9, 34] : a.kind === 'dot' ? [4.9, 4.9] : [10.5, 9]
      assert.ok(
        Math.abs(a.x - b.x) >= tolerance[0] || Math.abs(a.y - b.y) >= tolerance[1],
        JSON.stringify({ a, b }),
      )
      pairs++
    }
  }
  assert.ok(pairs > 8000)
  assert.deepEqual(part, original)
  console.log('Dense engraving', {
    voices: bar.voices[0].length,
    heads: glyphs.filter((n) => n.kind === 'head').length,
    pairs,
    width: scale.width,
  })
  function aScale(value: MeasureScale) {
    assert.ok(!value.squeezed)
    assert.ok(value.width > measureWidth(score) * 2)
    for (let t = 0; t <= 3840; t += 3) assert.ok(Math.abs(value.tickAt(value.x(t)) - t) < 1e-7)
    for (const gap of value.gaps) assert.ok(gap.x >= 0 && gap.x + gap.width < value.width)
  }
  function aDistinct(heads: { pitch: number; accidental?: number }[]) {
    assert.equal(heads.find((h) => h.pitch === 60)!.accidental, 0)
    assert.equal(heads.find((h) => h.pitch === 61)!.accidental, 1)
  }
})

test('automatic print systems and virtual page positions reserve extra width only for dense measures', () => {
  const score = new Score(dense(), regular, [])
  const base = measureWidth(score)
  const strip = new ScoreStrip(score, 1, 4, base)
  const first = strip.viewport(0, 680)
  assert.equal(first.first, 1)
  const firstWidth = strip.scale(1).width
  assert.ok(firstWidth > base * 2)
  assert.equal(strip.width, firstWidth + 3 * base)
  assert.equal(strip.left(2), firstWidth)
  assert.equal(strip.at(firstWidth - 1), 1)
  assert.equal(strip.at(firstWidth), 2)
  assert.equal(strip.at(strip.width - 1), 4)
  assert.equal(strip.viewport(firstWidth, 600).first, 2)
  const line = printLine(score, 1, 4)
  assert.equal(line.bars.length, 1)
  assert.equal(line.width, 1340)
  assert.equal(line.nextBar, 1)
  assert.ok(line.nextStart! > 0 && line.nextStart! < 3840)
  const tail = printLine(score, 2, 4)
  assert.equal(tail.bars.length, 3)
  for (const cell of tail.bars) assert.ok(cell.left + cell.width <= tail.width + 0.001)
})

test('dense print continuations repeat the active key and preserve cross-system ties and constant staff size', () => {
  const part = dense()
  part.notes.push({ id: 'held', pitch: 81, tick: 0, duration: 3840, velocity: 56 })
  const score = new Score(part, regular, [{ tick: 960, fifths: 5, minor: false }])
  let bar = 1,
    start: number | undefined,
    expected = 0,
    sections = 0,
    total = 0
  while (bar === 1) {
    const line = printLine(score, bar, 1, 1340, start)
    assert.equal(line.width, 1340)
    const piece = line.bars[0]
    assert.equal(piece.start, expected)
    assert.ok(piece.end > expected)
    const measure = score.segment(1, piece.start, piece.end)
    assert.equal(measure.key.fifths, piece.start >= 960 ? 5 : 0)
    const held = measure.voices[0].flatMap((v) =>
      v.events.filter((s) => s.heads.some((h) => h.id === 'held')),
    )
    assert.equal(held[0].from, piece.start !== 0)
    assert.equal(held.at(-1)!.to, piece.end !== 3840)
    total += held.reduce((sum, symbol) => sum + symbol.length, 0)
    expected = piece.end
    sections++
    assert.ok(sections < 9)
    bar = line.nextBar
    start = line.nextStart
  }
  assert.ok(sections >= 2)
  assert.equal(expected, 3840)
  assert.equal(total, 3840)
})

test('identical overlapping trains keep independent unison identity without a stack of identical glyphs', () => {
  const part = clip(Array.from({ length: 20000 }, () => [60, 0, 960]))
  const t = performance.now()
  const score = new Score(part, regular, [])
  const glyphs = score.get(1).voices[0][0].events[0].heads
  assert.equal(glyphs.length, 1)
  assert.equal(glyphs[0].unisons?.length, 20000)
  assert.equal(score.ordered.length, 20000)
  assert.equal(score.unisons.get('note-19999')?.[0], 'note-0')
  console.log('Coincident note indexing ms', performance.now() - t)
})

test('sixteenth triplets form two clear groups per quarter and key changes interrupt a beam', () => {
  for (const pitch of [48, 72]) {
    const part = clip(Array.from({ length: 6 }, (_, i) => [pitch, i * 160, 160]))
    const score = new Score(part, regular, [], 160, 'treble')
    const bar = score.get(1)
    const scale = new MeasureScale(bar, measureWidth(score))
    const layout = rhythm(bar.voices[0][0].events, 'treble', scale, 0, 1)
    assert.deepEqual(
      layout.tuplets.map((t) => [t.start, t.end]),
      [
        [0, 480],
        [480, 960],
      ],
    )
    assert.equal(layout.beams.length, 4)
    for (const bracket of layout.tuplets) {
      for (const v of layout.items.filter(
        (item) => item.symbol.start >= bracket.start && item.symbol.start < bracket.end,
      )) {
        assert.ok(bracket.y <= v.placement.top - 10 || bracket.y >= v.placement.bottom + 10)
      }
    }
  }
  const part = clip(Array.from({ length: 4 }, (_, i) => [64, i * 240, 240]))
  const score = new Score(part, regular, [{ tick: 480, fifths: 2, minor: false }])
  const bar = score.get(1)
  const scale = new MeasureScale(bar, measureWidth(score))
  const group = rhythm(bar.voices[0][0].events, 'treble', scale, 0, 1)
  const signature = scale.gaps[0]
  assert.equal(group.beams.length, 4)
  assert.ok(group.beams.every((beam) => beam.x2 < signature.x || beam.x1 > signature.x + signature.width))
})
