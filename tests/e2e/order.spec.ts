import { test, expect, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { songTemplate, newTrack, audioClip, newProject, head } from '../../src/domain'
import { pack } from '../../src/storage/archive'
import type { Project } from '../../src/model'
import { validateProject } from '../../src/storage/validate'
import { wave } from './signals'
import { watch } from './support'
const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const order = (p: Page, name: string) =>
  p.getByRole('button', { name: new RegExp('^Move track ' + name + ' ·') })
async function fixture(p: Page, count = 6) {
  const errors = watch(p)
  const bytes = wave(48000, 2, 41)
  const id = createHash('sha256').update(bytes).digest('hex')
  const source = {
    id,
    codec: 'WAV',
    rate: 48000,
    frames: 96000,
    size: bytes.length,
    channels: 2,
    name: 'Check.wav',
    bits: 16,
  }
  const s = songTemplate('Track placement')
  const bus = newTrack('bus', 'Kit bus')
  for (let i = 0; i < count; i++) {
    const t = newTrack('audio', i === 0 ? 'Lead' : 'Source ' + i, i)
    t.clips = [{ ...audioClip(source, i * 41), name: t.name + ' item' }]
    t.gainDb = -30
    if (i === 1 || i === 2) {
      t.folder = i === 1 ? 'Kit/Close' : 'Kit'
      t.output = bus.id
      t.group = 'Drums'
    }
    s.tracks.push(t)
  }
  s.tracks.push(bus)
  s.collapsedFolders = ['Kit', 'Kit/Close']
  const project = { ...newProject(s), assets: { [id]: source } }
  const packed = await pack(project, new Map([[id, new Blob([bytes])]]), true)
  await p.goto('./')
  await expect(p.locator('.busy')).toHaveCount(0)
  await p.locator('input[type=file]').setInputFiles({
    name: 'Order.mixelry',
    mimeType: 'application/octet-stream',
    buffer: Buffer.from(await packed.arrayBuffer()),
  })
  await expect(order(p, 'Lead')).toBeVisible()
  await expect(p.locator('.save-status')).toHaveText('Saved in this browser')
  return { errors, s }
}
async function hold(p: Page) {
  const r = (await order(p, 'Lead').boundingBox())!
  await p.mouse.move(r.x + r.width * 0.5, r.y + r.height * 0.5)
  await p.mouse.down()
  return r.x + r.width * 0.5
}
async function inspect(p: Page) {
  await button(p, 'Save portable project').click()
  const ev = p.waitForEvent('download')
  await button(p, 'Download full history').click()
  const bytes = readFileSync(await (await ev).path())
  const project = JSON.parse(bytes.toString('utf8', 48, 48 + bytes.readUInt32LE(12))).project as Project
  validateProject(project)
  return project
}
test('drop onto a closed folder, lift and reorder by keyboard, preserve other channel objects and undo', async ({
  page,
}, info) => {
  const { errors, s } = await fixture(page)
  const slot = order(page, 'Lead')
  const folder = page.locator('[data-folder="Kit"]')
  const f = (await folder.boundingBox())!
  const x = await hold(page)
  await page.mouse.move(x + 33, f.y + f.height / 2, { steps: 7 })
  await expect(page.locator('.order-guide')).toContainText('Into Kit')
  await page.screenshot({ path: 'artifacts/' + info.project.name + '-move-track.png' })
  await page.mouse.up()
  await expect(slot).toHaveAccessibleName('Move track Lead · 03')
  await expect(slot).toBeFocused()
  await expect(order(page, 'Source 2')).toBeVisible()
  await expect(order(page, 'Source 1')).toHaveCount(0)
  await slot.press('Alt+ArrowLeft')
  await slot.press('Alt+ArrowDown')
  await expect(slot).toHaveAccessibleName('Move track Lead · 04')
  await expect(slot).toBeFocused()
  await button(page, 'Undo').click()
  await expect(slot).toHaveAccessibleName('Move track Lead · 03')
  await button(page, 'Redo').click()
  await expect(slot).toHaveAccessibleName('Move track Lead · 04')
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await page.reload()
  await expect(slot).toHaveAccessibleName('Move track Lead · 04')
  const project = await inspect(page)
  const next = head(project).song
  expect(project.revisions).toHaveLength(4)
  expect(next.tracks.map((t) => t.name)).toEqual([
    'Source 1',
    'Source 2',
    'Source 3',
    'Lead',
    'Source 4',
    'Source 5',
    'Kit bus',
  ])
  expect(next.tracks[3].folder).toBeUndefined()
  expect(next.collapsedFolders).toEqual(['Kit/Close'])
  for (const t of s.tracks) expect(next.tracks.find((o) => o.id === t.id)).toEqual(t)
  expect(errors).toEqual([])
})

test('vertical edge drag survives source virtualization and Escape restores the original view without saving', async ({
  page,
}) => {
  const { errors, s } = await fixture(page, 26)
  const area = page.locator('.lanes')
  const rect = (await area.boundingBox())!
  const scroll = async () => {
    const x = await hold(page)
    await page.mouse.move(x + 15, rect.y + rect.height - 3, { steps: 8 })
    await expect.poll(() => area.evaluate((el) => el.scrollTop)).toBeGreaterThan(1300)
    await expect(order(page, 'Lead')).toHaveCount(0)
    await expect(page.locator('.order-guide')).toContainText('Last track')
  }
  await scroll()
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await expect.poll(() => area.evaluate((el) => el.scrollTop)).toBe(0)
  await expect(order(page, 'Lead')).toHaveAccessibleName('Move track Lead · 01')
  await expect(button(page, 'Undo')).toBeDisabled()
  await scroll()
  await page.mouse.up()
  await expect(order(page, 'Lead')).toHaveAccessibleName('Move track Lead · 27')
  const project = await inspect(page)
  expect(project.revisions).toHaveLength(2)
  expect(head(project).song.tracks.at(-1)).toEqual(s.tracks[0])
  expect(errors).toEqual([])
})
