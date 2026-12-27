import { test, expect, type Locator, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { head } from '../../src/domain'
import type { Project } from '../../src/model'
import { watch } from './support'
const btn = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const notes = (p: Page) => p.locator('.roll-grid .note')
const chosen = (p: Page) => p.locator('.roll-grid .note.chosen')
const tools = (p: Page) => p.getByLabel('Note editing tool')
async function start(p: Page) {
  const errors = watch(p)
  await p.goto('./')
  await expect(p.locator('.busy')).toHaveCount(0)
  await btn(p, 'Add instrument track').click()
  const row = p.locator('.key-row').filter({ has: btn(p, 'Play C4') })
  await expect(row).toBeInViewport()
  const b = (await row.boundingBox())!
  await row.click({ position: { x: 9, y: 7 } })
  return { errors, width: b.width }
}
async function drag(p: Page, el: Locator, dx: number, dy: number, modifier: 'Shift' | 'Alt', abort = false) {
  const b = (await el.boundingBox())!,
    x = b.x + Math.min(5, b.width * 0.33),
    y = b.y + b.height / 2
  await p.keyboard.down(modifier)
  await p.mouse.move(x, y)
  await p.mouse.down()
  await p.mouse.move(x + dx, y + dy, { steps: 6 })
  if (abort) await p.keyboard.press('Escape')
  await p.mouse.up()
  await p.keyboard.up(modifier)
}
async function read(p: Page) {
  await btn(p, 'Save portable project').click()
  const event = p.waitForEvent('download')
  await btn(p, 'Download full history').click()
  const bytes = readFileSync(await (await event).path())
  const project = JSON.parse(bytes.toString('utf8', 48, 48 + bytes.readUInt32LE(12))).project as Project
  return head(project)
    .song.tracks.map((t) => t.clips[0])
    .map((c) => {
      if (c.kind !== 'midi') throw Error('Expected MIDI notes')
      return c.notes
    })
}
test('Shift preserves note onset, Alt copies, Ctrl-click toggles, Tab steps through notes and Escape cancels a drag', async ({
  page,
}) => {
  const { errors, width } = await start(page)
  const all = notes(page)
  await drag(page, all.first(), width / 4, -36, 'Shift')
  await expect(all.first()).toHaveAccessibleName(/D4 note, tick 0/)
  await drag(page, all.first(), width / 8, 18, 'Alt', true)
  await expect(all).toHaveCount(1)
  await drag(page, all.first(), width / 8, 18, 'Alt')
  await expect(all).toHaveCount(2)
  await expect(chosen(page)).toHaveAccessibleName(/tick 960/)
  await all.first().click({ modifiers: ['Control'] })
  await expect(chosen(page)).toHaveCount(2)
  await all.last().click({ modifiers: ['Control'] })
  await expect(chosen(page)).toHaveAccessibleName(/tick 0/)
  await page.keyboard.press('Tab')
  await expect(chosen(page)).toHaveAccessibleName(/tick 960/)
  await page.keyboard.press('Shift+Tab')
  await expect(chosen(page)).toHaveAccessibleName(/tick 0/)
  await page.keyboard.press('Escape')
  await expect(chosen(page)).toHaveCount(0)
  await page.locator('.roll-area').focus()
  await page.keyboard.press('w')
  await expect(tools(page)).toHaveValue('select')
  const row = page.locator('.key-row').filter({ has: btn(page, 'Play C4') })
  await row.click({ position: { x: Math.floor(width * 0.7), y: 8 } })
  await expect(all).toHaveCount(2)
  await page.keyboard.press('e')
  await expect(tools(page)).toHaveValue('erase')
  await all.last().click()
  await expect(all).toHaveCount(1)
  await page.keyboard.press('Control+z')
  await expect(all).toHaveCount(2)
  await page.locator('.roll-area').focus()
  await page.keyboard.press('d')
  await expect(tools(page)).toHaveValue('draw')
  await page.keyboard.press('Control+Alt+k')
  await expect(btn(page, 'Typing piano')).toHaveAttribute('aria-pressed', 'true')
  await page.keyboard.press('Control+Alt+k')
  await expect(btn(page, 'Typing piano')).toHaveAttribute('aria-pressed', 'false')
  const [list] = await read(page)
  expect(list.map((n) => [n.tick, n.pitch, n.duration])).toEqual([
    [0, 62, 240],
    [960, 61, 240],
  ])
  expect(errors).toEqual([])
})
test('Alt-drag in a joint piano roll preserves part ownership, selection, IDs and one-step undo', async ({
  page,
}) => {
  const { errors, width } = await start(page)
  await btn(page, 'Add instrument track').click()
  await btn(page, 'Add note at cursor').click()
  await btn(page, 'More note tools').click()
  await btn(page, 'Transpose up').click()
  await btn(page, 'More note tools').click()
  await page.locator('.ruler').press('Control+a')
  await btn(page, 'Select all notes').click()
  await expect(chosen(page)).toHaveCount(2)
  await drag(page, notes(page).first(), width / 8, -18, 'Alt')
  await expect(notes(page)).toHaveCount(4)
  await expect(chosen(page)).toHaveCount(2)
  await page.keyboard.press('Control+z')
  await expect(notes(page)).toHaveCount(2)
  await page.keyboard.press('Control+y')
  await expect(notes(page)).toHaveCount(4)
  const parts = await read(page)
  expect(parts.map((list) => list.map((n) => [n.tick, n.pitch]))).toEqual([
    [
      [0, 60],
      [960, 61],
    ],
    [
      [0, 61],
      [960, 62],
    ],
  ])
  expect(new Set(parts.flat().map((n) => n.id)).size).toBe(4)
  expect(parts.flat().every((n) => !n.id.includes('/'))).toBe(true)
  expect(errors).toEqual([])
})
