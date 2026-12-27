import { test } from 'node:test'
import { strict as a } from 'node:assert'
import { newTrack, songTemplate, update, newProject } from '../src/domain'
import { validateProject } from '../src/storage/validate'
import { arrangeRows } from '../src/folders'
import { adjacentTrack, placeTrack, targetAt } from '../src/track-order'

function tracks() {
  const s = songTemplate()
  const lead = newTrack('audio', 'Lead'),
    left = newTrack('audio', 'Close'),
    right = newTrack('audio', 'Room'),
    other = newTrack('audio', 'Keys'),
    bus = newTrack('bus', 'Drum bus')
  left.output = right.output = bus.id
  left.folder = 'Kit/Close'
  right.folder = 'Kit'
  left.group = right.group = 'Overheads'
  s.tracks = [lead, left, right, other, bus]
  s.collapsedFolders = ['Kit', 'Kit/Close']
  return { s, lead, left, right, other, bus }
}
test('a drag into a folded folder expands the right level, retaining nested visibility, routes and groups', () => {
  const { s, lead, left, right, other, bus } = tracks()
  const view = arrangeRows(s, 96)
  a.deepEqual(
    view.groups.map((r) => r.path),
    ['Kit'],
  )
  a.equal(targetAt(view, 95)?.description, 'After Lead · Top level')
  const folder = targetAt(view, 96)!
  a.deepEqual(folder.destination, { kind: 'inside', path: 'Kit' })
  a.equal(targetAt(view, 130)?.description, 'Before Keys · Top level')
  a.deepEqual(targetAt(view, view.height)?.destination, { kind: 'end' })
  const changed = update(s, (d) => placeTrack(d, lead.id, folder.destination))
  a.deepEqual(
    changed.tracks.map((t) => t.id),
    [left.id, right.id, lead.id, other.id, bus.id],
  )
  a.deepEqual(changed.collapsedFolders, ['Kit/Close'])
  a.equal(changed.tracks[0], left)
  a.equal(changed.tracks[1].output, bus.id)
  a.equal(changed.tracks[2].folder, 'Kit')
  a.equal(lead.folder, undefined)
  const lifted = update(changed, (d) => placeTrack(d, lead.id, { kind: 'up' }))
  a.equal(lifted.tracks[2].folder, undefined)
  validateProject(newProject(lifted))
})
test('track order resolves adjacent visible siblings and protects locks and stale destinations', () => {
  const { s, lead, other, bus } = tracks()
  a.deepEqual(adjacentTrack(s, lead, 1), { kind: 'after', track: other.id })
  other.hidden = true
  a.deepEqual(adjacentTrack(s, lead, 1), { kind: 'after', track: bus.id })
  a.equal(adjacentTrack(s, lead, -1), undefined)
  a.equal(
    update(s, (d) => placeTrack(d, lead.id, { kind: 'before', track: lead.id })),
    s,
  )
  a.throws(
    () => update(s, (d) => placeTrack(d, lead.id, { kind: 'before', track: 'missing' })),
    /no longer available/,
  )
  const locked = update(s, (d) => {
    d.tracks[0].locked = true
  })
  a.throws(() => update(locked, (d) => placeTrack(d, lead.id, { kind: 'end' })), /Unlock/)
})
