import assert from 'node:assert/strict'
import type { Page } from '@playwright/test'
import type { Project } from '../src/model'
import type { Address } from '../src/storage/mediaStore'
import type { Catalog } from '../src/storage/projects'
import type { BrowserSearch } from '../src/storage/recovery'

declare global {
  interface Window {
    localFixture: BrowserSearch
  }
}

/** Run only in the synthetic loopback fixture browser with generated
 * data and an ephemeral profile. */
export async function runRetained(first: Page, second: Page, template: Project, fallback: boolean) {
  const config = await first.evaluate(async (template) => {
    const s = window.fixture
    const block = 2 * 1024 ** 2,
      size = 2 * block + 128
    const one = new Uint8Array(size).fill(14)
    const two = new Uint8Array(size).fill(81)
    const sourceA = new Blob([one]),
      sourceB = new Blob([two])
    const A = await s.hashBlob(sourceA),
      B = await s.hashBlob(sourceB)
    const shape = { ...Object.values(template.assets)[0], size, frames: size / 2 }
    const assets = [
      { ...shape, id: A, name: 'A.pcm' },
      { ...shape, id: B, name: 'B.pcm' },
    ]
    const original = template.revisions[0]
    const track = original.song.tracks[0]
    track.clips = assets.map(({ id }, i) => ({
      ...track.clips[0],
      kind: 'audio' as const,
      id: 'source-' + i,
      start: i * shape.frames,
      offset: 0,
      speed: 1,
      length: shape.frames,
      assetId: id,
    }))
    const project = { ...template, assets: { [A]: assets[0], [B]: assets[1] } }
    const blobs = new Map([
      [A, sourceA],
      [B, sourceB],
    ])
    await s.saveProject(project, blobs)
    const later = {
      ...original,
      id: 'later',
      parent: original.id,
      song: { ...original.song, name: 'Later session' },
    }
    await s.saveProject({ ...project, head: later.id, revisions: [original, later] }, blobs)
    const catalog = await window.storeRead<Catalog>('catalog', project.id)
    const a = await window.storeRead<Address>('media', A)
    const b = await window.storeRead<Address>('media', B)
    const wrong = crypto.randomUUID()
    const malformed = crypto.randomUUID()
    const ignored = 'non-uuid-entry'
    for (let i = 0; i < 3; i++) {
      const bytes = one.slice(i * block, (i + 1) * block)
      // Exact copies at a non-UUID and an invalid UUID group are ineligible.
      await window.storeWrite('parts', [ignored, i], bytes.buffer)
      await window.storeWrite('parts', [malformed, i === 2 ? 3 : i], bytes.buffer)
      await window.storeWrite('parts', [wrong, i], bytes.fill(141).buffer)
    }
    const stale = { ...b, key: crypto.randomUUID() }
    await window.storeWrite('media', A)
    await window.storeWrite('media', B, stale)
    const outside = '9'.repeat(64)
    // A valid address held by a different digest must never be claimed.
    await window.storeWrite('media', outside, { ...a, id: outside })
    const reserved = await s.searchRetained(project.id, assets)
    if (reserved.matches.length !== 1 || reserved.matches[0].id !== B)
      throw Error('Invalid candidate crossed storage boundary')
    await window.storeWrite('media', outside)
    await window.storeWrite('media', A, { ...a, unknownLayout: 'future' })
    const unknown = await s.searchRetained(project.id, [assets[0]])
    if (unknown.matches.length || unknown.unreadable === 0) throw Error('Unknown registry record accepted')
    await window.storeWrite('media', A)
    for (const invalid of [
      [{ ...assets[0], id: outside }],
      [{ ...assets[0], rate: 24000 }],
      [assets[0], assets[0]],
    ]) {
      let rejected = false
      try {
        await s.searchRetained(project.id, invalid)
      } catch {
        rejected = true
      }
      if (!rejected) throw Error('Unverified project asset accepted')
    }
    return { projectId: project.id, assets, A, B, a, b, stale, wrong, catalog, ignored }
  }, template)
  if (fallback) assert.equal(config.a.mode, 'idb')
  const matches = await second.evaluate(async ({ projectId, assets }) => {
    const s = window.fixture
    const controller = new AbortController()
    let canceled = ''
    try {
      await s.searchRetained(projectId, assets, {
        signal: controller.signal,
        progress: (f) => {
          if (f >= 0.1) controller.abort()
        },
      })
    } catch (error) {
      canceled = (error as Error).name
    }
    if (canceled !== 'AbortError') throw Error('Read-only cancellation failed')
    const found = (window.localFixture = await s.searchRetained(projectId, assets))
    if (found.matches.length !== 2) throw Error('Wrong candidate count')
    for (const match of found.matches) {
      if ((await s.hashBlob(match.blob)) !== match.id) throw Error('Mismatched returned bytes')
    }
    let conflict = false
    try {
      await s.restoreRetained(found)
    } catch (error) {
      conflict = /another tab/.test((error as Error).message)
    }
    if (!conflict) throw Error('Second tab acquired conflicting writer')
    return {
      matches: found.matches.length,
      checked: found.checked,
      skippedMalformed: found.unreadable,
      canceled,
      conflict,
    }
  }, config)
  assert.ok(matches.skippedMalformed >= 1)
  await first.evaluate((id) => window.fixture.releaseWriter(id), config.projectId)
  const restored = await second.evaluate(
    async ({ projectId, assets, A, B, a, b, stale, wrong, catalog, ignored }) => {
      const s = window.fixture
      const found = window.localFixture
      const prior = async () => {
        const one = await window.storeRead<Address | undefined>('media', A)
        const two = await window.storeRead<Address>('media', B)
        if (one || two.key !== stale.key) throw Error('Failed restore changed an address')
      }
      const reject = async (operation: () => Promise<unknown>, pattern: RegExp) => {
        try {
          await operation()
        } catch (error) {
          if (!pattern.test((error as Error).name + ' ' + (error as Error).message)) throw error
          await prior()
          return
        }
        throw Error('Accepted stale or forged recovery')
      }
      const links = () => s.restoreRetained(found)
      const staleProject = { ...catalog, current: catalog.previous }
      await window.storeWrite('catalog', projectId, staleProject)
      await reject(links, /changed/)
      await window.storeWrite('catalog', projectId, catalog)
      await window.storeWrite('media', B, { ...stale, created: stale.created + 1 })
      await reject(links, /changed/)
      await window.storeWrite('media', B, stale)
      const original = found.matches[1]
      const falsified = (key: string) => () =>
        s.restoreRetained({ ...found, matches: [found.matches[0], { ...original, mode: 'idb', key }] })
      await reject(falsified(ignored), /recovery match/)
      await reject(falsified(wrong), /changed/)
      if (original.mode === 'idb') {
        await window.storeWrite('parts', [original.key, 3], new Uint8Array([1]).buffer)
        try {
          await reject(links, /changed/)
        } finally {
          await window.storeWrite('parts', [original.key, 3])
        }
      }
      const controller = new AbortController()
      await reject(
        () => s.restoreRetained(found, { signal: controller.signal, progress: () => controller.abort() }),
        /AbortError/,
      )
      if (typeof navigator.locks?.request === 'function') {
        await navigator.locks.request('mixelry.storage.maintenance', { mode: 'exclusive' }, async () => {
          const ctrl = new AbortController()
          const timeout = setTimeout(() => ctrl.abort(), 120)
          try {
            await reject(() => s.restoreRetained(found, { signal: ctrl.signal }), /AbortError/)
          } finally {
            clearTimeout(timeout)
          }
        })
      } else {
        const token = crypto.randomUUID()
        await window.storeWrite('leases', ['maintenance', token], {
          token,
          mode: 'exclusive',
          native: false,
          expires: Date.now() + 60000,
        })
        try {
          await reject(links, /busy/)
        } finally {
          await window.storeWrite('leases', ['maintenance', token])
        }
      }
      const progress: number[] = []
      const restored = await s.restoreRetained(found, { progress: (f) => progress.push(f) })
      if (progress.at(-1) !== 1 || progress.some((f, i) => i && progress[i - 1] > f))
        throw Error('Invalid progress')
      const after = await window.storeRead<Catalog>('catalog', projectId)
      if (JSON.stringify(after) !== JSON.stringify(catalog)) throw Error('Search changed project history')
      if (
        (await window.storeRead<Address>('media', A)).key !== a.key ||
        (await window.storeRead<Address>('media', B)).key !== b.key
      )
        throw Error('Created a duplicate file')
      const loaded = await s.loadProject(projectId)
      for (const id of [A, B])
        if ((await s.hashBlob(loaded.blobs.get(id)!)) !== id) throw Error('Restored bytes differ')
      const again = await s.searchRetained(projectId, assets)
      if (again.matches.length !== 2) throw Error('Lost linked originals')
      const unknown = crypto.randomUUID(),
        future = 'f'.repeat(64)
      await window.storeWrite('parts', [unknown, 0], new Uint8Array([17]).buffer)
      await window.storeWrite('parts', [unknown, 1, 'future'], new Uint8Array([31]).buffer)
      await window.storeWrite('revisions', future, { text: '{}', created: 0, opaque: true })
      const cleanup = await s.cleanup()
      const protectedData = (await window.storeRead<ArrayBuffer>('parts', [ignored, 0]))?.byteLength
      if (
        !protectedData ||
        !(await window.storeRead<ArrayBuffer>('parts', [unknown, 0])) ||
        !(await window.storeRead<ArrayBuffer>('parts', [unknown, 1, 'future'])) ||
        !(await window.storeRead<{ opaque: boolean }>('revisions', future))?.opaque
      )
        throw Error('Unrecognized storage key modified')
      if ((await s.loadProject(projectId)).project.head !== 'later')
        throw Error('Cleanup lost the restored project')
      return { restored: restored.length, mode: a.mode, removed: cleanup.files, untouched: protectedData }
    },
    config,
  )
  assert.equal(restored.restored, 2)
  assert.ok(restored.removed >= 1)
  assert.ok(await first.evaluate((id) => window.fixture.acquireWriter(id), config.projectId))
  console.log(
    'Local search',
    first.context().browser()?.browserType().name(),
    fallback ? 'fallback' : 'native',
    JSON.stringify({ ...matches, ...restored }),
  )
}
