import { test, expect, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { watch } from './support'
import { wave } from './signals'
import { head } from '../../src/domain'
import type { Project } from '../../src/model'
import { validateProject } from '../../src/storage/validate'

const btn = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
async function value(p: Page, name: string, value: number | string) {
  const n = p.getByLabel(name, { exact: true })
  await n.fill(String(value))
  await n.press('Enter')
}
async function archive(p: Page) {
  await btn(p, 'Save portable project').click()
  const event = p.waitForEvent('download')
  await btn(p, 'Download full history').click()
  const bytes = readFileSync(await (await event).path())
  const { project } = JSON.parse(bytes.toString('utf8', 48, 48 + bytes.readUInt32LE(12))) as {
    project: Project
  }
  validateProject(project)
  return project
}
async function start(p: Page) {
  const errors = watch(p)
  await p.goto('./')
  await expect(p.locator('.busy')).toHaveCount(0)
  await p.locator('input[aria-label="Choose audio or project files"]').setInputFiles(
    ['Close', 'Far', 'Ref'].map((name, i) => ({
      name: name + '.wav',
      mimeType: 'audio/wav',
      buffer: wave(48000, 2, 10 + i),
    })),
  )
  await expect(p.locator('.clip')).toHaveCount(3)
  for (const name of ['Close', 'Far']) {
    await btn(p, 'Track options · ' + name).click()
    await p.getByRole('menuitem', { name: 'Track settings' }).click()
    await value(p, 'Folder', 'Drums/Room')
    await value(p, 'Edit group', 'Microphones')
    await btn(p, 'Done').click()
  }
  return errors
}
test('folder collapse, paired sample nudge and matching trims do not change the reference channel', async ({
  page,
}) => {
  const errors = await start(page)
  const clip = page.locator('.clip')
  await clip.first().locator('.clip-title').click()
  await expect(page.locator('.clip.selected')).toHaveCount(2)
  await page.keyboard.press('ArrowRight')
  for (let i = 0; i < 2; i++) await expect(clip.nth(i)).toHaveAccessibleName(/1 to 96001 frames/)
  await expect(clip.nth(2)).toHaveAccessibleName(/0 to 96000 frames/)
  await btn(page, 'Undo').click()
  const edge = clip.first().locator('[data-grip="end"]')
  const r = (await edge.boundingBox())!
  await page.mouse.move(r.x + 2, r.y + r.height / 2)
  await page.mouse.down()
  await page.mouse.move(r.x - 128, r.y + r.height / 2, { steps: 5 })
  await page.mouse.up()
  const trimmed = head(await archive(page)).song.tracks
  expect(trimmed[0].clips[0].length).toBeLessThan(96000)
  expect(trimmed[0].clips[0].length).toBe(trimmed[1].clips[0].length)
  expect(trimmed[2].clips[0].length).toBe(96000)
  await page.locator('.tracks-title').click()
  await btn(page, 'Toggle folder Drums/Room').click()
  await btn(page, 'Toggle folder Drums').click()
  await btn(page, 'Toggle folder Drums').click()
  await btn(page, 'Close').click()
  await expect(clip).toHaveCount(1)
  await expect(clip).toHaveAccessibleName(/Ref/)
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await page.reload()
  await expect(clip).toHaveCount(1)
  await page.locator('.tracks-title').click()
  await btn(page, 'Toggle folder Drums/Room').click()
  await btn(page, 'Close').click()
  await expect(clip).toHaveCount(3)
  expect(errors).toEqual([])
})
test('named drum subregion carries the linked track pair and its cue in a single undoable edit', async ({
  page,
}, info) => {
  const errors = await start(page)
  await page.locator('.position').click()
  await btn(page, 'Arrange section').click()
  const scope = page.getByLabel('Section tracks')
  await value(page, 'Section end', 96000)
  const name = page.getByLabel('Arrangement region name')
  await name.fill('Take')
  await btn(page, 'Save arrangement region').click()
  await scope.selectOption('group:Microphones')
  await value(page, 'Section start', 12000)
  await value(page, 'Section end', 60000)
  await name.fill('Inside')
  await btn(page, 'Save arrangement region').click()
  const region = page.getByLabel('Use region')
  await expect(region.locator('option').last()).toContainText('↳ Inside · 2 tracks')
  await region.selectOption({ index: 1 })
  await expect(scope).toHaveValue('all')
  await region.selectOption({ index: 2 })
  await expect(scope).toHaveValue('picked')
  await value(page, 'Section destination', 120000)
  await page.getByLabel('Section action').selectOption('move')
  await page.screenshot({ path: 'artifacts/' + info.project.name + '-section.png' })
  await btn(page, 'Apply section edit').click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  const first = await archive(page)
  const s = head(first).song
  expect(s.markers.map((m) => [m.name, m.frame, m.end])).toEqual([
    ['Take', 0, 96000],
    ['Inside', 120000, 168000],
  ])
  expect(s.tracks.map((t) => t.clips.length)).toEqual([3, 3, 1])
  for (const track of s.tracks.slice(0, 2)) {
    expect(track.clips.find((c) => c.start === 120000)).toMatchObject({ length: 48000, offset: 12000 })
  }
  await btn(page, 'Undo').click()
  const before = await archive(page)
  expect(before.head).toBe(head(first).parent)
  expect(head(before).song.tracks.map((t) => t.clips.length)).toEqual([1, 1, 1])
  expect(head(before).song.markers[1].frame).toBe(12000)
  await btn(page, 'Redo').click()
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await page.reload()
  await expect(page.locator('.clip').first()).toBeAttached()
  expect(head(await archive(page)).song).toEqual(s)
  expect(errors).toEqual([])
})
