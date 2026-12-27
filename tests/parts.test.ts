import { test } from 'node:test'
import { strict as a } from 'node:assert'
import { composePart, distributePart, partOf, pianoParts } from '../src/parts'
import { midiClip, newTrack, newProject, songTemplate, update } from '../src/domain'
import { createNotes, repeatNotes } from '../src/notes'
import { validateProject } from '../src/storage/validate'

function setup() {
  const s = songTemplate()
  const first = newTrack('instrument', 'One'),
    next = newTrack('instrument', 'Two')
  const a = midiClip(s, 12000, 'First', 1),
    b = midiClip(s, 55993, 'Other', 2)
  first.clips = [a]
  next.clips = [b]
  s.tracks = [first, next]
  for (const c of [a, b]) {
    c.notes = [{ id: 'shared', pitch: 60, duration: 240, tick: 177.33, velocity: 90 }]
    c.controllers = [{ cc: 7, value: 80, tick: 14.9, channel: 0 }]
  }
  return { s, a, b, ids: [a.id, b.id] }
}
test('a multi-part roll keeps duplicate local note IDs distinct and untouched event times bit-exact', () => {
  const { s, ids, a: first, b } = setup()
  const same = update(s, (d) => {
    const view = composePart(pianoParts(d, ids))
    const [one, two] = view.combined.notes
    a.notEqual(one.id, two.id)
    a.equal(partOf(one), first.id)
    a.equal(partOf(two), b.id)
    a.equal(two.tick, b.startTick - first.startTick + 177.33)
    distributePart(view)
  })
  a.equal(same, s)
  const next = update(s, (d) => {
    const view = composePart(pianoParts(d, ids))
    view.combined.notes[0].pitch = 67
    distributePart(view)
  })
  a.equal((next.tracks[0].clips[0] as typeof b).notes[0].id, 'shared')
  a.equal(next.tracks[1], s.tracks[1])
  a.equal(Object.getOwnPropertySymbols((next.tracks[0].clips[0] as typeof b).notes[0]).length, 0)
  validateProject(newProject(next))
})
test('ratchets stay with their source and new notes and CC go only to the writing part', () => {
  const { s, ids, a: first, b } = setup()
  const changed = update(s, (d) => {
    const view = composePart(pianoParts(d, ids, b.id))
    const { combined, offset } = view
    repeatNotes(combined, combined.notes.slice(), 3)
    createNotes(combined, offset + 1200, 62, 300, 89)
    combined.controllers.push({ tick: offset + 100, cc: 1, value: 60, channel: 0 })
    const created = distributePart(view)
    a.equal(created.size, 5)
  })
  const one = changed.tracks[0].clips[0] as typeof first,
    two = changed.tracks[1].clips[0] as typeof b
  a.equal(one.notes.length, 3)
  a.equal(two.notes.length, 4)
  a.equal(one.controllers, first.controllers)
  a.equal(two.controllers[1].tick, 100)
  a.equal(two.notes[3].tick, 1200)
  a.ok(Math.abs(one.notes[1].tick - 257.33) < 1e-9)
  a.ok(Math.abs(two.notes[2].tick - 337.33) < 1e-9)
  validateProject(newProject(changed))
})
test('locked edits fail atomically and linked repetitions share one editor entry', () => {
  const { s, ids, a: first, b } = setup()
  s.tracks[1].locked = true
  a.throws(
    () =>
      update(s, (d) => {
        const view = composePart(pianoParts(d, ids))
        for (const n of view.combined.notes) n.velocity = 88
        distributePart(view)
      }),
    /Unlock/,
  )
  a.equal(first.notes[0].velocity, 90)
  first.group = b.group = 'same'
  a.equal(pianoParts(s, ids).length, 1)
  a.equal(pianoParts(s, ids, b.id)[0].clip.id, b.id)
})
