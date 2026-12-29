import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compFixture, micDelay, passLength } from './comp-fixtures'
import {
  applyComp,
  compLayout,
  inStack,
  linkTakeSets,
  passFor,
  planComp,
  stop,
  type CompAction,
} from '../src/comp'
import { commit, head, sliceClip, update } from '../src/domain'
import { Renderer } from '../src/engine/render'
import { TempoMap } from '../src/engine/time'
import { matchedClips, visibleClip } from '../src/folders'
import { passes } from '../src/takes'
import { pack, unpack } from '../src/storage/archive'
import type { AudioClip, Project, Song } from '../src/model'

const gesture = (pass: number, start: number, end: number): CompAction => ({
  kind: 'swipe',
  pass,
  range: { start, end },
  fade: 240,
})
const sequence = [gesture(1, 0, 32000), gesture(2, 32000, 64000), gesture(3, 64000, passLength)]
function act(song: Song, assets: Project['assets'], action: CompAction) {
  const track = song.tracks[0],
    source = track.clips.find(visibleClip)!
  const plan = planComp(song, track.id, source.id, action, assets)
  return update(song, (s) => applyComp(s, plan))
}

test('three swipes over four passes apply the same two equal-power fades on eight microphones, preserving every numbered take', () => {
  const { song, assets, channels, sources, chosen, group } = compFixture().make()
  assert.equal(new Set(chosen.map((c) => c.take!.group)).size, 1)
  const saved = structuredClone(song)
  const result = sequence.reduce((s, action) => act(s, assets, action), song)
  for (const [i, t] of result.tracks.entries()) {
    const original = passes(saved.tracks[i], group)
    const muted = passes(t, group)
    assert.deepEqual(
      muted,
      original.map((c) => ({ ...c, muted: true })),
    )
    const { seams, layers } = compLayout(t, group, assets)
    assert.deepEqual(
      layers.map((l) => [l.start, l.end, l.pass]),
      [
        [0, 32000, 1],
        [32000, 64000, 2],
        [64000, 96000, 3],
      ],
    )
    assert.deepEqual(
      seams.map((k) => [k.frame, k.fade]),
      [
        [32000, 240],
        [64000, 240],
      ],
    )
    const render = new Renderer({ ...result, tracks: [t] }, sources)
    const a = new Float32Array(passLength),
      b = a.slice()
    render.render(a, b)
    assert.deepEqual(a, b)
    let error = 0
    for (let frame = 0; frame < passLength; frame++) {
      let expected = 0
      for (let p = 0; p < 3; p++) {
        const start = p * 32000,
          end = start + 32000
        const w = Math.max(
          0,
          Math.min(1, p === 0 ? 1 : (frame - start + 120) / 240, p === 2 ? 1 : (end + 120 - frame) / 240),
        )
        expected += Math.sin((Math.PI * w) / 2) * channels[i][frame + p * passLength]
      }
      error = Math.max(error, Math.abs(a[frame] - expected))
    }
    assert.ok(error < 1e-7, 'Unexpected sample on mic ' + i + ' at peak error ' + error)
    for (const at of [8000, 40000, 72000]) {
      let peak = at
      for (let frame = at; frame < at + 400; frame++) if (Math.abs(a[frame]) > Math.abs(a[peak])) peak = frame
      assert.equal(peak - at, micDelay * i)
    }
  }
  assert.deepEqual(song, saved)
})

test('microphone links survive portable reload, exact odd-frame seam moves and ordinary outer trims at 44.1 kHz', async () => {
  const f = await compFixture(8, 44100).portable()
  let p = f.project
  for (const a of [...sequence, { kind: 'seam', index: 0, frame: 35879, fade: 311 } as const]) {
    const next = act(head(p).song, p.assets, a)
    p = commit(p, next, 'One gesture')
  }
  assert.equal(p.revisions.length, 5)
  const earlier = p.revisions.at(-2)!.song
  assert.equal(compLayout(earlier.tracks[0], f.group, p.assets).seams[0].frame, 32000)
  const song = head(p).song
  const cut = update(song, (s) => {
    const map = new TempoMap(s.tempo)
    for (const t of s.tracks) {
      const first = t.clips.findIndex(visibleClip)
      const item = t.clips[first]
      t.clips[first] = sliceClip(item, { start: 157, end: stop(item) }, map, p.assets)
    }
  })
  p = commit(p, cut, 'Trim group')
  const blob = await pack(p, new Map([[f.asset.id, f.blob]]), true)
  const reload = head((await unpack(blob)).project).song
  for (const t of reload.tracks) {
    const layout = compLayout(t, f.group, f.assets)
    assert.equal(layout.layers[0].start, 157)
    assert.deepEqual(
      layout.seams.map((s) => [s.frame, s.fade]),
      [
        [35879, 311],
        [64000, 240],
      ],
    )
    assert.equal(passes(t, f.group).filter((c) => c.muted).length, 4)
    assert.ok(Math.abs(layout.layers[0].clip.offset - (157 * 44100) / 48000) < 1e-8)
  }
  const back = act(reload, p.assets, { kind: 'choose', pass: 4 })
  const reselected = act(back, p.assets, { kind: 'choose', pass: 0 })
  assert.deepEqual(reselected, reload)
})

test('missing, shortened, inactive and locked microphone passes abort before any source changes', () => {
  for (const cause of ['missing', 'locked', 'inactive', 'shortened']) {
    const { song, assets, group } = compFixture(3).make()
    const t = song.tracks[2]
    if (cause === 'missing') t.clips.splice(1, 1)
    if (cause === 'locked') t.locked = true
    if (cause === 'inactive') {
      t.playlists = [{ id: 'p', name: 'Original', clips: t.clips }]
      t.clips = []
    }
    if (cause === 'shortened') passes(t, group)[1].length = 200
    const copy = structuredClone(song)
    assert.throws(() => act(song, assets, gesture(2, 1500, 15000)), /Mic 3/)
    assert.deepEqual(song, copy)
  }
})

test('legacy stacks remain independent until linked, and an unlinked lane does not receive the next swipe', () => {
  const { song, assets, group } = compFixture(3).make()
  for (const [i, t] of song.tracks.entries())
    if (i) for (const c of t.clips) if (c.kind === 'audio') c.take!.group = 'old-' + i
  const single = act(song, assets, sequence[0])
  assert.equal(single.tracks[1], song.tracks[1])
  const linked = update(song, (s) =>
    linkTakeSets(
      s,
      s.tracks[0].id,
      group,
      new Map([
        [s.tracks[1].id, 'old-1'],
        [s.tracks[2].id, 'old-2'],
      ]),
    ),
  )
  const comp = act(linked, assets, sequence[0])
  const unlinked = update(comp, (s) =>
    linkTakeSets(s, s.tracks[0].id, group, new Map([[s.tracks[1].id, group]])),
  )
  const next = act(unlinked, assets, sequence[1])
  assert.equal(next.tracks[2], unlinked.tracks[2])
  assert.ok(next.tracks[2].clips.every((c) => !inStack(c, group)))
  const first = next.tracks[0].clips.find(visibleClip) as AudioClip
  const legacy = { ...first, take: { ...first.take!, pass: undefined } }
  assert.equal(passFor(legacy, passes(next.tracks[0], group), assets), 1)
})

test('timeline selection of a take finds only unique, compatible visible peers and honors explicit edit groups', () => {
  const { song, assets } = compFixture().make()
  const s = structuredClone(act(song, assets, sequence[0]))
  const [lead, paired, ambiguous, missing, mismatch, hidden, ordinary, other] = s.tracks
  const chosen = lead.clips.find(visibleClip)!
  ambiguous.clips.push({ ...ambiguous.clips.find(visibleClip)!, id: 'duplicate' })
  missing.clips = missing.clips.filter((c) => !visibleClip(c))
  const different = mismatch.clips.find(visibleClip) as AudioClip
  different.take!.pass = 2
  hidden.hidden = true
  delete (ordinary.clips.find(visibleClip) as AudioClip).take
  const alt = other.clips.find(visibleClip) as AudioClip
  alt.take!.group = 'independent'
  assert.deepEqual(matchedClips(s, lead, chosen.id), [chosen.id, paired.clips.find(visibleClip)!.id])
  lead.group = ordinary.group = 'explicit'
  assert.deepEqual(matchedClips(s, lead, chosen.id), [
    chosen.id,
    paired.clips.find(visibleClip)!.id,
    ordinary.clips.find(visibleClip)!.id,
  ])
})
