import assert from 'node:assert/strict'
import type { Page } from '@playwright/test'
import type { Project, Revision } from '../src/model'
import type { Catalog, Generation } from '../src/storage/projects'
import type { StoredRef } from '../src/storage/references'
import type { Document } from '../src/storage/local'

declare global {
  interface Window {
    priorDocument: Project
    legacyBlobs: Map<string, Blob>
  }
}

/** The prior page runs an actual pre-change build on the same origin,
 * including its separate old storage worker. All fixture data is generated. */
export async function legacyCompatibility(prior: Page, current: Page, template: Project, fallback: boolean) {
  const fixture = await prior.evaluate(async (template) => {
    const s = window.fixture
    const project = { ...template, id: 'legacy-dense' }
    const first = project.revisions[0]
    const track = first.song.tracks[0],
      clip = track.clips[0]
    const id = Object.keys(project.assets)[0]
    const file = new Blob([new Uint8Array(project.assets[id].size).fill(25)])
    const blobs = new Map([[id, file]])
    const originals = [id]
    for (let i = 1; i < 4; i++) {
      const source = new Blob([new Uint8Array(8192).fill(i)])
      const digest = await s.hashBlob(source)
      project.assets[digest] = {
        ...project.assets[id],
        id: digest,
        size: source.size,
        frames: 4096,
        name: 'Extra ' + i + '.pcm',
      }
      originals.push(digest)
      blobs.set(digest, source)
    }
    first.song.name = 'Legacy origin'
    first.song.tracks = Array.from({ length: 12 }, (_, j) => ({
      ...track,
      id: 'source-' + j,
      clips: Array.from({ length: 64 }, (_, i) => ({
        ...clip,
        id: 'clip-' + j + '-' + i,
        start: i * 2048,
        length: 2048,
        assetId: originals[i % 4],
      })),
      automation: [
        {
          param: 'gainDb',
          points: Array.from({ length: 64 }, (_, i) => ({ frame: i * 512, curve: 0, value: -j / 2 })),
        },
      ],
    }))
    Object.assign(first.song, {
      future: { version: 44, state: [{ id: 'custom', v: 'Opaque ☽' }, null, true] },
    })
    await s.saveProject(project, blobs)
    let p = project
    for (let i = 0; i < 4; i++) {
      const last = p.revisions.at(-1)!
      const step = {
        ...last,
        id: 'legacy-' + i,
        parent: last.id,
        song: { ...last.song, master: { ...last.song.master, gainDb: -i - 1 } },
      }
      p = { ...p, head: step.id, revisions: [...p.revisions, step] }
    }
    await s.saveProject(p, blobs)
    const catalog = await window.storeRead<Catalog>('catalog', p.id)
    const doc = await window.storeRead<Document>('generations', catalog.current)
    const refs = (JSON.parse(doc.text) as Generation).revisions
    if (refs.some((row) => !/^[a-f0-9]{64}$/.test(row.hash))) throw Error('Incorrect legacy fixture')
    window.priorDocument = p
    window.legacyBlobs = blobs
    await s.releaseWriter(p.id)
    return { id: p.id, head: p.head, catalog, refs }
  }, template)

  // Simulated quota failure after metadata + journal commit. The old
  // catalog remains readable. Its reader must also preserve the new journal.
  const pending = await current.evaluate(async ({ id, head, catalog, refs }) => {
    const s = window.fixture
    const { project, blobs } = await s.loadProject(id)
    if (project.head !== head) throw Error('Could not load pre-change project')
    const last = project.revisions.at(-1)!
    const next = {
      ...last,
      id: 'fault',
      label: 'Unpublished',
      parent: last.id,
      song: { ...last.song, name: 'Paused write' },
    }
    let quota = false
    try {
      await s.saveProject({ ...project, head: next.id, revisions: [...project.revisions, next] }, blobs)
    } catch (error) {
      quota = (error as Error).name === 'QuotaExceededError'
    }
    if (!quota) throw Error('Expected quota interruption')
    if ((await window.storeRead<Catalog>('catalog', id)).current !== catalog.current)
      throw Error('Published a failed candidate')
    const [pending] = await s.pendingSaves(id)
    const body = await window.storeRead<Document>('generations', pending.generation)
    const sealed = JSON.parse(body.text) as Generation
    if (JSON.stringify(sealed.revisions.slice(0, -1)) !== JSON.stringify(refs))
      throw Error('Changed existing full references')
    const key = sealed.revisions.at(-1)!.hash
    if (key.split(':')[0] !== 'delta1') throw Error('Expected a one-hop edit')
    const link = (sealed.revisions.at(-1)! as StoredRef).assets
    if (Array.isArray(link) || link.count !== 4 || link.sameAs !== 0)
      throw Error('Expected direct references to the first ordered media list')
    const root = 'base1:' + key.split(':')[1]
    const original = await window.storeRead<Document>('revisions', root)
    if (original.text !== JSON.stringify(last))
      throw Error('Checkpoint differed from the last verified revision')
    const changed = await window.storeRead<Document>('revisions', key)
    await s.releaseWriter(id)
    return { pending, key, root, baseSize: original.text.length, deltaSize: changed.text.length }
  }, fixture)

  const oldPending = await prior.evaluate(
    async ({ fixture, pending }) => {
      const s = window.fixture
      if ((await s.loadProject(fixture.id)).project.head !== fixture.head)
        throw Error('Old catalog not readable after quota fault')
      const reject = async (run: () => Promise<unknown>) => {
        try {
          await run()
        } catch (error) {
          if (/revision address/.test((error as Error).message)) return true
          throw error
        }
        return false
      }
      const journal = await reject(() => s.recoverSave(pending.pending)),
        cleanup = await reject(() => s.cleanup())
      const basis = await window.storeRead<Document>('revisions', pending.root)
      const delta = await window.storeRead<Document>('revisions', pending.key)
      if (basis.text.length !== pending.baseSize || delta.text.length !== pending.deltaSize)
        throw Error('Older cleaner removed a staged dependency')
      return { journal, cleanup }
    },
    { fixture, pending },
  )
  assert.deepEqual(oldPending, { journal: true, cleanup: true })

  // A recovery copy can choose a different physical checkpoint. It must
  // still reproduce every logical digest before retiring the journal.
  const published = await current.evaluate(
    async ({ fixture, pending }) => {
      const s = window.fixture
      await s.cleanup()
      const original = await s.recoverSave(pending.pending)
      if (original.project.head !== 'fault') throw Error('Staged project unreachable')
      const copy = { ...original.project, id: 'recovered-copy' }
      await s.saveProject(copy, original.blobs)
      const copySaved = await window.storeRead<Catalog>('catalog', copy.id)
      const copyDoc = await window.storeRead<Document>('generations', copySaved.current)
      const copyKey = (JSON.parse(copyDoc.text) as Generation).revisions.at(-1)!.hash
      if (copyKey === pending.key || copyKey.split(':').at(-1) !== pending.key.split(':').at(-1))
        throw Error('Invalid checkpoint reselection')
      const copyBasis = 'base1:' + copyKey.split(':')[1]
      const clean = await window.storeRead<Document>('revisions', copyBasis)
      let rejected = false
      await window.storeWrite('revisions', copyBasis, { ...clean, text: '{}' })
      try {
        await s.completeRecovery(pending.pending, copy.id)
      } catch {
        rejected = true
      } finally {
        await window.storeWrite('revisions', copyBasis, clean)
      }
      if (!rejected || (await s.pendingSaves(fixture.id)).length !== 1)
        throw Error('Discarded recovery before checking the copy')
      await s.completeRecovery(pending.pending, copy.id)
      if ((await s.pendingSaves(fixture.id)).length) throw Error('Journal not acknowledged')
      await s.releaseWriter(copy.id)
      const { project, blobs } = await s.loadProject(fixture.id)
      const seed = project.revisions[0]
      // Parent and physical base deliberately differ. Later pruning keeps
      // this revision but removes the visible checkpoint snapshot.
      const fork: Revision = {
        ...seed,
        id: 'fresh',
        parent: seed.id,
        branch: 'Parallel',
        label: 'Active branch',
        song: { ...seed.song, name: 'Latest', master: { ...seed.song.master, gainDb: -18 } },
      }
      await s.saveProject({ ...project, head: fork.id, revisions: [...project.revisions, fork] }, blobs)
      const catalog = await window.storeRead<Catalog>('catalog', project.id)
      const sealed = JSON.parse(
        (await window.storeRead<Document>('generations', catalog.current)).text,
      ) as Generation
      if (JSON.stringify(sealed.revisions.slice(0, -1)) !== JSON.stringify(fixture.refs))
        throw Error('Original references were rewritten')
      const key = sealed.revisions.at(-1)!.hash
      if (!key.startsWith('delta1:') || 'base1:' + key.split(':')[1] !== pending.root)
        throw Error('Checkpoint changed unexpectedly')
      await s.releaseWriter(fixture.id)
      return { catalog, key, copyKey }
    },
    { fixture, pending },
  )

  const blocked = await prior.evaluate(
    async ({ fixture, pending, published }) => {
      const s = window.fixture
      const fail = async (run: () => Promise<unknown>, pattern: RegExp) => {
        try {
          await run()
        } catch (error) {
          if (pattern.test((error as Error).message)) return true
          throw error
        }
        return false
      }
      const load = await fail(() => s.loadProject(fixture.id), /revision address/)
      const backup = await fail(() => s.backupAll(), /revision address/)
      const write = await fail(
        () => s.saveProject(window.priorDocument, window.legacyBlobs),
        /different save/,
      )
      await s.releaseWriter(fixture.id)
      const preview = await fail(() => s.previewCleanup(), /revision address/)
      const cleanup = await fail(() => s.cleanup(), /revision address/)
      const previous = (await s.previousProject(fixture.id)).project
      if (JSON.stringify(previous.revisions) !== JSON.stringify(window.priorDocument.revisions))
        throw Error('Legacy rollback changed')
      if ((await window.storeRead<Catalog>('catalog', fixture.id)).current !== published.catalog.current)
        throw Error('Old reader replaced a new generation')
      if (!(await window.storeRead<Document>('revisions', pending.root))?.text)
        throw Error('Old reader dropped a full checkpoint')
      for (const ref of fixture.refs) {
        const doc = await window.storeRead<Document>('revisions', ref.hash)
        const row = window.priorDocument.revisions.find((r) => r.id === ref.id)
        if (doc?.text !== JSON.stringify(row)) throw Error('Legacy checkpoint was altered')
      }
      return { load, backup, write, preview, cleanup }
    },
    { fixture, pending, published },
  )
  assert.deepEqual(blocked, { load: true, backup: true, write: true, preview: true, cleanup: true })

  const proof = await current.evaluate(
    async ({ fixture, pending, published }) => {
      const s = window.fixture
      const before = await s.loadProject(fixture.id)
      const basis = await window.storeRead<Document>('revisions', pending.root)
      const delta = await window.storeRead<Document>('revisions', published.key)
      async function corrupt(key: string, content: string) {
        const old = await window.storeRead<Document>('revisions', key)
        if (old.text === content) throw Error('Missing alteration marker')
        await window.storeWrite('revisions', key, { ...old, text: content })
        try {
          for (const task of [() => s.loadProject(fixture.id), () => s.cleanup()]) {
            let rejected = false
            try {
              await task()
            } catch {
              rejected = true
            }
            if (!rejected) throw Error('Accepted damaged dependency')
          }
          if ((await s.previousProject(fixture.id)).project.head !== fixture.head)
            throw Error('Bad dependency spoiled standalone previous save')
        } finally {
          await window.storeWrite('revisions', key, old)
        }
      }
      await corrupt(pending.root, basis.text.replace('Legacy origin', 'Updated label'))
      await corrupt(published.key, delta.text.replace('Active branch', 'Forged branch'))
      await s.trashProject(fixture.id)
      await s.cleanup()
      if (!(await window.storeRead<Document>('revisions', pending.root))?.text)
        throw Error('Removed a checkpoint used by a trashed project')
      await s.restoreProject(fixture.id)
      const { project, blobs } = await s.loadProject(fixture.id)
      const first = project.revisions[0],
        tip = project.revisions.at(-1)!
      const reduced = { ...project, revisions: [first, tip] }
      await s.saveProject(reduced, blobs)
      await s.saveProject({ ...reduced, head: first.id }, blobs)
      await s.cleanup()
      if (!(await window.storeRead<Document>('revisions', pending.root))?.text)
        throw Error('Removed a pinned base')
      const opened = await s.loadProject(fixture.id)
      const restored = (await s.previousProject(fixture.id)).project
      if (
        restored.head !== tip.id ||
        opened.project.head !== first.id ||
        JSON.stringify(restored.revisions) !== JSON.stringify(reduced.revisions)
      )
        throw Error('Lost the pruned branch')
      if (JSON.stringify(before.project.revisions.at(-1)) !== JSON.stringify(tip))
        throw Error('Changed an earlier in-memory revision')
      const packed = await s.packProject(restored, blobs, true)
      const limit = 48 + new DataView(await packed.slice(0, 48).arrayBuffer()).getUint32(12, true)
      const manifest = await packed.slice(48, limit).text()
      if (manifest.includes('base1:') || manifest.includes('delta1:') || manifest.includes(fixture.head))
        throw Error('A private checkpoint was included in the portable project')
      const archive = await s.unpackProject(packed)
      if (JSON.stringify(archive.project.revisions) !== JSON.stringify(restored.revisions))
        throw Error('Portable pruned state changed')
      const selfContained = structuredClone(reduced)
      await s.saveProject(selfContained, blobs)
      await s.saveProject({ ...selfContained, head: first.id }, blobs)
      const removed = await s.cleanup()
      if (await window.storeRead<Document | undefined>('revisions', pending.root))
        throw Error('Unpinned base persisted through explicit cleanup')
      if ((await s.loadProject(fixture.id)).project.revisions.length !== 2)
        throw Error('Restore after cleanup failed')
      await s.releaseWriter(fixture.id)
      return {
        recovered: true,
        reclaimed: removed.revisions,
        deltaBytes: pending.deltaSize,
        baseChars: pending.baseSize,
      }
    },
    { fixture, pending, published },
  )
  assert.ok(proof.reclaimed >= 2)
  console.log(
    'Legacy reader safety',
    prior.context().browser()?.browserType().name(),
    fallback ? 'fallback' : 'native',
    JSON.stringify({ ...blocked, ...proof }),
  )
}
