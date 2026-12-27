import assert from 'node:assert/strict'
import type { Browser, Page } from '@playwright/test'
import type { Asset, Project, Revision } from '../src/model'
import { waveHeader } from '../src/media/pcm'
import { monitor, type Stage } from './storageScale'

type Phase = Window & { storagePhase?: (stage: Stage) => Promise<void> }

/** An actual durable autosave per edit, then head-only undo/redo, a cold
 * reopen, portable save and library backup. The workload uses deterministic
 * generated impulses and changes one mix parameter at a time. */
export async function runEdits(
  browser: Browser,
  page: Page,
  template: Project,
  quick: boolean,
  legacy: boolean,
) {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  const count = Number(process.env.MX_STORAGE_EDITS ?? (quick ? 36 : 256))
  assert.ok(Number.isInteger(count) && count >= 8 && count <= 1000)
  const config = {
    tracks: quick ? 16 : 24,
    perTrack: quick ? 48 : 96,
    points: quick ? 128 : 320,
    media: quick ? 4 : 16,
    count,
    header: [...waveHeader({ channels: 1, rate: 48000, frames: 48000, bits: 16 })],
  }
  const stop = browser.browserType().name() === 'chromium' ? await monitor(browser, page, true) : undefined
  try {
    const recorded = await page.evaluate(
      async ({ config, template }) => {
        const store = window.fixture,
          phase = (step: Stage) => (window as Phase).storagePhase?.(step)
        const { count, tracks, perTrack, points, media, header } = config
        const now = () => performance.now()
        const usage = async () => {
          const stats = await navigator.storage?.estimate?.()
          return {
            total: stats?.usage,
            idb: (stats as StorageEstimate & { usageDetails?: { indexedDB?: number } })?.usageDetails
              ?.indexedDB,
          }
        }
        function stats(values: number[]) {
          const sorted = values.slice().sort((a, b) => a - b)
          return {
            p50: sorted[Math.floor(sorted.length * 0.5)],
            p95: sorted[Math.floor(sorted.length * 0.95)],
            p99: sorted[Math.floor(sorted.length * 0.99)],
            max: sorted.at(-1),
          }
        }
        const blocks: number[] = []
        const post = Worker.prototype.postMessage
        Worker.prototype.postMessage = function (
          message: unknown,
          transfer?: Transferable[] | StructuredSerializeOptions,
        ) {
          const at = now()
          if (Array.isArray(transfer)) post.call(this, message, { transfer })
          else post.call(this, message, transfer)
          if ((message as { op?: string })?.op === 'commit') blocks.push(now() - at)
        }
        const assets: Asset[] = [],
          blobs = new Map<string, Blob>()
        for (let i = 0; i < media; i++) {
          const body = new Int16Array(48000)
          for (let j = 0; j < body.length; j += 113) body[j] = 2000 + i * 400
          const file = new Blob([new Uint8Array(header), body])
          const id = await store.hashBlob(file)
          blobs.set(id, file)
          assets.push({
            id,
            name: 'Source ' + i + '.wav',
            channels: 1,
            frames: 48000,
            rate: 48000,
            size: file.size,
            bits: 16,
            codec: 'WAV PCM',
          })
        }
        const first = template.revisions[0]
        const row = first.song.tracks[0],
          original = row.clips[0]
        const song = {
          ...first.song,
          name: 'Dense edit benchmark',
          tracks: Array.from({ length: tracks }, (_, i) => ({
            ...row,
            id: 'track-' + i,
            name: 'Track ' + i,
            clips: Array.from({ length: perTrack }, (_, j) => ({
              ...original,
              kind: 'audio' as const,
              id: 'slice-' + i + '-' + j,
              name: 'Source ' + ((i + j) % media),
              assetId: assets[(i + j) % media].id,
              start: j * 4800,
              length: 4608,
              offset: (j * 83 + i * 5) % 42000,
              speed: 1,
            })),
            automation: [
              {
                param: 'gainDb',
                points: Array.from({ length: points }, (_, j) => ({
                  frame: j * 1000,
                  value: -10 + ((i + j) % 32) / 4,
                  curve: (j % 9) / 10,
                })),
              },
            ],
          })),
        }
        const initial: Revision = { ...first, id: 'root', time: 1700000000000, song }
        let p: Project = {
          ...template,
          id: 'dense-project',
          head: initial.id,
          assets: Object.fromEntries(assets.map((a) => [a.id, a])),
          revisions: [initial],
        }
        const pristine = await usage()
        const bytes = new TextEncoder().encode(JSON.stringify(initial)).length
        await phase('save')
        let start = now()
        await store.saveProject(p, blobs)
        const saveMs = now() - start
        const firstUsage = await usage()
        const samples: number[] = []
        await phase('edits')
        blocks.length = 0
        for (let i = 1; i <= count; i++) {
          const prior = p.revisions.at(-1)!
          const track = (i * 7) % (tracks - 1)
          const updated = prior.song.tracks.slice()
          updated[track] = { ...updated[track], gainDb: -i / 16 }
          const rev: Revision = {
            ...prior,
            id: 'step-' + i,
            time: 1700000000000 + i,
            parent: p.head,
            label: 'Set volume',
            song: { ...prior.song, tracks: updated },
          }
          p = { ...p, head: rev.id, revisions: [...p.revisions, rev] }
          start = now()
          await store.saveProject(p, blobs)
          samples.push(now() - start)
        }
        const editedUsage = await usage()
        const postEdit = stats(blocks)
        blocks.length = 0
        await phase('undo')
        const heads: number[] = []
        const steps = Math.min(8, count)
        for (let i = 0; i < steps * 2; i++) {
          const n = i < steps ? count - 1 - i : count - (2 * steps - 1 - i)
          p = { ...p, head: p.revisions[n].id }
          start = now()
          await store.saveProject(p, blobs)
          heads.push(now() - start)
        }
        if (p.head !== 'step-' + count) throw Error('Incorrect final undo/redo head')
        const postUndo = stats(blocks)
        Worker.prototype.postMessage = post
        const previous = await window.storeRead<{ current: string; previous: string }>('catalog', p.id)
        const last = await window.storeRead<{ text: string }>('generations', previous.previous)
        if (JSON.parse(last.text).head !== 'step-' + (count - 1)) throw Error('Missing previous generation')
        await store.releaseWriter(p.id)
        return {
          bytes,
          saveMs,
          edit: stats(samples),
          firstEight: stats(samples.slice(0, 8)),
          lastEight: stats(samples.slice(-8)),
          undoRedo: stats(heads),
          postEdit,
          postUndo,
          pristine,
          firstUsage,
          editedUsage,
        }
      },
      { config, template },
    )

    // Cold worker. The object graph from the edit loop cannot be reused.
    await page.reload()
    await page.waitForFunction(() => !!window.fixture)
    const settled = await page.evaluate(async (config) => {
      const store = window.fixture,
        phase = (step: Stage) => (window as Phase).storagePhase?.(step)
      const { count, tracks, perTrack, points } = config
      const now = () => performance.now()
      const verify = (p: Project) => {
        if (p.head !== 'step-' + count || p.revisions.length !== count + 1)
          throw Error('Incorrect revision count or head')
        for (let i = 1; i <= count; i++) {
          const r = p.revisions[i],
            prior = p.revisions[i - 1]
          if (r.id !== 'step-' + i || r.parent !== prior.id || r.song.tracks.length !== tracks)
            throw Error('Ancestry changed at ' + i)
          const t = (i * 7) % (tracks - 1)
          const row = r.song.tracks[t]
          if (
            row.gainDb !== -i / 16 ||
            row.clips.length !== perTrack ||
            row.automation[0].points.length !== points
          )
            throw Error('Mix, clips or automation changed at ' + i)
          if (row.clips !== prior.song.tracks[t].clips || row.automation !== prior.song.tracks[t].automation)
            throw Error('Unchanged arrays were expanded at ' + i)
          if (!Object.isFrozen(row.clips)) throw Error('Lost immutability')
        }
      }
      await phase('load')
      let start = now()
      const local = await store.loadProject('dense-project')
      const loadMs = now() - start
      verify(local.project)
      await phase('archive')
      start = now()
      const file = await store.packProject(local.project, local.blobs, true)
      const packMs = now() - start
      const header = new DataView(await file.slice(0, 48).arrayBuffer())
      const version = header.getUint16(8, true)
      const wire = header.getUint32(12, true)
      const body = JSON.parse(await file.slice(48, 48 + wire).text())
      await phase('import')
      start = now()
      const incoming = await store.unpackProject(file)
      const unpackMs = now() - start
      if (version === 2) verify(incoming.project)
      else if (incoming.project.head !== local.project.head) throw Error('V1 import changed')
      await phase('backup')
      start = now()
      const library = await store.backupAll()
      const backupMs = now() - start
      await phase('inventory')
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open('mixelry.studio')
        req.onsuccess = () => resolve(req.result)
        req.onerror = () => reject(req.error)
      })
      const counts = () => ({ rows: 0, bytes: 0, maximum: 0 })
      const rows = { snapshots: counts(), generations: counts(), edits: counts(), bases: counts() }
      const encoder = new TextEncoder()
      try {
        for (const name of ['revisions', 'generations']) {
          await new Promise<void>((resolve, reject) => {
            const tx = db.transaction(name)
            const scan = tx.objectStore(name).openCursor()
            scan.onsuccess = () => {
              const cursor = scan.result
              if (!cursor) return
              const key = String(cursor.primaryKey)
              const bucket =
                name === 'generations'
                  ? rows.generations
                  : key.startsWith('delta1:')
                    ? rows.edits
                    : key.startsWith('base1:')
                      ? rows.bases
                      : rows.snapshots
              const size = encoder.encode(cursor.value.text).length
              bucket.rows++
              bucket.bytes += size
              bucket.maximum = Math.max(bucket.maximum, size)
              cursor.continue()
            }
            tx.oncomplete = () => resolve()
            tx.onabort = () => reject(tx.error)
          })
        }
      } finally {
        db.close()
      }
      await phase('cleanup')
      start = now()
      const detached = await store.previewCleanup()
      const previewMs = now() - start
      const ready = JSON.stringify(detached)
      const cleaned = await store.cleanup()
      const cleanupMs = now() - start - previewMs
      if (JSON.stringify(cleaned) !== ready) throw Error('Cleanup report changed without edits')
      await phase('recheck')
      verify((await store.loadProject('dense-project')).project)
      const prior = await store.previousProject('dense-project')
      if (prior.project.head !== 'step-' + (count - 1)) throw Error('Cleanup removed a previous generation')
      await phase('restore')
      start = now()
      const [copy] = await store.restoreAll(library)
      const restoreMs = now() - start
      await phase('recheck')
      const revived = await store.loadProject(copy.id)
      verify(revived.project)
      for (let i = 0; i <= count; i++)
        if (JSON.stringify(revived.project.revisions[i]) !== JSON.stringify(local.project.revisions[i]))
          throw Error('Backup changed a revision')
      return {
        loadMs,
        packMs,
        unpackMs,
        version,
        wire,
        expanded: body.expanded ?? wire,
        backupMs,
        restoreMs,
        rows,
        logicalBytes: Object.values(rows).reduce((sum, b) => sum + b.bytes, 0),
        detached,
        previewMs,
        cleanupMs,
      }
    }, config)
    assert.deepEqual(errors, [])
    const { tracks, perTrack, points, media } = config
    console.log(
      'Dense autosaves',
      JSON.stringify({
        browser: browser.browserType().name(),
        browserVersion: browser.version(),
        legacy,
        count,
        tracks,
        clips: tracks * perTrack,
        points: tracks * points,
        media,
        ...recorded,
        ...settled,
      }),
    )
  } finally {
    if (stop) console.log('Heap samples', JSON.stringify(await stop()))
  }
}
