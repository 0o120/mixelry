import { test, expect, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import AxeBuilder from '@axe-core/playwright'
import { fx, head, midiClip, newProject, newTrack, songTemplate } from '../../src/domain'
import { makeInstrument } from '../../src/engine/instruments'
import { packProject, unpackProject } from '../../src/storage'
import { readPatch, savePatch } from '../../src/patch/file'
import { describePatch } from '../../src/patch/graph'
import { wave } from './signals'
import { watch } from './support'

const panel = (p: Page) => p.getByRole('dialog', { name: 'Playable instrument patch' })
const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const action = (p: Page, name: string) => panel(p).getByRole('button', { name, exact: true })
const saved = (p: Page) => expect(p.locator('.save-status')).toHaveText('Saved in this browser')
const menu = (p: Page, label: string) => panel(p).getByRole('combobox', { name: label, exact: true })
const file = (name: string, buffer: Buffer) => ({ name, mimeType: 'application/octet-stream', buffer })
const upload = (p: Page) => p.getByLabel('Choose audio or project files', { exact: true })

async function start(p: Page) {
  const errors = watch(p)
  await p.goto('./')
  await expect(p.locator('.busy')).toHaveCount(0)
  return errors
}
async function command(page: Page) {
  await page.keyboard.press('Control+k')
  const search = page.getByRole('searchbox', { name: 'Search commands' })
  await search.fill('Playable instrument patch')
  await search.press('Enter')
  await expect(panel(page)).toBeVisible()
}
async function value(page: Page, label: string, v: string) {
  const target = panel(page).getByLabel(label, { exact: true })
  await target.fill(v)
  await target.press('Enter')
}
function fixture(seconds = 1) {
  const bytes = wave(48000, seconds)
  bytes.fill(0, 44)
  for (let i = 0; i < 3000; i++) bytes.writeInt16LE(Math.round(12000 * Math.sin(i * 0.083)), 44 + i * 4)
  const hash = createHash('sha256').update(bytes).digest('hex')
  const song = songTemplate('Do not include in the patch')
  const t = newTrack('instrument', 'Voice test')
  const audio = makeInstrument('sampler', hash)
  audio.layers = [makeInstrument('keys')]
  t.instrument = audio
  t.effects = [{ ...fx('lowpass'), id: 'tone-filter' }]
  t.clips = [midiClip(song, 0, 'Unrelated private notes')]
  song.tracks = [t]
  const project = newProject(song)
  project.assets[hash] = {
    id: hash,
    name: 'Generated.wav',
    size: bytes.length,
    rate: 48000,
    channels: 2,
    frames: 48000 * seconds,
    bits: 16,
    codec: 'WAV',
  }
  return { bytes, hash, song, t, project, blobs: new Map([[hash, new Blob([new Uint8Array(bytes)])]]) }
}

test('Build a layered patch, recall in another project, remove the local copy and preserve one undoable remapped graph', async ({
  page,
  browserName,
}, info) => {
  const errors = await start(page)
  const { project, blobs, t, hash } = fixture()
  const initial = await packProject(project, blobs, true)
  await upload(page).setInputFiles(file('First.mixelry', Buffer.from(await initial.arrayBuffer())))
  await expect(page.locator('.clip')).toHaveCount(1)
  await saved(page)
  await command(page)
  await value(page, 'Patch name', 'Portable voices')
  await menu(page, 'Patch columns').selectOption('3')
  await action(page, 'Add control').click()
  await panel(page).locator('summary').filter({ hasText: 'Control 1' }).click()
  await value(page, 'Control name 1', 'Brightness')
  await menu(page, 'Assign Brightness parameter').selectOption('fx:tone-filter:freq')
  await value(page, 'Brightness amount 1', '700')
  const level = panel(page).getByRole('slider', { name: 'Brightness', exact: true })
  await level.press('End')
  await expect(level).toHaveValue('1')
  await panel(page).locator('summary').filter({ hasText: 'Per-voice pressure' }).click()
  await panel(page).getByRole('checkbox', { name: 'Custom polyphonic pressure' }).check()
  await value(page, 'Gain at full pressure (dB)', '-12')
  await value(page, 'Brightness change (%)', '40')
  if (browserName !== 'webkit') await action(page, 'Play patch C4').click()
  const audit = await new AxeBuilder({ page })
    .include('dialog')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze()
  expect(audit.violations.map((v) => [v.id, v.nodes.map((n) => n.html)])).toEqual([])
  await page.screenshot({ path: info.outputPath('controls.png') })
  await action(page, 'Add generator input').click()
  await menu(page, 'Note generator').selectOption('echo')
  await panel(page).locator('summary').filter({ hasText: 'Shared modulation' }).click()
  await menu(page, 'Add shared modulation').selectOption('instrument:gainDb')
  await expect(panel(page).getByRole('alert')).toHaveCount(0)
  const out = page.waitForEvent('download')
  await action(page, 'Download patch').click()
  const local = await out
  expect(local.suggestedFilename()).toBe('Portable voices.mxpatch')
  const data = readFileSync(await local.path())
  const decoded = await readPatch(new Blob([new Uint8Array(data)]))
  expect(decoded.patch.tracks).toHaveLength(2)
  expect(decoded.blobs.has(hash)).toBe(true)
  expect(JSON.stringify(decoded.patch)).not.toMatch(/private notes|Do not include|tone-filter/)
  await action(page, 'Save patch in browser').click()
  await expect(action(page, 'Review Portable voices')).toBeVisible()
  await action(page, 'Close').click()
  await saved(page)
  await button(page, 'Project menu').click()
  await page
    .getByRole('dialog', { name: 'Projects' })
    .getByRole('button', { name: 'New project', exact: true })
    .click()
  await page.getByLabel('New project name').fill('Receiver')
  await button(page, 'Create project').click()
  await saved(page)
  await expect(page.locator('.clip')).toHaveCount(0)
  await command(page)
  await action(page, 'Review Portable voices').click()
  await expect(panel(page)).toContainText('Ready to load')
  await action(page, 'Load patch').click()
  await expect(page.locator('.clip')).toHaveCount(1)
  await saved(page)
  await button(page, 'Undo').click()
  await expect(page.locator('.clip')).toHaveCount(0)
  await button(page, 'Redo').click()
  await expect(page.locator('.clip')).toHaveCount(1)
  await saved(page)
  await page.reload()
  await expect(page.locator('.clip')).toHaveCount(1)
  await command(page)
  await action(page, 'Local patches').click()
  await action(page, 'Remove Portable voices').click()
  await action(page, 'Keep local patch').click()
  await action(page, 'Remove Portable voices').click()
  await action(page, 'Confirm patch removal').click()
  await expect(panel(page)).toContainText('No saved patches')
  await action(page, 'Close').click()
  await button(page, 'Save portable project').click()
  const save = page.waitForEvent('download')
  await button(page, 'Download full history').click()
  const loaded = await unpackProject(new Blob([new Uint8Array(readFileSync(await (await save).path()))]))
  const s = head(loaded.project).song
  expect(s.name).toBe('Receiver')
  expect(s.tracks).toHaveLength(2)
  const [root, input] = s.tracks
  expect(root.id).not.toBe(t.id)
  expect(root.instrument?.assetId).toBe(hash)
  expect(root.instrument?.layers![0].type).toBe('keys')
  expect(root.midiInput?.trackId).toBe(input.id)
  expect(root.midiInput?.generator?.mode).toBe('echo')
  expect(root.automation[0].mod?.trackId).toBe(input.id)
  expect(root.macros![0]).toMatchObject({
    name: 'Brightness',
    value: 1,
    targets: [{ param: 'fx:' + root.effects[0].id + ':freq', amount: 700 }],
  })
  expect(root.patch).toEqual({
    name: 'Portable voices',
    columns: 3,
    pressure: { gainDb: -12, brightness: 0.4 },
  })
  expect(input.muted).toBe(true)
  expect(loaded.project.revisions.filter((r) => r.label === 'Load playable patch')).toHaveLength(1)
  expect(loaded.blobs.has(hash)).toBe(true)
  expect(errors).toEqual([])
})

test('Single-file patch import stages missing media, rejects a wrong sample and clears a stale review after corruption', async ({
  page,
}, info) => {
  const errors = await start(page)
  const { song, project, t, bytes } = fixture()
  const patch = describePatch(song, project.assets, t.id, 'Linked voices', false)
  const linked = Buffer.from(await (await savePatch(patch, new Map())).arrayBuffer())
  await upload(page).setInputFiles(file('Audio.mxpatch', linked))
  await expect(panel(page)).toContainText('1 missing sample')
  await expect(action(page, 'Load patch')).toBeDisabled()
  await expect(page.locator('.clip')).toHaveCount(0)
  const wrong = Buffer.from(bytes)
  wrong[99] ^= 42
  const files = panel(page).getByLabel('Locate original patch samples', { exact: true })
  await files.setInputFiles(file('Generated.wav', wrong))
  await expect(panel(page)).toContainText('No matching original bytes')
  await expect(action(page, 'Load patch')).toBeDisabled()
  await files.setInputFiles(file('Different name.wav', bytes))
  await expect(action(page, 'Load patch')).toBeEnabled()
  await page.setViewportSize({ width: 390, height: 730 })
  await panel(page).screenshot({ path: info.outputPath('linked-mobile.png') })
  await expect.poll(() => panel(page).evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  const corrupted = Buffer.from(linked)
  corrupted[53] ^= 1
  await panel(page)
    .getByLabel('Choose patch file', { exact: true })
    .setInputFiles(file('Bad.mxpatch', corrupted))
  await expect(panel(page).getByRole('alert')).toContainText(/checksum/i)
  await expect(action(page, 'Load patch')).toHaveCount(0)
  await expect(page.locator('.clip')).toHaveCount(0)
  await panel(page)
    .getByLabel('Choose patch file', { exact: true })
    .setInputFiles(file('Good.mxpatch', linked))
  await expect(action(page, 'Load patch')).toBeDisabled()
  await files.setInputFiles(file('Original.wav', bytes))
  await action(page, 'Load patch').click()
  await page.setViewportSize({ width: 1366, height: 768 })
  await expect(page.locator('.clip')).toHaveCount(1)
  await saved(page)
  expect(errors).toEqual([])
})

test('A failed second local patch block leaves no published entry or partial payload, and a fresh save can be recalled', async ({
  page,
}) => {
  await page.addInitScript(() => {
    const original = IDBObjectStore.prototype.add
    let inject = true
    IDBObjectStore.prototype.add = function (value, key) {
      if (inject && this.name === 'patches' && Array.isArray(key) && key[1] === 1) {
        inject = false
        throw new DOMException('Injected patch quota', 'QuotaExceededError')
      }
      return original.call(this, value, key)
    }
  })
  const errors = await start(page)
  const { project, blobs } = fixture(12)
  const doc = await packProject(project, blobs, true)
  await upload(page).setInputFiles(file('Two blocks.mixelry', Buffer.from(await doc.arrayBuffer())))
  await expect(page.locator('.clip')).toHaveCount(1)
  await saved(page)
  await command(page)
  const records = () =>
    page.evaluate(
      () =>
        new Promise<number>((resolve, reject) => {
          const r = indexedDB.open('mixelry.patches')
          r.onerror = () => reject(r.error)
          r.onsuccess = () => {
            const db = r.result
            const count = db.transaction('patches', 'readonly').objectStore('patches').count()
            count.onsuccess = () => {
              db.close()
              resolve(count.result)
            }
            count.onerror = () => reject(count.error)
          }
        }),
    )
  await action(page, 'Save patch in browser').click()
  await expect(panel(page).getByRole('alert')).toContainText(/quota/i)
  expect(await records()).toBe(0)
  await action(page, 'Save patch in browser').click()
  await expect(action(page, 'Review Voice test')).toBeVisible()
  expect(await records()).toBe(3)
  await action(page, 'Review Voice test').click()
  await expect(panel(page)).toContainText('Ready to load')
  expect(errors).toEqual([])
})
