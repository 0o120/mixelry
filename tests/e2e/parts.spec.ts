import { test, expect, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { head } from '../../src/domain'
import { validateProject } from '../../src/storage/validate'
import type { MidiClip, Project } from '../../src/model'
import { watch } from './support'
import { decodeDownload } from './signals'

const btn = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const notes = (p: Page) => p.locator('.roll-grid .note')
async function inspect(p: Page) {
  await btn(p, 'Save portable project').click()
  const wait = p.waitForEvent('download')
  await btn(p, 'Download full history').click()
  const data = readFileSync(await (await wait).path())
  const project = JSON.parse(data.toString('utf8', 48, 48 + data.readUInt32LE(12))).project as Project
  validateProject(project)
  return { project, clips: head(project).song.tracks.map((t) => t.clips[0] as MidiClip) }
}
test('multi-part roll edits two tracks in one revision while new notes and expression follow the chosen part', async ({
  page,
}, info) => {
  const errors = watch(page)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  for (let i = 0; i < 2; i++) {
    await btn(page, 'Add instrument track').click()
    await btn(page, 'Add note at cursor').click()
  }
  await btn(page, 'More note tools').click()
  await btn(page, 'Transpose up').click()
  await page.locator('.ruler').press('Control+a')
  await expect(btn(page, 'Edit selected parts together')).toHaveAttribute('aria-pressed', 'true')
  await expect(notes(page)).toHaveCount(2)
  const choose = page.getByLabel('Writing part')
  await expect(choose.locator('option')).toHaveCount(2)
  await btn(page, 'Select all notes').click()
  const v = page.getByRole('spinbutton', { name: 'Note velocity' })
  await v.fill('73')
  await v.press('Enter')
  for (let i = 0; i < 2; i++) await expect(notes(page).nth(i)).toHaveAccessibleName(/velocity 73/)
  await btn(page, 'Undo').click()
  for (let i = 0; i < 2; i++) await expect(notes(page).nth(i)).toHaveAccessibleName(/velocity 96/)
  await btn(page, 'Redo').click()
  await btn(page, 'Select all notes').click()
  await btn(page, 'More note tools').click()
  await btn(page, 'Split notes in half').click()
  await expect(notes(page)).toHaveCount(4)
  await expect(page.locator('.roll-grid .note.chosen')).toHaveCount(4)
  const ids = await choose
    .locator('option')
    .evaluateAll((els) => els.map((e) => (e as HTMLOptionElement).value))
  await choose.selectOption(ids[1])
  const pitch = page.locator('.key-row').filter({ has: btn(page, 'Play D4') })
  const row = (await pitch.boundingBox())!
  await page.mouse.click(row.x + row.width * 0.31, row.y + 8)
  await expect(notes(page)).toHaveCount(5)
  await page.getByLabel('Note expression').selectOption('11')
  await page.locator('.cc-lane').click({ position: { x: 45, y: 10 } })
  await page.screenshot({ path: 'artifacts/' + info.project.name + '-parts.png' })
  const after = await inspect(page)
  expect(after.project.revisions.filter((r) => r.label === 'Note velocity')).toHaveLength(1)
  expect(after.clips[0].notes).toHaveLength(2)
  expect(after.clips[1].notes).toHaveLength(3)
  expect(after.clips[1].notes[2].pitch).toBe(62)
  expect(after.clips[0].controllers).toHaveLength(0)
  expect(after.clips[1].controllers[0].cc).toBe(11)
  expect(
    after.clips.every((c) =>
      c.notes.slice(0, 2).every((n) => n.velocity === 73 && n.duration === 120 && !n.id.includes('/')),
    ),
  ).toBeTruthy()
  await expect(page.locator('.save-status')).toHaveText('Saved in this browser')
  await page.reload()
  await expect(page.locator('.clip.selected')).toHaveCount(2)
  await btn(page, 'Piano roll').click()
  await expect(notes(page)).toHaveCount(5)
  await expect(page.getByLabel('Writing part')).toHaveValue(ids[1])
  await btn(page, 'Edit selected parts together').click()
  await expect(notes(page)).toHaveCount(3)
  await btn(page, 'Export').click()
  const event = page.waitForEvent('download')
  await btn(page, 'Render mix').click()
  const file = info.outputPath('parts.wav')
  await (await event).saveAs(file)
  const { samples } = decodeDownload(file)
  expect(samples.some((v) => Math.abs(v) > 0.01)).toBe(true)
  expect(errors).toEqual([])
})

test('a draw and resize gesture cancels cleanly and otherwise leaves one undo record', async ({ page }) => {
  const errors = watch(page)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await btn(page, 'Add instrument track').click()
  const key = page.locator('.key-row').filter({ has: btn(page, 'Play C4') })
  const r = (await key.boundingBox())!
  async function draw(cancel: boolean) {
    await page.mouse.move(r.x + r.width * 0.22, r.y + 7)
    await page.mouse.down()
    await page.mouse.move(r.x + r.width * 0.45, r.y + 7, { steps: 7 })
    if (cancel) await page.keyboard.press('Escape')
    await page.mouse.up()
  }
  await draw(true)
  await expect(notes(page)).toHaveCount(0)
  await draw(false)
  await expect(notes(page)).toHaveCount(1)
  const { clips } = await inspect(page)
  expect(clips[0].notes[0].duration).toBeGreaterThan(480)
  await btn(page, 'Undo').click()
  await expect(notes(page)).toHaveCount(0)
  expect(errors).toEqual([])
})
