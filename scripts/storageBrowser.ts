/** A temporary, loopback-only test server. No harness or fault injection
 * is compiled into the real app. Run with npx tsx scripts/storageBrowser.ts. */
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { resolve } from 'node:path'
import { existsSync, readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { chromium, firefox, webkit, type Browser, type Page } from '@playwright/test'
import { build } from 'vite'
import { audioClip, newProject, newTrack } from '../src/domain'
import type { Asset, Project } from '../src/model'
import { hashBlob } from '../src/storage/hash'
import { runScale } from './storageScale'
import { runHistory } from './storageHistory'
import { runRetained } from './storageRetained'
import { runEdits } from './storageEdits'
import { legacyCompatibility } from './storageCompatibility'
import { manyOriginals } from './storageMany'
import { runMidi } from './storageMidi'
import { runStretch } from './storageStretch'

declare global {
  interface Window {
    fixture: typeof import('../src/storage')
    storeRead: <T>(name: string, key: IDBValidKey) => Promise<T>
    storeWrite: (name: string, key: IDBValidKey, value?: unknown) => Promise<void>
  }
}

const files = new Map<string, string | Uint8Array>()
const legacy = new Map<string, string>()
if (process.argv.includes('--legacy-reader') || process.argv.includes('--compat')) {
  const snapshot = resolve('artifacts/storage-reader-1207/reader.json')
  if (!existsSync(snapshot))
    throw Error('The optional legacy comparison needs the archived pre-change reader. See docs/STORAGE.md.')
  const bytes = readFileSync(snapshot)
  assert.equal(
    createHash('sha256').update(bytes).digest('hex'),
    '7633aa27fc6f82c7aa2b44030b45e7033c4590cb5f3baa5557c92e177139038f',
    'This opt-in comparison requires the exact pre-change fixture reader',
  )
  for (const [path, code] of Object.entries(JSON.parse(bytes.toString('utf8')) as Record<string, string>))
    legacy.set(path, code)
}
const built = await build({
  configFile: false,
  logLevel: 'error',
  base: './',
  worker: { format: 'es' },
  build: {
    write: false,
    target: 'es2022',
    modulePreload: false,
    lib: {
      entry: resolve(
        process.argv.includes('--midi') ? 'scripts/storageMidiEntry.ts' : 'src/storage/index.ts',
      ),
      name: 'storage',
      formats: ['es'],
      fileName: () => 'fixture.js',
    },
  },
})
for (const output of Array.isArray(built) ? built : [built]) {
  if (!('output' in output)) throw new Error('Missing test build')
  for (const file of output.output) files.set(file.fileName, file.type === 'chunk' ? file.code : file.source)
}
// tsx preserves function names through a helper in serialized Playwright callbacks.
const pageHtml =
  '<!doctype html><meta charset="utf-8"><script type="module">import * as store from "./fixture.js"; window.__name=(fn)=>fn; window.fixture=store</script>'
const inject = [
  'const testPut=IDBObjectStore.prototype.put;',
  'IDBObjectStore.prototype.put=function(data,key){',
  process.argv.includes('--midi')
    ? 'if(this.name==="takeChunks"&&key[0]==="midi1.header"&&JSON.parse(data.data).frame===55013)throw new DOMException("Quota failure","QuotaExceededError");'
    : '',
  'if(this.name==="catalog"&&data.name==="Simulated quota")throw new DOMException("Quota failure", "QuotaExceededError");',
  'if(this.name==="catalog"&&data.id==="legacy-dense"&&data.name==="Paused write")throw new DOMException("Quota failure", "QuotaExceededError");',
  'return testPut.call(this,data,key)};',
  'const testAdd=IDBObjectStore.prototype.add;',
  'IDBObjectStore.prototype.add=function(data,key){',
  'if(this.name==="revisions"&&data.text.includes("FaultStage"))data={...data,text:"{}"};',
  'if(this.name==="catalog"&&data.name==="DenyCommit")throw new DOMException("Quota failure","QuotaExceededError");',
  'return testAdd.call(this,data,key)};',
].join('')
const disable =
  'Object.defineProperty(navigator,"storage",{value:undefined}); Object.defineProperty(navigator,"locks",{value:undefined});'
const server = createServer((req, res) => {
  const match = req.url?.match(/^\/((?:legacy-)?(?:native|fallback))\/mixelry\/(.*)$/)
  if (!match) {
    res.writeHead(404).end()
    return
  }
  const [, mode, key] = match
  if (!key) {
    res.writeHead(200, { 'Content-Type': 'text/html' }).end(pageHtml)
    return
  }
  const file = (mode.startsWith('legacy-') ? legacy : files).get(key)
  if (file === undefined) {
    res.writeHead(404).end()
    return
  }
  const prefix =
    req.headers['sec-fetch-dest'] === 'worker' || /worker/.test(key)
      ? (mode.endsWith('fallback') ? disable : '') + inject
      : ''
  res
    .writeHead(200, { 'Content-Type': 'text/javascript', 'Cache-Control': 'no-store' })
    .end(prefix + (typeof file === 'string' ? file : Buffer.from(file).toString()))
})
server.listen(Number(process.env.MX_STORAGE_PORT ?? 0), '127.0.0.1')
await once(server, 'listening')
const root = 'http://127.0.0.1:' + (server.address() as AddressInfo).port

const bytes = new Uint8Array(2 * 1024 ** 2 + 18).fill(25)
const asset: Asset = {
  id: await hashBlob(new Blob([bytes])),
  name: 'Generated.bin',
  size: bytes.length,
  frames: bytes.length / 2,
  rate: 48000,
  channels: 1,
  codec: 'synthetic-pcm',
}
const project = newProject()
const audio = newTrack('audio', 'Input')
audio.clips = [audioClip(asset)]
project.revisions[0].song.tracks = [audio]
project.assets[asset.id] = asset

async function ready(page: Page, fallback: boolean, old = false) {
  if (process.env.STORAGE_DEBUG) {
    page.on('pageerror', (error) => console.error(error))
    page.on('console', (message) => console.log(message.type(), message.text()))
    page.on('requestfailed', (req) => console.error(req.url(), req.failure()))
    page.on('response', (response) => console.log(response.status(), response.url()))
  }
  await page.goto(root + (old ? '/legacy-' : '/') + (fallback ? 'fallback' : 'native') + '/mixelry/')
  if (process.env.STORAGE_DEBUG)
    console.log(await page.evaluate(() => document.body?.innerText + ' ' + !!window.fixture))
  await page.waitForFunction(() => !!window.fixture, null, { timeout: 10_000 })
  await page.evaluate(() => {
    function withStore<T>(name: string, action: (store: IDBObjectStore) => IDBRequest<T>) {
      return new Promise<T>((resolve, reject) => {
        const request = indexedDB.open('mixelry.studio')
        request.onerror = () => reject(request.error)
        request.onsuccess = () => {
          const db = request.result
          const tx = db.transaction(name, 'readwrite')
          const call = action(tx.objectStore(name))
          tx.oncomplete = () => {
            db.close()
            resolve(call.result)
          }
          tx.onabort = () => reject(tx.error)
        }
      })
    }
    window.storeRead = (name, key) => withStore(name, (store) => store.get(key))
    window.storeWrite = async (name, key, value) => {
      if (value === undefined) await withStore(name, (store) => store.delete(key))
      else await withStore(name, (store) => store.put(value, key))
    }
  })
}

async function scenario(browser: Browser, fallback: boolean) {
  const context = await browser.newContext({ serviceWorkers: 'block', viewport: null })
  if (fallback) await context.addInitScript(disable)
  const errors: string[] = []
  context.on('weberror', (e) => errors.push(e.error().message))
  const page = await context.newPage()
  await ready(page, fallback)
  const details = await page.evaluate(
    async ({ project, asset }) => {
      const s = window.fixture
      const file = new Blob([new Uint8Array(asset.size).fill(25)])
      const blobs = new Map([[asset.id, file]])
      const t = performance.now()
      await s.saveProject(project, blobs)
      const save = performance.now() - t
      const mode = (await window.storeRead<{ mode: string }>('media', asset.id)).mode
      const t2 = performance.now()
      const back = await s.loadProject(project.id)
      const load = performance.now() - t2
      const t3 = performance.now()
      const archive = await s.packProject(back.project, back.blobs, true)
      const imported = await s.unpackProject(archive)
      const roundtrip = performance.now() - t3
      return {
        mode,
        save,
        load,
        roundtrip,
        media: await s.hashBlob(imported.blobs.get(asset.id)!),
        head: imported.project.head,
        isolated: crossOriginIsolated,
      }
    },
    { project, asset },
  )
  assert.equal(details.isolated, false)
  assert.equal(details.media, asset.id)
  assert.equal(details.head, project.head)
  if (fallback) assert.equal(details.mode, 'idb')

  const second = await context.newPage()
  await ready(second, fallback)
  assert.equal(await second.evaluate((id) => window.fixture.acquireWriter(id), project.id), false)
  assert.equal(
    await second.evaluate(async (id) => (await window.fixture.loadProject(id)).project.head, project.id),
    project.head,
  )
  const run = await page.evaluate(async (id) => {
    const s = window.fixture
    const { project, blobs } = await s.loadProject(id)
    const first = project.revisions[0]
    const edit = (name: string, key: string): Project => ({
      ...project,
      head: key,
      revisions: [first, { ...first, parent: first.id, id: key, song: { ...first.song, name } }],
    })
    await s.saveProject(edit('Keep this revision', 'good'), blobs)
    let quota = ''
    try {
      await s.saveProject(edit('Simulated quota', 'broken'), blobs)
    } catch (e) {
      quota = (e as Error).name
    }
    const latest = await s.loadProject(id)
    const prior = await s.previousProject(id)
    const journal = await s.pendingSaves(id)
    const pending = journal[0] ? (await s.recoverSave(journal[0])).project.head : null
    const routes = [
      { id: 'pair', channel: 5, channelRight: 2 },
      { id: 'mono', channel: 4 },
    ]
    const multi = await s.beginTake({
      projectId: id,
      trackId: 'pair',
      start: 96000,
      rate: 48000,
      channels: 6,
      name: 'Multi.wav',
      placement: { offset: 11, routes },
    })
    const planes = Array.from(
      { length: 6 },
      (_, index) => new Float32Array([(index + 1) / 8, -(index + 1) / 8]),
    )
    await s.appendTake(multi, 0, planes)
    const takeId = await s.beginTake({
      projectId: id,
      trackId: 'in',
      start: 48000,
      rate: 44100,
      channels: 2,
      name: 'Recovery.wav',
      placement: { offset: 0, routes: [{ id: 'in', channel: 1, channelRight: 0 }] },
    })
    const left = new Float32Array([0, 0.5, 0.25]),
      right = new Float32Array([0.5, 0, -0.25])
    await Promise.all([s.appendTake(takeId, 0, [left, right]), s.appendTake(takeId, 5, [left, right])])
    if (left.length !== 3) throw new Error('Input buffers detached')
    return { latest: latest.project.head, prior: prior.project.head, quota, pending, takeId, multi, routes }
  }, project.id)
  assert.equal(run.quota, 'QuotaExceededError')
  assert.equal(run.latest, 'good')
  assert.equal(run.prior, project.head)
  assert.equal(run.pending, 'broken')
  const bulk = await second.evaluate(
    async ({ project, asset }) => {
      const store = window.fixture
      const source = await store.loadProject(project.id)
      const copy = { ...source.project, id: crypto.randomUUID() }
      await store.saveProject(copy, source.blobs)
      let refusedOpen = false
      try {
        await store.trashProject(copy.id)
      } catch {
        refusedOpen = true
      }
      store.releaseWriter(copy.id)
      await store.trashProject(copy.id)
      const active = await store.recentProjects()
      const trash = await store.trashedProjects()
      await store.restoreProject(copy.id)
      const file = await store.backupAll()
      const lastByte = new Uint8Array(await file.slice(-1).arrayBuffer())
      lastByte[0] ^= 255
      let damaged = false
      try {
        await store.restoreAll(new Blob([file.slice(0, -1), lastByte]))
      } catch {
        damaged = true
      }
      const afterDamage = await store.recentProjects()
      const controller = new AbortController()
      let canceled = ''
      try {
        await store.restoreAll(file, { signal: controller.signal, progress: () => controller.abort() })
      } catch (e) {
        canceled = (e as Error).name
      }
      const afterCancel = await store.recentProjects()
      const imported = await store.restoreAll(file)
      const after = await store.recentProjects()
      const loaded = await store.loadProject(imported[0].id)
      const shared = await store.hashBlob(loaded.blobs.get(asset.id)!)
      // Detached scratch media and failed import staging are the only
      // candidates. A trashed project, journal, take and branch stay live.
      await store.trashProject(copy.id)
      const unused = new Blob([new Uint8Array(2048)])
      await store.relinkMedia({ ...asset, size: unused.size, id: await store.hashBlob(unused) }, unused)
      // In each fault the old file still exists but a graph walk alone
      // could misclassify its UUID or earlier revision as reclaimable.
      async function rejectCleanup(table: string, key: string, bad: unknown, expected: RegExp) {
        const good = await window.storeRead<unknown>(table, key)
        await window.storeWrite(table, key, bad)
        try {
          await store.cleanup()
        } catch (error) {
          if (!expected.test((error as Error).message)) throw error
          return
        } finally {
          await window.storeWrite(table, key, good)
        }
        throw new Error('Cleanup accepted a corrupt ' + table + ' record')
      }
      await rejectCleanup('media', asset.id, undefined, /media link is missing/)
      const address = await window.storeRead<Record<string, unknown>>('media', asset.id)
      await rejectCleanup('media', asset.id, { ...address, unknown: 'extension' }, /unrecognized local media/)
      await rejectCleanup('media', asset.id, { ...address, key: crypto.randomUUID() }, /missing or damaged/)
      const { current } = await window.storeRead<{ current: string }>('catalog', project.id)
      const generation = await window.storeRead<{ text: string }>('generations', current)
      const ref = JSON.parse(generation.text).revisions[0].hash
      await rejectCleanup('revisions', ref, { text: '{}', created: 0 }, /missing or damaged/)
      if ((await store.loadProject(project.id)).project.head !== 'good')
        throw Error('Recovery source damaged during cleanup')
      const planned = await store.previewCleanup().catch((e) => {
        throw new Error('Cleanup preview failed. ' + e, { cause: e })
      })
      const actual = await store.cleanup().catch((e) => {
        throw new Error('Cleanup execution failed. ' + e, { cause: e })
      })
      const clean = await store.previewCleanup()
      if (
        planned.files !== 1 ||
        planned.bytes < unused.size ||
        planned.generations < 2 ||
        JSON.stringify(planned) !== JSON.stringify(actual) ||
        clean.bytes ||
        clean.files ||
        clean.generations
      )
        throw new Error('Incorrect cleanup report ' + JSON.stringify({ planned, actual, clean }))
      await store.restoreProject(copy.id)
      if ((await store.loadProject(copy.id)).project.head !== 'good')
        throw new Error('Trash recovery was deleted')
      if ((await store.recoverSave((await store.pendingSaves(project.id))[0])).project.head !== 'broken')
        throw new Error('Journal recovery was deleted')
      return {
        refusedOpen,
        active: active.length,
        trash: trash[0]?.id === copy.id,
        dedup: file.size < asset.size * 2,
        damaged,
        afterDamage: afterDamage.length,
        canceled,
        afterCancel: afterCancel.length,
        added: imported.length,
        unique: new Set(after.map((p) => p.id)).size,
        shared,
        current: loaded.project.head,
        original: (await store.loadProject(project.id)).project.head,
      }
    },
    { project, asset },
  )
  assert.deepEqual(bulk, {
    refusedOpen: true,
    active: 1,
    trash: true,
    dedup: true,
    damaged: true,
    afterDamage: 2,
    canceled: 'AbortError',
    afterCancel: 2,
    added: 2,
    unique: 4,
    shared: asset.id,
    current: 'good',
    original: 'good',
  })
  if (fallback) await page.evaluate((id) => window.fixture.releaseWriter(id), project.id)
  await page.close() // native lock and pending take are abandoned
  const recovery = await second.evaluate(
    async ({ project, run, asset }) => {
      const s = window.fixture
      const pending = (await s.pendingTakes(project.id)).find((row) => row.id === run.takeId)!
      function floats(wav: DataView, rate: number, channels: number, frames: number) {
        let data = -1,
          format = false
        if (
          wav.getUint32(0) !== 0x52494646 ||
          wav.getUint32(4, true) + 8 !== wav.byteLength ||
          wav.getUint32(8) !== 0x57415645
        )
          throw Error('Invalid RIFF bounds')
        for (let at = 12; at < wav.byteLength;) {
          const tag = wav.getUint32(at),
            bytes = wav.getUint32(at + 4, true)
          at += 8
          if (at + bytes + (bytes & 1) > wav.byteLength) throw Error('Truncated dry WAV')
          if (tag === 0x666d7420) {
            const extensible = wav.getUint16(at, true) === 0xfffe
            if (
              wav.getUint16(at + 2, true) !== channels ||
              wav.getUint32(at + 4, true) !== rate ||
              wav.getUint16(at + 14, true) !== 32 ||
              (extensible
                ? bytes < 40 || wav.getUint32(at + 24, true) !== 3
                : channels > 2 || wav.getUint16(at, true) !== 3)
            )
              throw Error('Incorrect recovered sample layout')
            format = true
          }
          if (tag === 0x64617461) {
            if (data >= 0 || bytes !== channels * frames * 4) throw Error('Incorrect recovered frame count')
            data = at
          }
          at += bytes + (bytes & 1)
        }
        if (!format || data < 0) throw Error('Missing dry recording format or data')
        return data
      }
      const multi = await s.finalizeTake(run.multi)
      if (
        multi.info.placement?.offset !== 11 ||
        JSON.stringify(multi.info.placement.routes) !== JSON.stringify(run.routes)
      )
        throw Error('Lost original multichannel routing after writer closure')
      const wide = new DataView(await multi.blob.arrayBuffer())
      const base = floats(wide, 48000, 6, 2)
      for (let i = 0; i < 12; i++) {
        if (wide.getFloat32(base + 4 * i, true) !== ((i < 6 ? 1 : -1) * ((i % 6) + 1)) / 8)
          throw Error('Native recording channels reordered')
      }
      const { info, pcm } = await s.recoverTake(run.takeId)
      if (info.placement?.routes[0].channel !== 1 || info.placement.routes[0].channelRight !== 0)
        throw Error('The recovered take lost its stereo channel order.')
      const { info: result, blob } = await s.finalizeTake(run.takeId)
      const wav = new DataView(await blob.arrayBuffer())
      const offset = floats(wav, 44100, 2, 8)
      if (result.gaps !== 2) throw new Error('Unexpected final take gap count')
      for (let frame = 0; frame < 8; frame++) {
        for (let channel = 0; channel < 2; channel++) {
          if (wav.getFloat32(offset + frame * 8 + channel * 4, true) !== pcm.channels[channel][frame])
            throw new Error('Recovered WAV changed recorded samples or gap alignment')
        }
      }
      const packet = (offset: number, values: number[]) => ({
        offset,
        channels: [Float32Array.from(values), Float32Array.from(values.map((v) => -v))],
      })
      const live = await s.finalizeTake(run.takeId, {
        frames: 12,
        blocks: [packet(3, [0.75, -0.75]), packet(5, [1, 1, 1]), packet(8, [0.375, -0.375])],
      })
      // The packet at frame 5 became durable while the transport drained.
      // Keep its authoritative bytes once, merge the pending suffix, then
      // leave exactly two trailing missing frames at their true position.
      const merged = new DataView(await live.blob.arrayBuffer())
      const start = floats(merged, 44100, 2, 12)
      const expected = [0, 0.5, 0.25, 0.75, -0.75, 0, 0.5, 0.25, 0.375, -0.375, 0, 0]
      if (
        live.info.frames !== 12 ||
        live.info.gaps !== 2 ||
        expected.some((value, frame) => merged.getFloat32(start + 8 * frame, true) !== value)
      )
        throw new Error('Pending capture blocks were duplicated or dropped')
      if ((await s.pendingTakes(project.id)).find((row) => row.id === run.takeId)?.frames !== 8)
        throw new Error('The dry journal was modified during recovery')
      if (!(await s.acquireWriter(project.id))) throw new Error('Failed to reclaim writer')
      await s.discardTake(run.takeId)
      await s.discardTake(run.multi)
      const count = (await s.pendingTakes(project.id)).length
      const address = await window.storeRead<{ mode: string; key: string }>('media', asset.id)
      if (address.mode === 'opfs') {
        const root = await navigator.storage.getDirectory()
        const media = await (await root.getDirectoryHandle('mixelry')).getDirectoryHandle('media')
        await media.removeEntry(address.key)
      } else await window.storeWrite('parts', [address.key, 0])
      let mediaLost = false,
        wrongFile = false,
        badManifest = false
      try {
        await s.loadProject(project.id)
      } catch {
        mediaLost = true
      }
      const { missing } = await s.loadWithMissing(project.id)
      try {
        await s.relinkMedia(asset, new Blob([new Uint8Array(asset.size)]))
      } catch {
        wrongFile = true
      }
      await s.relinkMedia(asset, new Blob([new Uint8Array(asset.size).fill(25)]))
      const back = (await s.loadProject(project.id)).project.head
      const { current } = await window.storeRead<{ current: string }>('catalog', project.id)
      await window.storeWrite('generations', current, { text: '{}', created: 1 })
      try {
        await s.loadProject(project.id)
      } catch {
        badManifest = true
      }
      let refused = false
      try {
        await s.cleanup()
      } catch {
        refused = true
      }
      if (!refused) throw new Error('Cleanup should stop on a corrupt live manifest')
      const prior = (await s.previousProject(project.id)).project.head
      return {
        start: pending.start,
        rate: pcm.rate,
        left: Array.from(pcm.channels[0]),
        right: Array.from(pcm.channels[1]),
        gaps: info.gaps,
        count,
        mediaLost,
        missing,
        wrongFile,
        back,
        badManifest,
        prior,
      }
    },
    { project, run, asset },
  )
  assert.deepEqual(recovery, {
    start: 48000,
    rate: 44100,
    left: [0, 0.5, 0.25, 0, 0, 0, 0.5, 0.25],
    right: [0.5, 0, -0.25, 0, 0, 0.5, 0, -0.25],
    gaps: 2,
    count: 0,
    mediaLost: true,
    missing: [asset.id],
    wrongFile: true,
    back: 'good',
    badManifest: true,
    prior: project.head,
  })
  assert.deepEqual(errors, [])
  await context.close()
  console.log(browser.browserType().name(), browser.version(), fallback ? 'fallback' : 'native', details)
}

try {
  const options = process.argv.slice(2)
  const selected = options.filter((option) => !option.startsWith('--'))
  for (const driver of [chromium, firefox, webkit]) {
    if (selected.length ? !selected.includes(driver.name()) : driver !== chromium) continue
    const browser = await driver.launch({
      headless: true,
      executablePath: process.env['STORAGE_' + driver.name().toUpperCase()],
      args: driver === chromium ? ['--disable-gpu', '--disable-features=WebGPU'] : [],
    })
    try {
      if (options.includes('--stretch')) {
        const page = await browser.newPage({ serviceWorkers: 'block' })
        const fallback = options.includes('--fallback')
        const errors: string[] = []
        page.on('pageerror', (e) => errors.push(e.message))
        if (fallback) await page.addInitScript(disable)
        await ready(page, fallback)
        await runStretch(page, fallback)
        assert.deepEqual(errors, [])
      } else if (options.includes('--midi')) {
        for (const fallback of [false, true]) {
          const context = await browser.newContext({ serviceWorkers: 'block' })
          if (fallback) await context.addInitScript(disable)
          const errors: string[] = []
          context.on('weberror', (e) => errors.push(e.error().message))
          const first = await context.newPage(),
            second = await context.newPage()
          await ready(first, fallback)
          await ready(second, fallback)
          await runMidi(first, second, fallback)
          assert.deepEqual(errors, [])
          await context.close()
        }
      } else if (options.includes('--many-assets')) {
        const page = await browser.newPage({ serviceWorkers: 'block' })
        const fallback = options.includes('--fallback')
        if (fallback) await page.addInitScript(disable)
        await ready(page, fallback)
        await manyOriginals(page, project)
      } else if (options.includes('--compat')) {
        const fallback = options.includes('--fallback')
        const context = await browser.newContext({ serviceWorkers: 'block' })
        if (fallback) await context.addInitScript(disable)
        const errors: string[] = []
        context.on('weberror', (event) => errors.push(event.error().message))
        const first = await context.newPage(),
          second = await context.newPage()
        await ready(first, fallback, true)
        await ready(second, fallback)
        await legacyCompatibility(first, second, project, fallback)
        assert.deepEqual(errors, [])
        await context.close()
      } else if (options.includes('--edits') || options.includes('--quick-edits')) {
        const fallback = options.includes('--fallback'),
          old = options.includes('--legacy-reader')
        const page = await browser.newPage({ serviceWorkers: 'block' })
        if (fallback) await page.addInitScript(disable)
        await ready(page, fallback, old)
        await runEdits(browser, page, project, options.includes('--quick-edits'), old)
      } else if (options.includes('--search')) {
        for (const fallback of [false, true]) {
          const context = await browser.newContext({ serviceWorkers: 'block', viewport: null })
          if (fallback) await context.addInitScript(disable)
          const errors: string[] = []
          context.on('weberror', (event) => errors.push(event.error().message))
          const first = await context.newPage(),
            second = await context.newPage()
          await ready(first, fallback)
          await ready(second, fallback)
          await runRetained(first, second, project, fallback)
          assert.deepEqual(errors, [])
          await context.close()
        }
      } else if (options.includes('--history') || options.includes('--quick-history')) {
        const page = await browser.newPage({ serviceWorkers: 'block' })
        await ready(page, false)
        await runHistory(browser, page, project, options.includes('--quick-history'))
      } else if (options.includes('--scale') || options.includes('--quick-scale')) {
        if (driver !== chromium) throw new Error('The sampled scale workload uses Chromium CDP.')
        const page = await browser.newPage({ serviceWorkers: 'block' })
        await ready(page, false)
        await runScale(browser, page, project, options.includes('--quick-scale'))
      } else {
        await scenario(browser, false)
        await scenario(browser, true)
      }
    } finally {
      await browser.close()
    }
  }
} finally {
  server.close()
}
