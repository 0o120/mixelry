import { test } from 'node:test'
import { strict as a } from 'node:assert'
import { fx, newTrack, routeSafe, songTemplate, update } from '../src/domain'
import { connections, upstream, addSend, removeSend, submix } from '../src/connections'

test('directional signal graph models layered outputs, key paths and sends separately from MIDI links', () => {
  const s = songTemplate()
  const drums = newTrack('instrument', 'Drums'),
    wet = newTrack('return', 'Crush'),
    reeds = newTrack('instrument', 'Pipes'),
    group = newTrack('bus', 'Band')
  s.tracks.push(drums, wet, reeds, group)
  drums.instrument!.outputs = { 36: group.id }
  drums.instrument!.layers = [{ type: 'synth', params: {}, outputs: { 37: group.id } }]
  drums.midiInput = { trackId: reeds.id, transpose: 0, velocity: 1 }
  wet.effects = [{ ...fx('compressor'), sidechain: group.id }]
  addSend(s, drums.id, wet.id, -10, true)
  a.ok(routeSafe(s))
  const wires = connections(s)
  a.equal(wires.find((w) => w.kind === 'pad')?.text, 'Pad 36, 37')
  a.ok(wires.some((w) => w.kind === 'notes' && !w.dependency && w.from === reeds.id))
  a.ok(wires.some((w) => w.text === 'Pre · -10 dB'))
  const blocked = upstream(wires, wet.id)
  a.ok(blocked.has(group.id))
  a.ok(!blocked.has(reeds.id))
  a.throws(() => addSend(s, wet.id, group.id), /feedback/)
  a.equal(wet.sends.length, 0)
})
test('submix preserves parent, refuses inconsistent paths and removes obsolete automation links when deleting a send', () => {
  const s = songTemplate(),
    a1 = newTrack('audio', 'One'),
    a2 = newTrack('audio', 'Two'),
    parent = newTrack('bus', 'Sub')
  a1.output = a2.output = parent.id
  s.tracks = [a1, a2, parent]
  const key = 'send:' + parent.id + ':db'
  a1.sends = [{ to: parent.id, db: -20, pre: false }]
  a1.automation = [{ param: key, points: [] }]
  a1.macros = [{ id: 'amount', name: 'Send', value: 0, targets: [{ param: key, amount: 20 }] }]
  const next = update(s, (song) => {
    removeSend(song.tracks[0], parent.id)
    submix(song, [a1.id, a2.id], 'Pair')
  })
  a.equal(next.tracks[0].output, next.tracks[3].id)
  a.equal(next.tracks[3].output, parent.id)
  a.ok(!next.tracks[0].macros![0].targets.length)
  a.deepEqual(next.tracks[0].automation, [])
  a.throws(
    () =>
      update(next, (d) => {
        submix(d, [a1.id, parent.id], 'Cross')
      }),
    /outputs differ/,
  )
})
