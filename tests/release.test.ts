import test from 'node:test'
import assert from 'node:assert/strict'
import { audioClip, commit, newTrack, newProject, songTemplate } from '../src/domain'
import type { Asset } from '../src/model'
import { accept, delivery, sequence, statusOf } from '../src/release/sequence'
import { validRelease, type Master, type Release } from '../src/release/state'
import { bindMasters, copyWithMasters } from '../src/release/links'
import { defaultPicture } from '../src/media/video/types'
import { validateProject } from '../src/storage/validate'
function album() {
  const assets: Record<string, Asset> = {}
  const items: Master[] = []
  for (let i = 0; i < 5; i++) {
    const id = String(i + 1).repeat(64)
    assets[id] = {
      id,
      name: 'Track ' + (i + 1),
      frames: 48000,
      size: 192000,
      channels: 2,
      codec: 'float',
      rate: 48000,
    }
    items.push({
      id: 'id' + i,
      title: 'Part ' + (i + 1),
      artist: 'Artist ' + i,
      assetId: id,
      spacing: i === 1 ? 4800 : i === 3 ? -2400 : 0,
      gainDb: 0,
      link: {
        project: 'song' + i,
        revision: 'saved',
        title: 'Mix',
        portable: false,
        tempo: [{ tick: 0, bpm: 120 }],
        meters: [{ tick: 0, beats: 4, unit: 4 }],
      },
    })
  }
  return { assets, release: { title: 'Label', artist: 'Artist', items } as Release }
}
test('one linked revision in a five-song album recalculates spacing, transition and indexes without disturbing any other print', () => {
  const { release, assets } = album()
  const before = sequence(release, assets)
  const old = release.items[2]
  const replacement = {
    ...old,
    id: 'new-id',
    title: 'Edited',
    assetId: '6'.repeat(64),
    link: { ...old.link!, revision: 'later' },
  }
  assets[replacement.assetId] = { ...assets[old.assetId], id: replacement.assetId, frames: 81920 }
  const next = accept(release, replacement, old.id)
  const after = sequence(next, assets)
  assert.equal(before.length, 242400)
  assert.equal(after.length, before.length + 33920)
  assert.equal(after.song.tracks[2].clips[0].fadeOut, 2400)
  assert.equal(after.song.tracks[3].clips[0].fadeIn, 2400)
  for (let i = 0; i < 5; i++) {
    assert.equal(after.index[i].start, before.index[i].start + (i > 2 ? 33920 : 0))
    if (i !== 2) assert.equal(release.items[i], next.items[i])
  }
  assert.equal(next.items[2].id, old.id)
  assert.equal(next.items[2].link?.revision, 'later')
  assert.equal(next.items[2].title, old.title)
  assert.equal(release.items[2].assetId, old.assetId)
  assert.throws(
    () => accept(release, { ...replacement, link: { ...old.link!, project: 'unrelated' } }, old.id),
    /different project/,
  )
  const flags = { bits: 24 as const, rate: 44100, dither: true, split: true }
  const split = delivery(next, after, flags),
    all = delivery(next, after, { ...flags, split: false })
  assert.equal(
    split.plan.files.reduce((n, f) => n + f.frames, 0),
    all.plan.files[0].frames,
  )
  assert.ok(all.plan.cue?.includes('PERFORMER "Artist 2"'))
  assert.deepEqual(
    split.plan.files.map((f) => f.options.title),
    next.items.map((i) => i.title),
  )
})
test('unavailable media and triple overlaps never substitute silently or yield negative clip positions', () => {
  const { release, assets } = album()
  release.items[1].spacing = -36000
  release.items[2].spacing = -30000
  assert.throws(() => sequence(release, assets), /Shorten/)
  release.items[2].spacing = 0
  const p = newProject({ ...songTemplate(), release })
  p.assets = assets
  validateProject(p)
  delete assets[release.items[4].assetId]
  assert.throws(() => sequence(release, assets), /approved audio/)
  assert.throws(() => validateProject(p), /release masters/)
  assert.ok(!validRelease(release, assets))
})
test('approved print status ignores album edits and warns when the mix really changed', () => {
  const { release, assets } = album()
  const song = songTemplate('Mix')
  const t = newTrack('audio', 'Input')
  t.clips = [audioClip(assets[release.items[0].assetId])]
  song.tracks = [t]
  const p = newProject(song)
  const item = release.items[0]
  item.link!.project = p.id
  item.link!.revision = p.head
  assert.equal(statusOf(item, p), 'Current')
  const stored = commit(p, { ...song, release }, 'Add album')
  assert.equal(statusOf(item, stored), 'Mix unchanged')
  const title = {
    ...defaultPicture,
    id: 'end',
    kind: 'title' as const,
    text: 'End',
    name: 'Title',
    color: '#ffffff',
    size: 24,
    start: 20000,
    length: 36000,
    offset: 0,
  }
  assert.equal(
    statusOf(item, commit(stored, { ...song, release, picture: [title] }, 'Extend the picture')),
    'New mix available',
  )
  assert.equal(
    statusOf(
      item,
      commit(stored, { ...song, release, picture: [{ ...title, start: 0 }] }, 'Add short title'),
    ),
    'Mix unchanged',
  )
  const edited = commit(stored, { ...song, release, tracks: [{ ...t, gainDb: -2 }] }, 'Edit')
  assert.equal(statusOf(item, edited), 'New mix available')
  assert.equal(
    statusOf(item, { ...edited, revisions: edited.revisions.slice(1) }),
    'Source version unavailable',
  )
  assert.equal(statusOf(item, { ...edited, id: 'unrelated' }), 'Check source')
})

test('copies rebind only included album and stage sources while retaining identical history and approved media', () => {
  const { release, assets } = album()
  const project = newProject({
    ...songTemplate('Linked'),
    release,
    show: { name: 'Set', items: release.items.map((item) => ({ ...item, after: 'hold', notes: '' })) },
  })
  project.assets = assets
  const [inside, recent, file, other, journal] = release.items
  inside.link!.project = project.id
  file.link!.portable = true
  journal.link!.session = true
  const more = commit(project, { ...project.revisions[0].song, name: 'Linked 2' }, 'Rename')
  const saved = JSON.stringify(more)
  const normal = copyWithMasters(more, 'replacement')
  assert.deepEqual(
    normal.revisions[0].song.release!.items.map((i) => i.link!.project),
    ['replacement', recent.link!.project, file.link!.project, other.link!.project, 'replacement'],
  )
  const linked = copyWithMasters(
    more,
    'backup',
    new Map([
      [more.id, 'backup'],
      [recent.link!.project, 'incoming'],
      [file.link!.project, 'external'],
    ]),
  )
  validateProject(linked)
  assert.equal(linked.revisions[0].song.release, linked.revisions[1].song.release)
  assert.equal(linked.revisions[0].song.show, linked.revisions[1].song.show)
  assert.equal(linked.assets, more.assets)
  for (const [i, v] of linked.revisions.entries()) {
    assert.equal(v.id, more.revisions[i].id)
    for (const items of [v.song.release!.items, v.song.show!.items]) {
      assert.deepEqual(
        items.map((m) => m.link!.project),
        ['backup', 'incoming', file.link!.project, other.link!.project, 'backup'],
      )
      for (const [j, item] of items.entries()) {
        assert.equal(item.assetId, release.items[j].assetId)
        assert.equal(item.link!.revision, release.items[j].link!.revision)
      }
    }
  }
  const view = bindMasters(release, 'journal-copy')
  assert.equal(view.items[4].link!.project, 'journal-copy')
  assert.equal(view.items[2], file)
  assert.equal(JSON.stringify(more), saved)
  journal.link!.portable = true
  assert.ok(!validRelease(release, assets))
})
