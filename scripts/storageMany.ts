import assert from 'node:assert/strict'
import type { Page } from '@playwright/test'
import type { Project, Revision } from '../src/model'
import { waveHeader } from '../src/media/pcm'
import type { Catalog } from '../src/storage/projects'
import type { Document } from '../src/storage/local'
import type { StoredRef } from '../src/storage/references'

/** Build one high-count import using small, unique generated originals.
 * This isolates the catalog's media-reference limit from PCM throughput. */
export async function manyOriginals(page: Page, template: Project) {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const header = Array.from(waveHeader({ rate: 48000, channels: 1, bits: 16, frames: 128 }))
  const results = await page.evaluate(
    async ({ header, template }) => {
      const store = window.fixture
      const now = () => performance.now()
      const count = 1024
      const assets: Project['assets'] = {}
      const files = new Map<string, Blob>()
      const root = template.revisions[0]
      root.song.name = 'Many original files'
      const track = root.song.tracks[0]
      const sample = track.clips[0]
      track.clips = []
      for (let i = 0; i < count; i++) {
        const pcm = new Int16Array(128)
        pcm[i % 128] = i + 1
        const blob = new Blob([new Uint8Array(header), pcm])
        const id = await store.hashBlob(blob)
        if (files.has(id)) throw Error('Expected unique originals')
        files.set(id, blob)
        assets[id] = {
          id,
          frames: 128,
          channels: 1,
          bits: 16,
          size: blob.size,
          name: 'Impulse ' + i + '.wav',
          codec: 'WAV PCM',
          rate: 48000,
        }
        track.clips.push({
          ...sample,
          id: 'part-' + i,
          kind: 'audio',
          assetId: id,
          name: 'Trigger ' + i,
          start: 4800 * i,
          offset: 0,
          speed: 1,
          length: 128,
        })
      }
      const revisions: Revision[] = [root]
      for (let i = 1; i < count; i++) {
        const prior = revisions[i === 666 ? 332 : i - 1]
        revisions.push({
          ...prior,
          id: 'change-' + i,
          parent: prior.id,
          label: 'Change gain',
          branch: i >= 666 ? 'B' : 'Main',
          time: root.time + i,
          song: { ...prior.song, master: { ...prior.song.master, gainDb: -i / 100 } },
        })
      }
      const project = { ...template, assets, revisions, head: revisions.at(-1)!.id }
      let start = now()
      await store.saveProject(project, files)
      const save = now() - start
      const catalog = await window.storeRead<Catalog>('catalog', project.id)
      const raw = await window.storeRead<Document>('generations', catalog.current)
      const wire = JSON.parse(raw.text) as { revisions: StoredRef[] }
      const encoder = new TextEncoder()
      const generationBytes = encoder.encode(raw.text).length
      const ids = [...files.keys()]
      const first = wire.revisions[0].assets
      if (!Array.isArray(first) || JSON.stringify(first) !== JSON.stringify(ids))
        throw Error('Changed original order')
      let oldBytes = encoder.encode(JSON.stringify({ ...wire, revisions: [] })).length
      let linked = 0
      for (const [i, row] of wire.revisions.entries()) {
        const size = Array.isArray(row.assets) ? row.assets.length : row.assets.count
        if (size !== count) throw Error('Missing media ID')
        if (!Array.isArray(row.assets)) {
          if (row.assets.sameAs !== 0) throw Error('Expected first list as the only target')
          linked++
        }
        oldBytes += encoder.encode(
          JSON.stringify({ ...row, hash: row.hash.split(':').at(-1), assets: [] }),
        ).length
        oldBytes += 67 * count - 1 + (i ? 1 : 0)
      }
      await store.saveProject({ ...project, head: revisions[500].id }, files)
      start = now()
      const local = await store.loadProject(project.id)
      const load = now() - start
      if (local.project.head !== revisions[500].id || local.blobs.size !== count)
        throw Error('Head change lost a source')
      const previous = await store.previousProject(project.id)
      if (previous.project.head !== project.head) throw Error('Lost previous head')
      start = now()
      const saved = await store.packProject(previous.project, previous.blobs, true)
      const packed = now() - start
      const version = new DataView(await saved.slice(8, 10).arrayBuffer()).getUint16(0, true)
      start = now()
      const decoded = await store.unpackProject(saved)
      const unpacked = now() - start
      if (
        decoded.project.revisions.length !== count ||
        decoded.project.revisions[666].parent !== revisions[332].id ||
        decoded.blobs.size !== count
      )
        throw Error('Lost history or originals')
      for (let i = 0; i < count; i++) {
        const revision = decoded.project.revisions[i]
        if (revision.song.master.gainDb !== revisions[i].song.master.gainDb)
          throw Error('Gain changed at ' + i)
        const clip = revision.song.tracks[0].clips[i]
        if (clip.kind !== 'audio' || clip.assetId !== ids[i]) throw Error('Lost ordered source ' + i)
        const body = new DataView(await decoded.blobs.get(ids[i])!.slice(header.length).arrayBuffer())
        if (body.getInt16((i % 128) * 2, true) !== i + 1) throw Error('Changed generated pulse ' + i)
      }
      return {
        count,
        linked,
        oldBytes,
        generationBytes,
        save,
        load,
        packed,
        unpacked,
        version,
        portableBytes: saved.size,
      }
    },
    { header, template },
  )
  assert.equal(results.count, 1024)
  assert.equal(results.linked, 1023)
  assert.ok(results.oldBytes > 64 * 1024 ** 2)
  assert.ok(results.generationBytes < 1024 ** 2)
  assert.equal(results.version, 2)
  assert.deepEqual(errors, [])
  console.log('Many originals', JSON.stringify(results))
}
