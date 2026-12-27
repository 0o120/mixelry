import { test, expect, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import AxeBuilder from '@axe-core/playwright'
import { watch } from './support'
import { signalFile, wave } from './signals'
import { audioClip, commit, head, newProject, newTrack, songTemplate } from '../../src/domain'
import { hashBlob, packProject, unpackProject } from '../../src/storage'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const panel = (page: Page) => page.getByRole('dialog', { name: 'Projects' })
const action = (page: Page, name: string) => panel(page).getByRole('button', { name, exact: true })
const title = (page: Page) => page.getByLabel('Project name', { exact: true })
const saved = (page: Page) => expect(page.locator('.save-status')).toHaveText('Saved in this browser')
const source = (page: Page) => page.locator('input[aria-label="Choose audio or project files"]')
const ready = (page: Page) => expect(page.locator('.busy')).toHaveCount(0)
const menu = async (page: Page) => {
  await button(page, 'Project menu').click()
  await expect(panel(page)).toBeVisible()
}

async function rename(page: Page, name: string) {
  await title(page).fill(name)
  await title(page).press('Enter')
  await expect(title(page)).toHaveValue(name)
}

async function start(page: Page, name: string, media = false) {
  await page.goto('./')
  await ready(page)
  await rename(page, name)
  await saved(page)
  if (media) {
    await source(page).setInputFiles(signalFile('Drift check.wav'))
    await expect(page.locator('.clip')).toHaveCount(1)
    await saved(page)
  }
}

test('browser library supports save as copy, reversible trash, full backup and batch restore', async ({
  page,
}, info) => {
  const errors = watch(page)
  await start(page, 'Anchor', true)
  await menu(page)
  await action(page, 'Save as copy').click()
  await expect(title(page)).toHaveValue('Anchor copy')
  await saved(page)
  await rename(page, 'Second')
  await saved(page)
  await menu(page)
  await expect(panel(page).locator('.project-row')).toHaveCount(2)
  const search = page.getByLabel('Search projects', { exact: true })
  await search.fill('anchor')
  await expect(panel(page).locator('.project-row')).toHaveCount(1)
  await search.fill('')
  await page.getByLabel('Sort projects').selectOption('name')
  await expect(panel(page).locator('.project-row').first()).toContainText('Anchor')
  await page.screenshot({ path: 'artifacts/storage-' + info.project.name + '-projects.png' })
  await action(page, 'Move Anchor to trash').click()
  await expect(panel(page)).toContainText('moved to Trash')
  await action(page, 'Trash').click()
  await action(page, 'Restore Anchor').click()
  await expect(panel(page)).toContainText('was restored')
  await action(page, 'Backups').click()
  const download = page.waitForEvent('download')
  await action(page, 'Back up all projects').click()
  const file = await download
  expect(file.suggestedFilename()).toMatch(/\.mixelry-backup$/)
  const bytes = readFileSync(await file.path())
  expect(bytes.toString('ascii', 0, 7)).toBe('MIXBACK')
  expect(JSON.parse(bytes.toString('utf8', 48, 48 + bytes.readUInt32LE(12))).projects).toHaveLength(2)
  expect(bytes.length).toBeLessThan(2 * readFileSync(signalFile('Drift check.wav')).length)
  const restored = { name: 'Generated.mixelry-backup', mimeType: 'application/octet-stream', buffer: bytes }
  await ready(page)
  await menu(page)
  await action(page, 'Backups').click()
  const chooser = page.waitForEvent('filechooser')
  await action(page, 'Restore library backup').click()
  await (await chooser).setFiles(restored)
  await expect(panel(page)).toContainText('Restored 2 projects as new copies.')
  await expect(panel(page).locator('.project-row')).toHaveCount(4)
  await button(page, 'Close').click()
  await expect(title(page)).toHaveValue('Second')
  await expect(page.locator('.clip')).toHaveCount(1)
  const bad = Buffer.from(bytes)
  bad[bad.length - 1] ^= 255
  await source(page).setInputFiles({ ...restored, buffer: bad })
  await expect(page.getByRole('alert')).toContainText('checksum mismatch')
  await button(page, 'Dismiss').click()
  await menu(page)
  await expect(panel(page).locator('.project-row')).toHaveCount(4)
  await action(page, 'Storage').click()
  await action(page, 'Review storage cleanup').click()
  await action(page, 'Clean unused data').click()
  await expect(panel(page)).toContainText('of unused data.')
  await button(page, 'Close').click()
  await page.reload()
  await ready(page)
  await expect(title(page)).toHaveValue('Second')
  await expect(page.locator('.clip')).toHaveCount(1)
  expect(errors).toEqual([])
})

test('a project can reopen while the previous tab is releasing its writer lock', async ({ page }) => {
  const errors = watch(page)
  await start(page, 'Closing writer')
  test.skip(!(await page.evaluate(() => !!navigator.locks?.request)), 'Web Locks unavailable')
  await page.addInitScript(() => {
    const locks = navigator.locks
    // Keep the native wrapper alive until boot reaches the project read.
    // WebKit may otherwise discard its per-instance test hook after init.
    Object.defineProperty(window, 'testWriterLocks', { value: locks })
    const request = locks.request.bind(locks)
    let held = false
    Object.defineProperty(locks, 'request', {
      value: (name: string, ...args: unknown[]) => {
        if (held || !name.startsWith('mixelry.writer.')) return Reflect.apply(request, locks, [name, ...args])
        held = true
        // An outgoing page can still hold its native lock when the new
        // document asks for it. Exercise the real browser queue in order.
        return new Promise((resolve, reject) => {
          void request(name, async () => {
            document.documentElement.dataset.writerOverlap = 'held'
            Reflect.apply(request, locks, [name, ...args]).then(resolve, reject)
            await new Promise((release) => setTimeout(release, 85))
            document.documentElement.dataset.writerOverlap = 'released'
          }).catch(reject)
        })
      },
    })
  })
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-writer-overlap', 'released')
  await saved(page)
  await expect(title(page)).toHaveValue('Closing writer')
  await rename(page, 'After handover')
  await saved(page)
  await page.reload()
  await saved(page)
  await expect(title(page)).toHaveValue('After handover')
  expect(errors).toEqual([])
})

test('a second tab is read-only until the original writer closes', async ({ page, context }) => {
  const errors = watch(page)
  await start(page, 'Session A')
  const another = await context.newPage()
  const secondErrors = watch(another)
  await another.goto('./')
  await expect(another.locator('.save-status')).toHaveText('Read-only · open elsewhere')
  await rename(page, 'Session B')
  await saved(page)
  await expect(title(another)).toHaveValue('Session A')
  await page.close()
  await menu(another)
  await action(another, 'Reopen to edit').click()
  await saved(another)
  await expect(title(another)).toHaveValue('Session B')
  await rename(another, 'Reopened')
  await saved(another)
  await menu(another)
  await action(another, 'Recover previous save').click()
  await expect(title(another)).toHaveValue('Session B')
  await saved(another)
  await menu(another)
  await expect(panel(another).locator('.project-row')).toHaveCount(2)
  expect([...errors, ...secondErrors]).toEqual([])
})

test('compact history opens as a new session, edits independently, survives reload and exports both layouts', async ({
  page,
}) => {
  const errors = watch(page)
  await start(page, 'Keep original')
  const counts = process.env.MX_STORAGE_LONG_HISTORY === '1' ? 121 : 36
  const signal = new Blob([new Uint8Array(wave(48000, 1, 408, 1))], { type: 'audio/wav' })
  const key = await hashBlob(signal)
  const asset = {
    name: 'Impulse.wav',
    codec: 'WAV PCM',
    rate: 48000,
    frames: 48000,
    channels: 1,
    bits: 16,
    size: signal.size,
    id: key,
  }
  const song = songTemplate('Shared session')
  const track = newTrack('audio', 'Impulse')
  track.clips = [audioClip(asset)]
  song.tracks = [track]
  Object.assign(song, {
    extension: { opaque: 'a'.repeat(counts > 100 ? 580000 : 290000), unknown: [1, true, { id: 'extra' }] },
  })
  let doc = newProject(song)
  doc.assets[key] = asset
  for (let i = 1; i < counts; i++) {
    const prior = head(doc).song
    const fork = i === 20
    const base = fork ? { ...doc, head: doc.revisions[6].id } : doc
    doc = commit(
      base,
      { ...prior, tracks: [{ ...track, gainDb: -i * 0.05 }] },
      'Edit ' + i,
      fork ? { branch: 'Second', snapshot: 'Fork' } : {},
    )
  }
  const bytes = Buffer.from(await (await packProject(doc, new Map([[key, signal]]), true)).arrayBuffer())
  expect(bytes.readUInt16LE(8)).toBe(2)
  await source(page).setInputFiles({ name: 'Long.mixelry', mimeType: 'application/x-mixelry', buffer: bytes })
  await expect(title(page)).toHaveValue('Shared session', { timeout: 30000 })
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser', { timeout: 30000 })
  await button(page, 'Mute Impulse').click()
  await saved(page)
  await page.reload()
  await expect(button(page, 'Mute Impulse')).toHaveAttribute('aria-pressed', 'true', { timeout: 30000 })
  await button(page, 'Undo').click()
  await expect(button(page, 'Mute Impulse')).toHaveAttribute('aria-pressed', 'false')
  await button(page, 'Redo').click()
  await saved(page)
  async function portable(full: boolean) {
    await button(page, 'Save portable project').click()
    const event = page.waitForEvent('download')
    await button(page, full ? 'Download full history' : 'Download current revision only').click()
    const file = readFileSync(await (await event).path())
    expect(file.readUInt16LE(8)).toBe(full ? 2 : 1)
    return unpackProject(new Blob([new Uint8Array(file)]))
  }
  const copy = await portable(true)
  expect(copy.project.id).not.toBe(doc.id)
  expect(copy.project.revisions).toHaveLength(counts + 1)
  expect(copy.project.revisions[20].parent).toBe(doc.revisions[6].id)
  expect(head(copy.project).song.tracks[0].muted).toBe(true)
  expect(copy.project.revisions[0].song.tracks[0].muted).toBe(false)
  for (let i = 0; i < counts; i++)
    expect(JSON.stringify(copy.project.revisions[i]) === JSON.stringify(doc.revisions[i])).toBe(true)
  expect(await hashBlob(copy.blobs.get(key)!)).toBe(key)
  const current = await portable(false)
  expect(current.project.revisions).toHaveLength(1)
  expect(head(current.project)).toEqual({ ...head(copy.project), parent: null })
  const damaged = Buffer.from(bytes)
  damaged[60] ^= 1
  await source(page).setInputFiles({
    name: 'Damaged.mixelry',
    mimeType: 'application/x-mixelry',
    buffer: damaged,
  })
  await expect(page.getByRole('alert')).toContainText('checksum mismatch')
  await button(page, 'Dismiss').click()
  await expect(title(page)).toHaveValue('Shared session')
  await menu(page)
  await expect(panel(page).locator('.project-row')).toHaveCount(2)
  expect(errors).toEqual([])
})

test('missing originals stay recoverable through read-only preview, a rejected match and renamed relink', async ({
  page,
}) => {
  const errors = watch(page)
  await start(page, 'Missing source', true)
  // Fault injection touches only this fresh browser context's generated media.
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('mixelry.studio')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    const row = await new Promise<{ key: string; mode: string }>((resolve, reject) => {
      const request = db.transaction('media').objectStore('media').getAll()
      request.onsuccess = () => resolve(request.result[0])
      request.onerror = () => reject(request.error)
    })
    if (row.mode === 'opfs') {
      const root = await navigator.storage.getDirectory()
      const media = await (await root.getDirectoryHandle('mixelry')).getDirectoryHandle('media')
      await media.removeEntry(row.key)
    } else
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('parts', 'readwrite')
        tx.objectStore('parts').delete([row.key, 0])
        tx.oncomplete = () => resolve()
        tx.onabort = () => reject(tx.error)
      })
    db.close()
  })
  await page.reload()
  await expect(panel(page)).toContainText('Missing media · Missing source')
  await action(page, 'Search this browser').click()
  await expect(panel(page)).toContainText('No verified original found in this browser.')
  await action(page, 'Open with missing clips').click()
  await expect(page.locator('.save-status')).toHaveText('Missing media · read-only')
  await expect(page.locator('.clip')).toContainText('Missing')
  await button(page, 'Export').click()
  await expect(panel(page)).toBeVisible()
  const locate = async (buffer: Buffer) => {
    const pick = page.waitForEvent('filechooser')
    await action(page, 'Locate original files').click()
    await (await pick).setFiles({ name: 'Renamed.wav', mimeType: 'audio/wav', buffer })
  }
  await locate(wave(44100, 4, 7))
  await expect(panel(page)).toContainText('No exact match')
  await locate(readFileSync(signalFile('Drift check.wav')))
  await saved(page)
  await expect(page.locator('.clip')).not.toContainText('Missing')
  await page.reload()
  await saved(page)
  await expect(page.locator('.clip')).toHaveCount(1)
  expect(errors).toEqual([])
})

test('explicit browser search relinks an exact detached original without copying bytes or changing history', async ({
  page,
}) => {
  const errors = watch(page)
  await start(page, 'Detached original', true)
  const lookup = (detach = false) =>
    page.evaluate(async (detach) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const open = indexedDB.open('mixelry.studio')
        open.onsuccess = () => resolve(open.result)
        open.onerror = () => reject(open.error)
      })
      try {
        return await new Promise<{ generation: string; address: string; id: string }>((resolve, reject) => {
          const tx = db.transaction(['catalog', 'media'], 'readwrite')
          const catalog = tx.objectStore('catalog').getAll()
          const media = tx.objectStore('media')
          const entries = media.getAll()
          entries.onsuccess = () => {
            if (detach) media.delete(entries.result[0].id)
          }
          tx.oncomplete = () =>
            resolve({
              generation: catalog.result[0]?.current,
              address: entries.result[0]?.key,
              id: entries.result[0]?.id,
            })
          tx.onabort = () => reject(tx.error)
        })
      } finally {
        db.close()
      }
    }, detach)
  const before = await lookup(true)
  expect(before.id).toMatch(/^[a-f0-9]{64}$/)
  await page.reload()
  await expect(panel(page)).toContainText('Missing media · Detached original')
  expect((await lookup()).address).toBeUndefined()
  await action(page, 'Search this browser').click()
  await expect(title(page)).toHaveValue('Detached original', { timeout: 20000 })
  await saved(page)
  await expect(page.locator('.clip')).toHaveCount(1)
  expect(await lookup()).toEqual(before)
  await page.reload()
  await saved(page)
  await expect(panel(page)).toHaveCount(0)
  await expect(page.locator('.clip')).not.toContainText('Missing')
  expect(errors).toEqual([])
})

/** Alter only the generated project in this test's isolated context. */
async function disturbOriginals(page: Page, kind: 'shape' | 'partial') {
  await page.evaluate(async (kind) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('mixelry.studio')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    function read<T>(store: string, key?: string) {
      return new Promise<T>((resolve, reject) => {
        const table = db.transaction(store).objectStore(store)
        const request = key ? table.get(key) : table.getAll()
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
    }
    try {
      const [catalog] = await read<{ id: string; current: string }[]>('catalog')
      const sealed = await read<{ text: string; created: number }>('generations', catalog.current)
      const doc = JSON.parse(sealed.text)
      const addresses = await read<{ id: string; key: string; mode: string }[]>('media')
      const second = addresses.find((a) => doc.assets[a.id].name === 'Pulse stereo.wav')
      if (kind === 'shape') {
        // The bytes match the requested digest, but disagree with the
        // dimension claim in an otherwise valid checked generation.
        doc.assets[addresses[0].id].frames++
        sealed.text = JSON.stringify(doc)
        const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(sealed.text))
        catalog.current = Array.from(new Uint8Array(hash), (v) => v.toString(16).padStart(2, '0')).join('')
      } else if (!second) throw Error('Expected second fixture')
      else if (second.mode === 'opfs') {
        const root = await navigator.storage.getDirectory()
        const media = await (await root.getDirectoryHandle('mixelry')).getDirectoryHandle('media')
        await media.removeEntry(second.key)
      }
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(['catalog', 'media', 'generations', 'parts'], 'readwrite')
        for (const row of addresses) tx.objectStore('media').delete(row.id)
        if (kind === 'shape') {
          tx.objectStore('generations').put(sealed, catalog.current)
          tx.objectStore('catalog').put(catalog, catalog.id)
        } else if (second?.mode === 'idb') tx.objectStore('parts').delete([second.key, 0])
        tx.oncomplete = () => resolve()
        tx.onabort = () => reject(tx.error)
      })
    } finally {
      db.close()
    }
  }, kind)
}

test('browser search refuses a real checksum match when decoded source dimensions disagree', async ({
  page,
}) => {
  const errors = watch(page)
  await start(page, 'Wrong shape', true)
  await disturbOriginals(page, 'shape')
  await page.reload()
  await expect(panel(page)).toContainText('Missing media · Wrong shape')
  await action(page, 'Search this browser').click()
  await expect(panel(page)).toContainText('Decoded source differs')
  await expect(panel(page)).toContainText('Existing links are unchanged.')
  await page.reload()
  await expect(panel(page)).toContainText('Missing media · Wrong shape')
  expect(errors).toEqual([])
})

test('partial browser search keeps remaining sources listed for ordinary file relink', async ({
  page,
}, info) => {
  const errors = watch(page)
  await start(page, 'Partially available', true)
  await source(page).setInputFiles(signalFile('Pulse stereo.wav'))
  await expect(page.locator('.clip')).toHaveCount(2)
  await saved(page)
  await disturbOriginals(page, 'partial')
  await page.reload()
  const lost = panel(page).locator('.project-relink .project-row')
  await expect(lost).toHaveCount(2)
  await action(page, 'Search this browser').click()
  await expect(panel(page)).toContainText('Relinked 1 original in this browser.')
  await expect(lost).toHaveCount(1)
  await expect(lost).toContainText('Pulse stereo.wav')
  await page.screenshot({ path: 'artifacts/storage-' + info.project.name + '-browser-search.png' })
  const choose = page.waitForEvent('filechooser')
  await action(page, 'Locate original files').click()
  await (await choose).setFiles(signalFile('Pulse stereo.wav'))
  await expect(title(page)).toHaveValue('Partially available')
  await saved(page)
  await page.reload()
  await expect(page.locator('.clip')).toHaveCount(2)
  await saved(page)
  expect(errors).toEqual([])
})

test('an aborted catalog write keeps prior state and offers the staged save as a new copy', async ({
  page,
}) => {
  const errors = watch(page)
  await page.route('**/assets/worker-*.js', async (route) => {
    const response = await route.fetch()
    const fault =
      'const testPut=IDBObjectStore.prototype.put; IDBObjectStore.prototype.put=function(v,k){if(this.name==="catalog" && v.name==="Interrupted") throw new DOMException("Simulated","QuotaExceededError");return testPut.call(this,v,k)};'
    await route.fulfill({ response, body: fault + (await response.text()) })
  })
  await start(page, 'Published')
  await rename(page, 'Interrupted')
  await expect(page.getByRole('alert')).toContainText('Browser storage is full')
  await expect(page.locator('.save-status')).toHaveText('Unsaved changes')
  await page.unrouteAll()
  await page.reload()
  await saved(page)
  await expect(title(page)).toHaveValue('Published')
  await ready(page)
  await expect(panel(page)).toBeVisible()
  await expect(panel(page)).toContainText('The last save was interrupted')
  await expect(panel(page)).toContainText('Interrupted saves')
  await action(page, 'Recover save of Interrupted').click()
  await expect(title(page)).toHaveValue('Interrupted')
  await saved(page)
  await expect(page.locator('.toast')).toContainText('Interrupted save recovered as a copy.')
  await menu(page)
  await expect(panel(page).locator('.project-row')).toHaveCount(2)
  await expect(panel(page).locator('.project-row').filter({ hasText: 'Published' })).toHaveCount(1)
  await expect(panel(page).locator('.project-row').filter({ hasText: 'Interrupted' })).toHaveCount(1)
  await action(page, 'Recovery').click()
  await expect(panel(page)).not.toContainText('Interrupted saves')
  expect(errors).toEqual([])
})

test('a closed recording tab leaves durable packets for UI recovery with a dry download', async ({
  page,
  context,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'Generated input uses the Chromium fake audio device.')
  const errors = watch(page)
  await context.grantPermissions(['microphone'])
  await start(page, 'Interrupted take')
  await button(page, 'Add audio track').click()
  await saved(page)
  await button(page, 'Record').first().click()
  await expect(page.locator('#transport-state')).toHaveText('Recording')
  await expect.poll(() => page.locator('#clock').textContent()).toMatch(/^00:0[2-9]/)
  await page.close({ runBeforeUnload: false })
  const recovered = await context.newPage()
  const newErrors = watch(recovered)
  await recovered.goto('./')
  await saved(recovered)
  await expect(button(recovered, 'Recovery available')).toBeVisible()
  await menu(recovered)
  await action(recovered, 'Recovery').click()
  const download = recovered.waitForEvent('download')
  await panel(recovered)
    .getByRole('button', { name: /^Download dry WAV of Take/ })
    .click()
  const file = readFileSync(await (await download).path())
  expect(file.toString('ascii', 0, 4)).toBe('RIFF')
  expect(file.readUInt16LE(20)).toBe(3)
  expect(file.byteLength).toBeGreaterThan(48000 * 4)
  expect(
    new Float32Array(file.buffer, file.byteOffset + 56, (file.byteLength - 56) / 4).some(
      (x) => Math.abs(x) > 0.02,
    ),
  ).toBeTruthy()
  await ready(recovered)
  await menu(recovered)
  await action(recovered, 'Recovery').click()
  await panel(recovered)
    .getByRole('button', { name: /^Recover Take/ })
    .click()
  await expect(recovered.locator('.clip')).toHaveCount(1)
  await saved(recovered)
  await expect(button(recovered, 'Recovery available')).toHaveCount(0)
  await recovered.reload()
  await saved(recovered)
  await expect(recovered.locator('.clip')).toHaveCount(1)
  expect([...errors, ...newErrors]).toEqual([])
})

test('explicit offline cache survives disconnection and removal preserves saved media', async ({
  page,
  context,
}) => {
  const errors = watch(page)
  await context.addInitScript(() => {
    Object.defineProperty(navigator.storage, 'persist', { value: async () => false })
    Object.defineProperty(navigator.storage, 'persisted', { value: async () => false })
  })
  await start(page, 'Offline project', true)
  expect(await page.evaluate(() => navigator.serviceWorker.controller === null)).toBeTruthy()
  await menu(page)
  await action(page, 'Storage').click()
  await action(page, 'Request persistent storage').click()
  await expect(panel(page)).toContainText('declined persistence')
  await action(page, 'Enable offline studio').click()
  await expect(panel(page)).toContainText('Ready offline', { timeout: 30_000 })
  await button(page, 'Close').click()
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true))
  await context.setOffline(true)
  try {
    const response = await page.reload()
    expect(response?.fromServiceWorker()).toBeTruthy()
    await saved(page)
    await expect(page.locator('.clip')).toHaveCount(1)
  } finally {
    await context.setOffline(false)
  }
  await menu(page)
  await action(page, 'Storage').click()
  await action(page, 'Remove offline studio').click()
  await action(page, 'Remove offline files').click()
  await expect(panel(page)).toContainText('Offline files removed')
  await button(page, 'Close').click()
  await page.reload()
  await saved(page)
  await expect(page.locator('.clip')).toHaveCount(1)
  expect(errors).toEqual([])
})

test('project actions stay reachable by keyboard on a compact display', async ({ page }, info) => {
  const errors = watch(page)
  await start(page, 'Compact project browser')
  await menu(page)
  const report = await new AxeBuilder({ page })
    .include('dialog[open]')
    .withTags(['wcag2a', 'wcag2aa'])
    .analyze()
  expect(report.violations.map((row) => [row.id, row.nodes.map((node) => node.target)])).toEqual([])
  await page.setViewportSize({ width: 390, height: 780 })
  for (const section of ['Recent projects', 'Recovery', 'Backups', 'Storage', 'Trash']) {
    const select = action(page, section)
    await select.focus()
    await page.keyboard.press('Enter')
    await expect(select).toHaveAttribute('aria-pressed', 'true')
    expect(
      await panel(page)
        .locator('.dialog-content')
        .evaluate((el) => el.scrollWidth - el.clientWidth),
    ).toBeLessThanOrEqual(1)
    if (section === 'Storage')
      await page.screenshot({ path: 'artifacts/storage-' + info.project.name + '-compact.png' })
  }
  await page.keyboard.press('Escape')
  await expect(panel(page)).toHaveCount(0)
  expect(errors).toEqual([])
})
if (process.env.MX_STORAGE_LONG_CAPTURE === '1') {
  test('streamed recording retains its final worklet packets after a late storage fault', async ({
    page,
    context,
    browserName,
  }) => {
    test.skip(browserName !== 'chromium', 'Generated input uses the Chromium fake audio device.')
    test.setTimeout(125000)
    const errors = watch(page)
    await context.grantPermissions(['microphone'])
    await page.route('**/assets/worker-*.js', async (route) => {
      const response = await route.fetch()
      const fault = [
        'let testRate=48000; const testAdd=IDBObjectStore.prototype.add;',
        'IDBObjectStore.prototype.add=function(v,k){',
        'if(this.name==="takes")testRate=v.info.rate;',
        'if(this.name==="takeChunks"&&v.offset>=testRate*61)throw new DOMException("Simulated","QuotaExceededError");',
        'return testAdd.call(this,v,k)};',
      ].join('')
      await route.fulfill({ response, body: fault + (await response.text()) })
    })
    await start(page, 'Streamed take')
    await button(page, 'Add audio track').click()
    await saved(page)
    await button(page, 'Record').first().click()
    await expect(page.locator('#transport-state')).toHaveText('Recording')
    await expect(page.locator('.clip')).toHaveCount(1, { timeout: 100000 })
    await saved(page)
    await expect(page.getByRole('alert')).toContainText('Recording incomplete')
    await button(page, 'Save portable project').click()
    const event = page.waitForEvent('download')
    await button(page, 'Download full history').click()
    const data = readFileSync(await (await event).path())
    const end = 48 + data.readUInt32LE(12)
    const manifest = JSON.parse(data.toString('utf8', 48, end))
    const assets = Object.values(manifest.project.assets) as import('../../src/model').Asset[]
    expect(assets).toHaveLength(1)
    const [asset] = assets
    expect(asset.incomplete).toBe(true)
    expect(asset.metadata?.interruption).toContain('Recording storage is falling behind')
    expect(asset.metadata?.gaps).toBe('0')
    expect(asset.metadata?.storageGaps).toBe('0')
    expect(asset.frames).toBeGreaterThan(asset.rate * 62)
    expect(data.toString('ascii', end, end + 4)).toBe('RIFF')
    expect(data.readUInt32LE(end + 52)).toBe(asset.frames * asset.channels * 4)
    const suffix = data.subarray(end + 56 + asset.rate * 62 * asset.channels * 4)
    let peak = 0
    for (let i = 0; i < suffix.length; i += 4) peak = Math.max(peak, Math.abs(suffix.readFloatLE(i)))
    expect(peak).toBeGreaterThan(0.02)
    console.log('Late-fault capture frames', asset.frames, 'rate', asset.rate, 'tail peak', peak)
    expect(errors).toEqual([])
  })
}

test('unavailable browser storage keeps verified temporary tab copies without a false durable status', async ({
  page,
}) => {
  const errors = watch(page)
  await page.addInitScript(() => {
    Object.defineProperty(window, 'indexedDB', { value: undefined })
    Object.defineProperty(window, 'showSaveFilePicker', { value: undefined })
    Object.defineProperty(window, 'showOpenFilePicker', { value: undefined })
  })
  await page.goto('./')
  await ready(page)
  await rename(page, 'In memory')
  await expect(page.getByRole('alert')).toContainText('Local save failed')
  await menu(page)
  await action(page, 'Keep temporary tab copy').click()
  await expect(panel(page)).toContainText('This copy is temporary')
  await expect(page.locator('.save-status')).toHaveText('Temporary copy in this tab')
  await action(page, 'New project').click()
  await page.getByLabel('New project name').fill('Next project')
  await button(page, 'Create project').click()
  await expect(title(page)).toHaveValue('Next project')
  await expect(page.getByRole('alert')).toContainText('Local save failed')
  await menu(page)
  await action(page, 'Keep temporary tab copy').click()
  await action(page, 'Open tab copy of In memory').click()
  await expect(title(page)).toHaveValue('In memory')
  await expect(page.locator('.save-status')).toHaveText('Temporary copy in this tab')
  await menu(page)
  await action(page, 'Recovery').click()
  const event = page.waitForEvent('download')
  await action(page, 'Download tab copy of In memory').click()
  const file = readFileSync(await (await event).path())
  expect(file.toString('ascii', 0, 7)).toBe('MIXELRY')
  const manifest = JSON.parse(file.toString('utf8', 48, 48 + file.readUInt32LE(12)))
  expect(manifest.project.revisions.at(-1).song.name).toBe('In memory')
  await action(page, 'Remove tab copy of In memory').click()
  await action(page, 'Confirm removal of tab copy').click()
  await action(page, 'Confirm portable download received').click()
  await expect(page.locator('.save-status')).toHaveText('Portable copy confirmed')
  expect(errors).toEqual([])
})

test('native writable path closes an actual browser file and restores from a clean second origin', async ({
  page,
  browserName,
  browser,
  baseURL,
}) => {
  test.skip(
    browserName !== 'chromium',
    'Uses Chromium File System Access writable handles in an isolated origin.',
  )
  const errors = watch(page)
  // Substitute only the OS picker. The file handle, writable, close, readback
  // and all project operations remain actual browser implementations.
  await page.addInitScript(() => {
    Object.defineProperty(window, 'showSaveFilePicker', {
      value: async ({ suggestedName }: { suggestedName: string }) => {
        const dir = await navigator.storage.getDirectory()
        return dir.getFileHandle(suggestedName, { create: true })
      },
    })
  })
  await start(page, 'Writable', true)
  await button(page, 'Save portable project').click()
  await button(page, 'Save full history as').click()
  await expect(page.locator('.toast')).toContainText('Portable copy saved')
  const b64 = await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory()
    const file = await (await root.getFileHandle('Writable.mixelry')).getFile()
    const bytes = new Uint8Array(await file.arrayBuffer())
    let txt = ''
    for (let i = 0; i < bytes.length; i += 8192) txt += String.fromCharCode(...bytes.subarray(i, i + 8192))
    return btoa(txt)
  })
  const buffer = Buffer.from(b64, 'base64')
  expect(buffer.toString('ascii', 0, 7)).toBe('MIXELRY')
  const fresh = await browser.newContext()
  try {
    const other = await fresh.newPage()
    const freshErrors = watch(other)
    const host = new URL(baseURL!)
    host.port = String(+host.port + 1)
    host.pathname = host.pathname === '/' ? '/mixelry/' : '/'
    await other.goto(host.href)
    await ready(other)
    await source(other).setInputFiles({ name: 'Copy.mixelry', mimeType: 'application/octet-stream', buffer })
    await saved(other)
    await expect(title(other)).toHaveValue('Writable')
    await expect(other.locator('.clip')).toHaveCount(1)
    expect(freshErrors).toEqual([])
  } finally {
    await fresh.close()
  }
  expect(errors).toEqual([])
})

test('suspended input with a failed resume and catalog publication preserves the exact dry take through repeated tab handoff', async ({
  page,
  browserName,
  context,
}) => {
  test.skip(browserName !== 'chromium', 'Requires the isolated Chromium synthetic microphone.')
  const logs = [watch(page)]
  await context.grantPermissions(['microphone'])
  await page.addInitScript(() => {
    const Native = window.AudioContext
    const contexts: AudioContext[] = []
    let refuse = false
    class Observed extends Native {
      constructor(options?: AudioContextOptions) {
        super(options)
        contexts.push(this)
      }
      override resume() {
        if (refuse) {
          refuse = false
          return Promise.reject(new DOMException('Simulated input interruption', 'NotAllowedError'))
        }
        return super.resume()
      }
    }
    Object.defineProperty(window, 'AudioContext', { value: Observed })
    Object.defineProperty(window, 'suspendTestCapture', {
      value: async () => {
        const active = contexts.at(-1)
        if (!active || active.state !== 'running') throw Error('Audio was not running.')
        refuse = true
        await active.suspend()
      },
    })
  })
  await page.route('**/assets/worker-*.js', async (route) => {
    const response = await route.fetch()
    const fault = [
      'let refuseCapturePublication=false;const originalPut=IDBObjectStore.prototype.put;',
      'IDBObjectStore.prototype.put=function(v,k){',
      'if(this.name==="revisions"&&v.text.includes("Record take"))refuseCapturePublication=true;',
      'if(this.name==="catalog"&&refuseCapturePublication)throw new DOMException("Test publication failure","QuotaExceededError");',
      'return originalPut.call(this,v,k)};',
    ].join('')
    await route.fulfill({ response, body: fault + (await response.text()) })
  })
  await start(page, 'Suspended input')
  await button(page, 'Add audio track').click()
  await saved(page)
  await button(page, 'Record').first().click()
  await expect(page.locator('#transport-state')).toHaveText('Recording')
  await expect.poll(() => page.locator('#clock').textContent()).toMatch(/^00:0[1-9]/)
  await page.evaluate(() =>
    (window as typeof window & { suspendTestCapture?: () => Promise<void> }).suspendTestCapture!(),
  )
  await expect(page.getByRole('alert')).toContainText('Recording incomplete', { timeout: 20000 })
  await expect(page.locator('.save-status')).toHaveText('Unsaved changes')
  await expect(page.locator('.clip')).toHaveCount(1)
  await page.unrouteAll()
  await page.reload()
  await ready(page)
  await saved(page)
  await expect(page.locator('.clip')).toHaveCount(0)
  if (!(await panel(page).isVisible())) await menu(page)
  await action(page, 'Recovery').click()
  await expect(panel(page)).toContainText('Interrupted recordings')
  await expect(panel(page)).toContainText('Interrupted saves')
  const download = page.waitForEvent('download')
  await panel(page)
    .getByRole('button', { name: /^Download dry WAV of Take/ })
    .click()
  const dry = readFileSync(await (await download).path())
  expect(dry.length).toBeGreaterThan(48000 * 4)
  await ready(page)
  await menu(page)
  await action(page, 'Recovery').click()
  await action(page, 'Recover save of Suspended input').click()
  await saved(page)
  await expect(page.locator('.clip')).toHaveCount(1)
  await expect(page.locator('.toast')).toContainText('Interrupted save recovered as a copy.')
  await rename(page, 'Recovered source')
  await saved(page)

  let current = page
  for (let pass = 1; pass <= 3; pass++) {
    const next = await context.newPage()
    logs.push(watch(next))
    await next.goto('./')
    await expect(next.locator('.save-status')).toHaveText('Read-only · open elsewhere')
    await expect(next.locator('.clip')).toHaveCount(1)
    await current.close({ runBeforeUnload: false })
    await menu(next)
    await action(next, 'Reopen to edit').click()
    await saved(next)
    await rename(next, 'Recovered pass ' + pass)
    await saved(next)
    current = next
  }
  await button(current, 'Save portable project').click()
  const portable = current.waitForEvent('download')
  await button(current, 'Download full history').click()
  const bytes = readFileSync(await (await portable).path())
  const result = await unpackProject(new Blob([new Uint8Array(bytes)]))
  const take = Object.values(result.project.assets)[0]
  expect(take.incomplete).toBe(true)
  expect(take.metadata?.interruption).toContain('interrupted')
  expect(take.id).toEqual(await hashBlob(new Blob([new Uint8Array(dry)])))
  expect(result.project.revisions.filter((r) => r.label === 'Record take')).toHaveLength(1)
  await ready(current)
  await menu(current)
  await expect(panel(current).locator('.project-row')).toHaveCount(2)
  await action(current, 'Recovery').click()
  await expect(panel(current)).not.toContainText('Interrupted saves')
  await expect(panel(current)).toContainText('Interrupted recordings')
  console.log('Suspended capture recovered', take.frames, 'frames after 3 writer handoffs')
  expect(logs.flat()).toEqual([])
})

test('only verified originals reuse their digest and same-size damage is caught on every reopen', async ({
  page,
}) => {
  const errors = watch(page)
  await page.addInitScript(() => {
    const send = Worker.prototype.postMessage
    Worker.prototype.postMessage = function (
      this: Worker,
      ...args: [unknown, (StructuredSerializeOptions | Transferable[])?]
    ) {
      const msg = args[0] as { op?: string; verifiedId?: string }
      if (msg?.op === 'decode') document.documentElement.dataset.lastDecode = msg.verifiedId ?? 'raw'
      Reflect.apply(send, this, args)
    }
  })
  const bytes = wave(48000, 6, 1057)
  const asset = await hashBlob(new Blob([new Uint8Array(bytes)]))
  await start(page, 'Unchanged bytes')
  await source(page).setInputFiles({ name: 'Audio.wav', mimeType: 'audio/wav', buffer: bytes })
  const marker = page.locator('html')
  await expect(marker).toHaveAttribute('data-last-decode', 'raw')
  await expect(page.locator('.clip')).toHaveCount(1)
  await saved(page)
  await page.reload()
  await saved(page)
  await expect(marker).toHaveAttribute('data-last-decode', asset)

  await button(page, 'Save portable project').click()
  const event = page.waitForEvent('download')
  await button(page, 'Download full history').click()
  const intact = readFileSync(await (await event).path())
  const bad = Buffer.from(intact)
  bad[bad.length - 2] ^= 4
  await marker.evaluate((el) => el.removeAttribute('data-last-decode'))
  const open = (buffer: Buffer) =>
    source(page).setInputFiles({ name: 'Check.mixelry', mimeType: 'application/x-mixelry', buffer })
  await open(bad)
  await expect(page.getByRole('alert')).toContainText('checksum mismatch')
  await expect(marker).not.toHaveAttribute('data-last-decode', /.+/)
  await button(page, 'Dismiss').click()
  await open(intact)
  // The previous project remains active while a portable copy is staged.
  // Wait for the new project's publication before faulting its local media.
  await expect(marker).toHaveAttribute('data-last-decode', asset)
  await expect(page.locator('.toast')).toContainText('Portable project opened')
  await ready(page)
  await saved(page)

  // Change a byte without changing the key or file length. Use only this
  // test's disposable profile and its generated original.
  const result = await page.evaluate(async (asset) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('mixelry.studio')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    try {
      const row = await new Promise<{ key: string; mode: string }>((resolve, reject) => {
        const req = db.transaction('media').objectStore('media').get(asset)
        req.onsuccess = () => resolve(req.result)
        req.onerror = () => reject(req.error)
      })
      if (row.mode === 'opfs') {
        const dir = await navigator.storage.getDirectory()
        const files = await (await dir.getDirectoryHandle('mixelry')).getDirectoryHandle('media')
        const h = await files.getFileHandle(row.key)
        const bytes = new Uint8Array(await (await h.getFile()).arrayBuffer())
        bytes[bytes.length - 2] ^= 4
        const out = await h.createWritable()
        await out.write(bytes)
        await out.close()
      } else {
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction('parts', 'readwrite')
          const parts = tx.objectStore('parts')
          const req = parts.get([row.key, 0])
          req.onsuccess = () => {
            const bytes = new Uint8Array(req.result)
            bytes[bytes.length - 2] ^= 4
            parts.put(bytes.buffer, [row.key, 0])
          }
          tx.oncomplete = () => resolve()
          tx.onabort = () => reject(tx.error)
        })
      }
      return row.mode
    } finally {
      db.close()
    }
  }, asset)
  console.log('Injected same-length damage through', result)
  await page.reload()
  await expect(panel(page)).toContainText('Missing media · Unchanged bytes')
  await expect(marker).not.toHaveAttribute('data-last-decode', /.+/)
  await action(page, 'Open with missing clips').click()
  await expect(page.locator('.save-status')).toHaveText('Missing media · read-only')
  await expect(page.locator('.clip')).toContainText('Missing')
  expect(errors).toEqual([])
})
