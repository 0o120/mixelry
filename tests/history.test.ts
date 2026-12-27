import { test } from 'node:test'
import { strict as a } from 'node:assert'
import {
  commit,
  fx,
  head,
  midiClip,
  newProject,
  newTrack,
  removeTrack,
  songTemplate,
  update,
} from '../src/domain'
import { lineage, missingTracks, restorePart, revisionTips } from '../src/history'
import { switchPlaylist } from '../src/alternates'
import { validateProject } from '../src/storage/validate'
import { reconcileLinks } from '../src/arrange'

function graph() {
  const s = songTemplate(),
    voice = newTrack('instrument', 'Voice'),
    key = newTrack('instrument', 'Input'),
    bus = newTrack('bus', 'Group'),
    ret = newTrack('return', 'FX')
  const clip = midiClip(s, 24000, 'Source', 1)
  clip.notes = [{ id: 't', pitch: 60, tick: 0, duration: 200, velocity: 96 }]
  voice.clips.push(clip)
  key.output = bus.id
  bus.sends = [{ to: ret.id, db: -9, pre: false }]
  const e = fx('eq')
  e.sidechain = key.id
  voice.effects = [e]
  voice.automation = [
    { param: 'gainDb', points: [{ frame: 12345, value: -3, curve: 0.5 }] },
    { param: 'pan', points: [{ frame: 1212, value: -0.4, curve: 0 }] },
    { param: 'fx:' + e.id + ':wet', points: [{ frame: 12000, value: 0.45, curve: 0.1 }] },
  ]
  s.tracks.push(voice, key, bus, ret)
  validateProject(newProject(s))
  return { s, voice, key, bus, ret, e, clip }
}
test('restore a single lane, resolving a missing key and nested bus without overwriting the current return', () => {
  const { s, key, voice, bus, ret } = graph()
  const changed = update(s, (d) => {
    removeTrack(d, key.id)
    removeTrack(d, bus.id)
    d.tracks[1].gainDb = -12
    d.tracks[0].effects = []
    d.tracks[0].automation = d.tracks[0].automation.slice(0, 2)
    d.tracks[0].automation[0].points = []
    d.tracks[0].automation[1].points[0].value = 0.8
  })
  const one = update(changed, (d) => restorePart(d, s, 'lane', voice.id, undefined, { lane: 'gainDb' }))
  a.equal(one.tracks[0].automation.find((l) => l.param === 'gainDb')?.points[0].value, -3)
  a.equal(one.tracks[0].automation.find((l) => l.param === 'pan')?.points[0].value, 0.8)
  a.equal(one.tracks.length, 2)
  a.throws(() => update(one, (d) => restorePart(d, s, 'automation', voice.id)), /effect is missing/)
  a.deepEqual(
    missingTracks(one, s, voice, 'effects').map((t) => t.name),
    ['Input', 'Group'],
  )
  const restored = update(one, (d) => restorePart(d, s, 'effects', voice.id))
  a.equal(restored.tracks[0].effects[0].sidechain, key.id)
  a.equal(restored.tracks[0].automation.find((l) => l.param.endsWith('wet'))?.points[0].value, 0.45)
  a.equal(restored.tracks.filter((t) => t.id === ret.id).length, 1)
  a.equal(restored.tracks.find((t) => t.id === ret.id)?.gainDb, -12)
  a.equal(restored.tracks[0].automation.find((l) => l.param === 'pan')?.points[0].value, 0.8)
  validateProject(newProject(restored))
})
test('restore across alternate playlists requires explicit conflict choice and a distinct clip at current tempo', () => {
  const { s, voice, clip } = graph()
  const changed = update(s, (d) => {
    switchPlaylist(d.tracks[0], 0, 'new')
    d.tempo[0].bpm = 80
  })
  a.throws(() => update(changed, (d) => restorePart(d, s, 'clip', voice.id, clip.id)), /playlist/)
  const both = update(changed, (d) => restorePart(d, s, 'clip', voice.id, clip.id, { copyConflicts: true }))
  const active = both.tracks[0].clips[0]
  a.notEqual(active.id, clip.id)
  a.equal(active.start, 36000)
  a.equal(active.length, 144000)
  a.equal(both.tracks[0].playlists![0].clips[0].id, clip.id)
  a.equal(changed.tracks[0].clips.length, 0)
  validateProject(newProject(both))
})
test('restoring one linked clip leaves other copies unchanged and rejects a conflicting route atomically', () => {
  const { s, voice, clip, key } = graph()
  const changed = update(s, (d) => {
    const c = d.tracks[0].clips[0]
    c.group = 'link'
    c.gainDb = -9
    d.tracks[0].clips.push({ ...c, id: 'copy', start: 120000, startTick: 4800 })
  })
  const restored = reconcileLinks(
    changed,
    update(changed, (d) => restorePart(d, s, 'clip', voice.id, clip.id)),
  )
  a.equal(restored.tracks[0].clips[0].gainDb, 0)
  a.equal(restored.tracks[0].clips[1].gainDb, -9)
  a.equal(restored.tracks[0].clips[0].group, undefined)
  const conflict = update(s, (d) => {
    d.tracks[0].effects = []
    d.tracks[0].output = key.id
  })
  a.throws(() => update(conflict, (d) => restorePart(d, s, 'effects', voice.id)), /routing conflicts/)
  a.equal(conflict.tracks[0].effects.length, 0)
  validateProject(newProject(restored))
})
test('ancestry and tips preserve alternate mixes even when the last edit is unnamed', () => {
  const { s } = graph()
  let project = newProject(s)
  project = commit(project, s, 'Save version', { snapshot: 'Source' })
  const parent = head(project)
  project = commit(project, s, 'Instrument level')
  const alternate = head(project)
  project = commit({ ...project, head: parent.id }, s, 'Fork', { snapshot: 'Other', branch: 'Second' })
  const current = head(project)
  a.deepEqual(lineage(project.revisions, current, alternate), {
    ancestor: parent,
    fromCurrent: 1,
    fromSaved: 1,
  })
  a.deepEqual(lineage(project.revisions, current, parent), { ancestor: parent, fromCurrent: 1, fromSaved: 0 })
  a.deepEqual([...revisionTips(project.revisions)], [alternate.id, current.id])
  validateProject(project)
})
