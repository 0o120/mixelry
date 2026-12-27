import { expect, test } from '@playwright/test'
import { watch } from './support'
import { decodeDownload } from './signals'
test('draw, move, resize, velocity, duplicate and render live instrument', async ({ page }, info) => {
  const errors = watch(page)
  await page.goto('./')
  await expect(page.locator('.busy')).toHaveCount(0)
  await page.getByRole('button', { name: 'Add instrument track' }).click()
  const row = page
    .locator('.key-row')
    .filter({ has: page.getByRole('button', { name: 'Play C4', exact: true }) })
  await expect(row).toBeInViewport()
  const area = (await row.boundingBox())!
  await page.mouse.click(area.x + 4, area.y + 8)
  const note = page.locator('.roll-grid .note').first()
  await expect(note).toHaveAccessibleName(/C4 note, tick 0, velocity 96/)
  const initial = (await note.boundingBox())!
  await page.mouse.move(initial.x + 6, initial.y + 5)
  await page.mouse.down()
  await page.mouse.move(initial.x + 6 + area.width / 8, initial.y - 31, { steps: 6 })
  await page.mouse.up()
  await expect(note).toHaveAccessibleName(/D4 note, tick 960/)
  const edge = (await note.locator('i').boundingBox())!
  await page.mouse.move(edge.x + 3, edge.y + 6)
  await page.mouse.down()
  await page.mouse.move(edge.x + 3 + area.width / 16, edge.y + 6, { steps: 6 })
  await page.mouse.up()
  expect((await note.boundingBox())!.width).toBeGreaterThan(initial.width * 2.5)
  const velocity = page.getByRole('spinbutton', { name: 'Note velocity' })
  await velocity.fill('74')
  await velocity.press('Enter')
  await expect(note).toHaveAccessibleName(/velocity 74/)
  await page.getByRole('button', { name: 'Duplicate selected notes' }).click()
  await expect(page.locator('.roll-grid .note')).toHaveCount(2)
  await page.screenshot({ path: 'artifacts/' + info.project.name + '-piano.png' })
  await page.getByRole('button', { name: 'Undo', exact: true }).click()
  await expect(page.locator('.roll-grid .note')).toHaveCount(1)
  await page.getByRole('button', { name: 'Redo', exact: true }).click()
  await expect(page.locator('.roll-grid .note')).toHaveCount(2)
  if (info.project.name !== 'webkit') {
    await page.getByRole('button', { name: 'Play', exact: true }).click()
    await expect
      .poll(() =>
        page
          .locator('.master-meter .meter')
          .evaluate((el) => Number((el as HTMLElement).style.getPropertyValue('--a'))),
      )
      .toBeGreaterThan(0.2)
    await page.getByRole('button', { name: 'Stop', exact: true }).click()
  }
  await page.getByRole('button', { name: 'Export', exact: true }).click()
  const wait = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Render mix', exact: true }).click()
  const wav = await wait
  const path = 'artifacts/' + info.project.name + '-notes.wav'
  await wav.saveAs(path)
  const { samples } = decodeDownload(path)
  expect(samples.subarray(0, 24000 * 2).every((x) => x === 0)).toBe(true)
  expect(samples.subarray(24000 * 2, 25000 * 2).some((v) => Math.abs(v) > 0.02)).toBe(true)
  expect(errors).toEqual([])
})
