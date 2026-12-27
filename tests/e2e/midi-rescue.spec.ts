import { test, expect, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { watch } from './support'
import { send, simulatedPorts } from './virtual-midi'
import { readMidi } from '../../src/smf'
import { head } from '../../src/domain'
import type { Project } from '../../src/model'
import { validateProject } from '../../src/storage/validate'

const btn = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const ready = (p: Page) => expect(p.locator('.busy')).toHaveCount(0)
const saved = (p: Page) => expect(p.locator('.save-status')).toHaveText('Saved in this browser')
async function start(page: Page) {
  const errors = watch(page)
  await page.goto('./')
  await ready(page)
  await btn(page, 'Add instrument track').click()
  await expect(page.locator('.clip')).toHaveCount(1)
  await saved(page)
  return errors
}
async function recovery(page: Page) {
  await btn(page, 'Project menu').click()
  await page
    .getByRole('dialog', { name: 'Projects' })
    .getByRole('button', { name: 'Recovery', exact: true })
    .click()
}
async function portable(page: Page) {
  await btn(page, 'Save portable project').click()
  const file = page.waitForEvent('download')
  await btn(page, 'Download full history').click()
  const bytes = readFileSync(await (await file).path())
  const data = bytes.toString('utf8', 48, 48 + bytes.readUInt32LE(12))
  expect(data).not.toMatch(/test-input|Test keys|midi1\.batch/)
  const p = JSON.parse(data).project as Project
  validateProject(p)
  return p
}

test('another tab cannot claim live MIDI, then can download and recover a closed tab with held notes and expression', async ({
  page,
  context,
  browserName,
}) => {
  test.skip(browserName === 'webkit', 'No live worklet on this host')
  await simulatedPorts(page)
  const a = await start(page)
  await btn(page, 'MIDI devices').click()
  await btn(page, 'Enable MIDI').click()
  await page.getByLabel('MIDI input', { exact: true }).selectOption('test-input')
  await btn(page, 'Start MIDI take').click()
  await expect(page.locator('#transport-state')).toHaveText('Recording MIDI')
  await expect(page.locator('.save-status')).toHaveText('Recording MIDI…')
  await expect(page.locator('.save-status')).toHaveAttribute('title', /Waiting for MIDI input/)
  await send(page, [0x93, 54, 79])
  await send(page, [0xb3, 74, 48])
  await send(page, [0xd3, 77])
  await page.waitForTimeout(180)
  await send(page, [0x83, 54, 66])
  await send(page, [0x93, 67, 114])
  await expect(page.locator('#clock')).toHaveText(/^00:0[1-9]/)
  await expect(page.locator('.save-status')).toHaveAttribute('title', /First recovery checkpoint saved/)
  const next = await context.newPage()
  const b = watch(next)
  await next.goto('./')
  await ready(next)
  await recovery(next)
  await expect(next.getByText('Recording in progress', { exact: true })).toBeVisible()
  await expect(btn(next, 'Recover MIDI take')).toHaveCount(0)
  await expect(btn(next, 'Discard MIDI take')).toHaveCount(0)
  await page.close({ runBeforeUnload: false })
  await next.reload()
  await ready(next)
  await recovery(next)
  await expect(btn(next, 'Recover MIDI take')).toBeEnabled()
  const download = next.waitForEvent('download')
  await btn(next, 'Download MIDI take').click()
  const backup = readMidi(readFileSync(await (await download).path()))
  const notes = backup.tracks.flatMap((t) => t.clips.flatMap((c) => (c.kind === 'midi' ? c.notes : [])))
  expect(notes.map((n) => n.pitch)).toEqual([54, 67])
  expect(notes[0].releaseVelocity).toBe(66)
  expect(notes[1].duration).toBeGreaterThan(100)
  await expect(btn(next, 'Recover MIDI take')).toBeVisible()
  await btn(next, 'Recover MIDI take').click()
  await expect(next.locator('.clip')).toHaveCount(2)
  await ready(next)
  await saved(next)
  await next.reload()
  await expect(next.locator('.clip')).toHaveCount(2)
  await recovery(next)
  await expect(next.getByText('Interrupted MIDI takes')).toHaveCount(0)
  await btn(next, 'Close').click()
  const project = await portable(next)
  const c = head(project).song.tracks.find((t) => t.name === 'Recovered MIDI take')!.clips[0]
  if (c.kind !== 'midi') throw Error('Missing recovered notes')
  expect(c.notes.map((n) => [n.pitch, n.channel, n.velocity])).toEqual([
    [54, 3, 79],
    [67, 3, 114],
  ])
  expect(c.notes[0].releaseVelocity).toBe(66)
  expect(c.controllers.map((m) => [m.cc, m.channel, m.value])).toEqual([
    [74, 3, 48],
    [-3, 3, 77],
  ])
  expect(project.revisions.filter((r) => r.label === 'Recover MIDI take')).toHaveLength(1)
  expect([...a, ...b]).toEqual([])
})

test('a live cell interrupted after a touch note is separate from the arrangement and can be discarded explicitly', async ({
  page,
  context,
  browserName,
}) => {
  test.skip(browserName === 'webkit', 'No live worklet on this host')
  const a = await start(page)
  await btn(page, 'Performance').click()
  await btn(page, 'Create live set').click()
  await page.getByRole('combobox', { name: 'Launch grid' }).selectOption('beat')
  await page.getByTitle('Select Scene 1 · Prism 1', { exact: true }).click()
  await saved(page)
  await btn(page, 'Record cell').click()
  await expect(btn(page, 'Finish cell recording')).toBeVisible()
  await expect(page.locator('#clock')).toHaveText(/^00:0[1-9]/)
  await page.getByTitle('Play cell C4', { exact: true }).click()
  await page.waitForTimeout(620)
  await page.close({ runBeforeUnload: false })
  const other = await context.newPage()
  const b = watch(other)
  await other.goto('./')
  await ready(other)
  await recovery(other)
  await expect(other.getByText(/· Live cell/)).toBeVisible()
  const download = other.waitForEvent('download')
  await btn(other, 'Download MIDI take').click()
  const file = readMidi(readFileSync(await (await download).path()))
  const notes = file.tracks.flatMap((t) => t.clips.flatMap((c) => (c.kind === 'midi' ? c.notes : [])))
  expect(notes.map((n) => [n.pitch, n.velocity])).toEqual([[60, 100]])
  expect(notes[0].duration).toBeGreaterThan(0)
  await btn(other, 'Discard MIDI take').click()
  await btn(other, 'Keep MIDI take').click()
  await expect(btn(other, 'Recover MIDI take')).toBeEnabled()
  await btn(other, 'Discard MIDI take').click()
  await btn(other, 'Confirm MIDI discard').click()
  await expect(other.getByText('Interrupted MIDI takes')).toHaveCount(0)
  await btn(other, 'Close').click()
  await other.reload()
  await expect(other.locator('.clip')).toHaveCount(1)
  expect([...a, ...b]).toEqual([])
})

test('a MIDI journal quota denial leaves the in-memory note playable and the completed project recoverable', async ({
  page,
  browserName,
}) => {
  test.skip(browserName === 'webkit', 'No live worklet on this host')
  await page.route('**/assets/worker-*.js', async (route) => {
    const response = await route.fetch()
    const fault =
      'const originalPut=IDBObjectStore.prototype.put;IDBObjectStore.prototype.put=function(v,k){if(this.name==="takeChunks"&&Array.isArray(k)&&k[0]==="midi1.batch")throw new DOMException("Test checkpoint", "QuotaExceededError");return originalPut.call(this,v,k)};'
    await route.fulfill({ response, body: fault + (await response.text()) })
  })
  const errors = await start(page)
  await btn(page, 'Typing piano').click()
  await btn(page, 'Record MIDI').click()
  await expect(page.locator('#transport-state')).toHaveText('Recording MIDI')
  await page.keyboard.down('a')
  await expect(page.getByRole('alert')).toContainText('MIDI recovery stopped')
  await expect(page.locator('.save-status')).toHaveAttribute('title', /MIDI recovery unavailable/)
  await expect(page.locator('#transport-state')).toHaveText('Recording MIDI')
  await page.keyboard.up('a')
  await btn(page, 'Stop').click()
  await saved(page)
  await page.unrouteAll()
  await page.reload()
  await expect(page.locator('.clip')).toHaveCount(2)
  const savedProject = await portable(page)
  expect(
    head(savedProject).song.tracks[0].clips.flatMap((c) => (c.kind === 'midi' ? c.notes : [])),
  ).toHaveLength(1)
  expect(errors).toEqual([])
})

test('live recovery waits for a real first write even when the worker is delayed', async ({
  page,
  context,
  browserName,
}) => {
  test.skip(browserName === 'webkit', 'No live worklet on this host')
  await page.addInitScript(() => {
    const send = Worker.prototype.postMessage
    let delayed = false
    Worker.prototype.postMessage = function (
      this: Worker,
      ...args: [unknown, (StructuredSerializeOptions | Transferable[])?]
    ) {
      const message = args[0] as { op?: string }
      if (!delayed && message?.op === 'appendMidi') {
        delayed = true
        document.documentElement.dataset.checkpoint = 'held'
        window.addEventListener('write-midi', () => Reflect.apply(send, this, args), { once: true })
        return
      }
      Reflect.apply(send, this, args)
    }
  })
  const errors = await start(page)
  await btn(page, 'Performance').click()
  await btn(page, 'Create live set').click()
  await page.getByRole('combobox', { name: 'Launch grid' }).selectOption('beat')
  await page.getByTitle('Select Scene 1 · Prism 1', { exact: true }).click()
  await saved(page)
  await btn(page, 'Record cell').click()
  const status = page.locator('.slot-editor [role=status]')
  await expect(status).toContainText('Waiting for MIDI input')
  await expect(page.locator('#clock')).toHaveText(/^00:0[1-9]/)
  await page.getByTitle('Play cell C4', { exact: true }).click()
  await expect(page.locator('html')).toHaveAttribute('data-checkpoint', 'held')
  await expect(status).toHaveText('Saving first recovery checkpoint…')
  await page.waitForTimeout(750)
  await expect(status).toHaveText('Saving first recovery checkpoint…')
  await expect(page.locator('.save-status')).toHaveText('Recording MIDI…')
  await page.evaluate(() => window.dispatchEvent(new Event('write-midi')))
  await expect(status).toHaveText('First recovery checkpoint saved')
  await page.close({ runBeforeUnload: false })
  const other = await context.newPage()
  const after = watch(other)
  await other.goto('./')
  await ready(other)
  await recovery(other)
  await expect(other.getByText(/· Live cell/)).toBeVisible()
  await btn(other, 'Recover MIDI take').click()
  await expect(other.locator('.clip')).toHaveCount(2)
  await saved(other)
  const project = await portable(other)
  const recovered = head(project).song.tracks.find((t) => t.name === 'Recovered live MIDI')!.clips[0]
  if (recovered.kind !== 'midi') throw Error('Live note missing')
  expect(recovered.notes.map((n) => [n.pitch, n.velocity])).toEqual([[60, 100]])
  expect([...errors, ...after]).toEqual([])
})
