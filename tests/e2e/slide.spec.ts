import { test, expect, type Page } from '@playwright/test'
import { watch } from './support'
import { decodeDownload, signalFile } from './signals'
import { validateProject } from '../../src/storage/validate'
import { head } from '../../src/domain'
import type { Project } from '../../src/model'
import { readFileSync } from 'node:fs'
const btn = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const fill = async (p: Page, name: string, value: number) => {
  const f = p.getByRole('spinbutton', { name, exact: true })
  await f.fill(String(value))
  await f.press('Enter')
}
async function cut(p: Page, where: number) {
  await p.locator('.position').click()
  await fill(p, 'Playhead frame', where)
  await btn(p, 'Close').click()
  await p.keyboard.press('s')
}
async function sound(p: Page, path: string) {
  await btn(p, 'Export').click()
  await p.getByRole('combobox', { name: 'Bit depth' }).selectOption('32')
  const download = p.waitForEvent('download')
  await btn(p, 'Render mix').click()
  await (await download).saveAs(path)
  await btn(p, 'Done').click()
  return decodeDownload(path).samples
}
async function archive(p: Page) {
  await btn(p, 'Save portable project').click()
  const wait = p.waitForEvent('download')
  await btn(p, 'Download full history').click()
  const bytes = readFileSync(await (await wait).path())
  const project = JSON.parse(bytes.toString('utf8', 48, 48 + bytes.readUInt32LE(12))).project as Project
  validateProject(project)
  return project
}

test('typed slide and roll preserve adjoining edges, consolidation bakes only clip processing and retains the original history', async ({
  page,
}, info) => {
  const errors = watch(page)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await page
    .locator('input[aria-label="Choose audio or project files"]')
    .setInputFiles(signalFile('Drift check.wav'))
  const parts = page.locator('.clip')
  await expect(parts).toHaveCount(1)
  await cut(page, 48000)
  await cut(page, 144000)
  await expect(parts).toHaveCount(3)
  await parts.nth(1).click()
  await btn(page, 'Clip editor').click()
  await fill(page, 'Slide delta frames', 641)
  await btn(page, 'Apply slide or roll').click()
  await expect(parts.nth(1)).toHaveAccessibleName(/48641 to 144641/)
  await expect(parts.nth(0)).toHaveAccessibleName(/0 to 48641/)
  await expect(parts.nth(2)).toHaveAccessibleName(/144641 to 192000/)
  await page.getByRole('combobox', { name: 'Neighbor edit' }).selectOption('right')
  await fill(page, 'Slide delta frames', -127)
  await btn(page, 'Apply slide or roll').click()
  await expect(parts.nth(2)).toHaveAccessibleName(/144514 to 192000/)
  await fill(page, 'Clip gain', -6)
  await fill(page, 'Fade in', 1070)
  await fill(page, 'Fade out', 3021)
  await btn(page, 'Reverse').click()
  await btn(page, 'Collapse lower panel').click()
  await btn(page, 'Effects · Drift check').click()
  await page.getByRole('combobox', { name: 'Add effect' }).selectOption('eq')
  await fill(page, 'Pan Drift check value', -0.15)
  await btn(page, 'Close inspector').click()
  await page.locator('.ruler').press('Control+a')
  await expect(page.locator('.clip.selected')).toHaveCount(3)
  const before = await sound(page, info.outputPath('original.wav'))
  const old = await archive(page)
  await page.locator('.ruler').press('Control+Shift+j')
  await expect(parts).toHaveCount(1)
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  const p = await archive(page)
  const t = head(p).song.tracks[0]
  expect(head(p).parent).toBe(old.head)
  expect(t.clips).toHaveLength(1)
  expect(t.clips[0]).toMatchObject({ length: 192000, start: 0, offset: 0, fadeIn: 0, fadeOut: 0, gainDb: 0 })
  expect(t.effects).toEqual(head(old).song.tracks[0].effects)
  expect(t.pan).toBe(-0.15)
  expect(Object.keys(p.assets)).toHaveLength(2)
  expect(p.revisions.find((v) => v.id === old.head)).toEqual(head(old))
  await page.reload()
  await expect(parts).toHaveCount(1)
  const after = await sound(page, info.outputPath('printed.wav'))
  expect(after.length).toBe(before.length)
  let peak = 0
  for (let i = 0; i < before.length; i++) peak = Math.max(peak, Math.abs(before[i] - after[i]))
  console.log('Consolidated maximum error', peak)
  expect(peak).toBeLessThan(1e-6)
  await btn(page, 'Undo').click()
  await expect(parts).toHaveCount(3)
  await expect(parts.nth(1)).toHaveAccessibleName(/48641 to 144514/)
  expect(errors).toEqual([])
})
